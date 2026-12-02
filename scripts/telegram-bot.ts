/**
 * 경매 봇(양방향) — 텔레그램 longpoll 데몬. 소유자(AUCTION_CHAT_ID)의 명령만 처리.
 *   /case <사건번호>  — 경매사건검색(pgj15A) 실시간 조회 + 우리 분석(점수·마진)
 *   /digest           — 지금 다이제스트
 *   /status           — 크롤·수집·건수 헬스
 *   /help             — 도움말
 * 실행: npm run bot  (systemd gyeongmae-bot.service 로 상시). CRAWL_PROXY 비활성=직접.
 */
import 'dotenv/config';
import { spawn } from 'node:child_process';
import { randomBytes } from 'node:crypto';
import { mkdir, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { query, pool } from '../shared/db.ts';
import { collectCaseResults, courtCodeByName, type SaleResultRound } from '../crawler/adapters/courtauction.ts';
import { createTelegramClient, type TelegramDocument } from './telegram-client.ts';
import { buildDigestCardKeyboard, reasonKeyboard, parseReasonCallback, DECISION_REASONS, type BotDecision, type DecisionReason } from './digest-format.ts';
import { parseTelegramCommand } from './telegram-command.ts';
import { askAuctionAnalyst, fetchNextRoundWatchlist } from '../pipeline/agent/analyst.ts';
import { parseFieldworkMemo } from '../pipeline/agent/tools.ts';

const TOKEN = process.env.AUCTION_BOT_TOKEN || process.env.GM_TELEGRAM_BOT_TOKEN || '';
const OWNER = String(process.env.AUCTION_CHAT_ID || process.env.GM_TELEGRAM_CHAT_ID || '');
const ALERT_CHAT = String(process.env.GM_TELEGRAM_CHAT_ID || '');
const ALLOWED_CHAT_IDS = new Set([OWNER, ALERT_CHAT].filter(Boolean));
const telegram = createTelegramClient(TOKEN);
const eok = (n: number | null | undefined): string => (n == null ? '-' : `${(n / 1e8).toFixed(1)}억`);
const RSLT: Record<string, string> = { '001': '매각', '002': '유찰' };

/** 인라인 키보드(선택) 포함 발송. */
async function send(chatId: string | number, text: string, keyboard?: unknown): Promise<void> {
  await telegram.sendMessage(chatId, text, keyboard);
}

/** 버튼 탭 응답(토스트) — 콜백은 반드시 answer해야 클라이언트 로딩 스피너가 멈춘다. */
async function answerCallback(id: string, text: string): Promise<void> {
  await telegram.answerCallbackQuery(id, text).catch((e) => console.error('answerCallback 실패:', e));
}

interface CaseHit {
  id: number;
  court: string;
  item_no: string;
  address: string;
  is_favorite: boolean;
  property_type: string;
  appraisal_value: number | null;
  min_bid_price: number | null;
  total_score: number | null;
  sm: number | null;
}

function normCase(caseNo: string): string {
  return caseNo.replace(/\s/g, '');
}

async function listingsForCase(caseNo: string): Promise<CaseHit[]> {
  return query<CaseHit>(
    `select l.id, l.court, coalesce(nullif(l.item_no,''),'1') as item_no, l.address, l.is_favorite,
            l.property_type, l.appraisal_value::float8, l.min_bid_price::float8, s.total_score::int,
            (loc.acquisition_cost->>'trueSafetyMargin')::float8 as sm
       from gm_listings l
       left join gm_scores s on s.listing_id = l.id
       left join gm_location_analysis loc on loc.listing_id = l.id
      where l.case_no = $1
      order by l.court, item_no, l.crawled_at desc, l.id desc`,
    [normCase(caseNo)],
  );
}

function courtsOf(rows: { court: string }[]): string[] {
  return [...new Set(rows.map((row) => row.court))];
}

function ambiguousReply(norm: string, courts: string[], callbackPrefix: string): Reply {
  return {
    text: `${norm} 이 ${courts.length}개 법원에 있습니다. 법원을 고르세요.\n${courts.map((court) => `· ${court}`).join('\n')}`,
    keyboard: { inline_keyboard: courts.map((court) => [{ text: court, callback_data: `${callbackPrefix}|${court}` }]) },
  };
}

/** ★ 관심 토글 — 한 법원의 사건 단위(여러 물건이면 그 법원 안에서만 같은 상태). */
async function toggleFav(caseNo: string, court?: string): Promise<Reply> {
  const norm = normCase(caseNo);
  const rows = await listingsForCase(norm);
  if (!rows.length) return { text: `수집된 매물에 없는 사건: ${norm}` };
  const courts = courtsOf(rows);
  const chosen = court ?? (courts.length === 1 ? courts[0] : undefined);
  if (!chosen) return ambiguousReply(norm, courts, `use|fav|${norm}`);
  const scoped = rows.filter((row) => row.court === chosen);
  if (!scoped.length) return { text: `수집된 매물에 없는 사건: ${norm} (${chosen})` };
  const next = !scoped.some((row) => row.is_favorite);
  const updated = await query<{ is_favorite: boolean; address: string }>(
    `update gm_listings set is_favorite = $3
      where case_no = $1 and court = $2
      returning is_favorite, address`,
    [norm, chosen, next],
  );
  if (!updated.length) return { text: `수집된 매물에 없는 사건: ${norm} (${chosen})` };
  return updated[0]!.is_favorite
    ? { text: `★ 관심 등록 — ${norm} · ${chosen} · ${updated[0]!.address.slice(0, 22)} (변동 알림 대상)` }
    : { text: `☆ 관심 해제 — ${norm} · ${chosen}` };
}

/** 버튼 판단을 웹 기록 경로(ListingService.recordDecision)와 같은 모양으로 남긴다 — 당시 정밀 평가 스냅샷 포함. */
async function insertDecision(listingId: number, decision: BotDecision, reasonCode: DecisionReason | null): Promise<void> {
  await query(
    `insert into gm_decision_events (listing_id, decision, reason_code, note, precision_snapshot)
     select l.id, $2, $3, '텔레그램 봇 1클릭 판단', coalesce(to_jsonb(p) - 'listing_id', '{}'::jsonb)
       from gm_listings l
       left join gm_precision_evaluations p on p.listing_id = l.id
      where l.id = $1`,
    [listingId, decision, reasonCode],
  );
}

/**
 * 텔레그램 인라인 버튼 판단 저널. 임장은 바로 기록하고, 보류·제외는 웹과 같이 사유가 필수라
 * 사유 버튼(why|…)을 한 번 더 보여 준다 — 사유를 지어내 넣지 않는다.
 */
async function recordDecisionFromBot(caseNo: string, itemNo: string, action: 'inspect' | 'hold' | 'reject', court?: string): Promise<Reply> {
  const norm = normCase(caseNo);
  const item = itemNo || '1';
  const rows = (await listingsForCase(norm)).filter((row) => row.item_no === item);
  const courts = courtsOf(rows);
  const chosen = court ?? (courts.length === 1 ? courts[0] : undefined);
  if (!chosen) {
    if (!rows.length) return { text: `매물 미확인: ${norm}` };
    return ambiguousReply(norm, courts, `use|${action}|${norm}|${item}`);
  }
  const listing = rows.find((row) => row.court === chosen);
  if (!listing) return { text: `매물 미확인: ${norm} (${chosen})` };
  if (action === 'inspect') {
    await insertDecision(listing.id, 'fieldwork', null);
    return { text: `🚶 임장등록 완료 — ${norm} · ${chosen}` };
  }
  const decision = action === 'hold' ? 'hold' : 'rejected';
  return {
    text: `${decision === 'hold' ? '⏸ 보류' : '❌ 제외'} 사유를 고르세요 — ${norm} · ${chosen}`,
    keyboard: reasonKeyboard(decision, listing.id),
  };
}

async function recordReasonedDecision(listingId: number, decision: 'hold' | 'rejected', reason: DecisionReason): Promise<Reply> {
  const rows = await query<{ case_no: string; court: string }>(`select case_no, court from gm_listings where id = $1`, [listingId]);
  if (!rows.length) return { text: `매물 미확인: #${listingId}` };
  await insertDecision(listingId, decision, reason);
  return { text: `${decision === 'hold' ? '⏸ 보류' : '❌ 제외'} 기록 — ${rows[0]!.case_no} · ${rows[0]!.court} · 사유 ${DECISION_REASONS[reason]}` };
}

/** /case 응답용 인라인 버튼 — ★토글·판단 콜백 + 대시보드 딥링크(DASHBOARD_URL 설정 시). */
function caseKeyboard(caseNo: string, itemNo: string, court: string, isFavorite: boolean): unknown {
  const rows: unknown[] = buildDigestCardKeyboard(caseNo, itemNo, isFavorite, court).inline_keyboard;
  const base = process.env.DASHBOARD_URL;
  if (base) {
    rows.push([{
      text: '📊 대시보드에서 보기',
      url: `${base.replace(/\/+$/, '')}/#case=${encodeURIComponent(caseNo)}&item=${encodeURIComponent(itemNo || '1')}&court=${encodeURIComponent(court)}`,
    }]);
  }
  return { inline_keyboard: rows };
}

/** npm run <script> stdout 캡처(디제스트 재사용). */
function runScript(npmScript: string): Promise<string> {
  return new Promise((resolve) => {
    const cp = spawn('npm', ['run', '--silent', npmScript], { cwd: process.cwd() });
    let out = '';
    cp.stdout.on('data', (d) => (out += d));
    cp.on('close', () => resolve(out.trim() || '(출력 없음)'));
    cp.on('error', (e) => resolve(`실행 실패: ${e.message}`));
  });
}

// ── 등기부 PDF 재분석 ────────────────────────────────────────────────
// 대법원 인터넷등기소는 로그인·결제(열람 700원)가 필요해 자동 발급하지 않는다. 소유자가 받은 PDF 를 봇에 올리면
// reanalyze-pdf.ts 로 미리보기 → '반영' 버튼 → --apply 순서로 처리한다(추출 오류가 바로 DB 로 가지 않게).
const IROS_URL = 'https://www.iros.go.kr';
const REGISTRY_UPLOAD_DIR = path.resolve('.cache/registry-uploads');
const PENDING_TTL_MS = 60 * 60 * 1000;
interface RegistryTarget { listingId: number; caseNo: string; court: string; address: string }
/** 채팅별 '다음 PDF 는 이 매물' 대기열(/registry 이후 1시간). */
const pendingRegistry = new Map<string, RegistryTarget & { at: number }>();
/** 미리보기 끝난 업로드 — 반영 버튼 토큰 → 파일. 봇 재시작 시 사라지며 그때는 다시 올리면 된다. */
const previewedUploads = new Map<string, RegistryTarget & { file: string }>();

async function cmdRegistry(caseNo: string, chatId: string, court?: string): Promise<Reply> {
  const norm = normCase(caseNo);
  const rows = await listingsForCase(norm);
  if (!rows.length) return { text: `수집된 매물에 없는 사건: ${norm}` };
  const courts = courtsOf(rows);
  const chosen = court ?? (courts.length === 1 ? courts[0] : undefined);
  if (!chosen) return ambiguousReply(norm, courts, `use|reg|${norm}`);
  const row = rows.find((r) => r.court === chosen);
  if (!row) return { text: `수집된 매물에 없는 사건: ${norm} (${chosen})` };
  pendingRegistry.set(chatId, { listingId: row.id, caseNo: norm, court: chosen, address: row.address, at: Date.now() });
  return {
    text: [
      `📄 등기부 재분석 — ${norm} · ${chosen}`,
      `1) 인터넷등기소에서 이 주소로 열람(700원) 후 PDF 저장`,
      `   ${row.address}`,
      `2) 1시간 안에 이 채팅에 PDF 파일을 보내세요(캡션에 사건번호를 적으면 그 사건으로 처리).`,
      `미리보기를 먼저 보여 주고, '반영'을 눌러야 DB 에 들어갑니다.`,
    ].join('\n'),
    keyboard: { inline_keyboard: [[{ text: '🏛 인터넷등기소 열기', url: IROS_URL }]] },
  };
}

function runReanalyze(args: string[]): Promise<{ code: number; out: string; err: string }> {
  return new Promise((resolve) => {
    const cp = spawn('npx', ['tsx', 'scripts/reanalyze-pdf.ts', ...args], { cwd: process.cwd() });
    let out = '';
    let err = '';
    cp.stdout.on('data', (d) => (out += d));
    cp.stderr.on('data', (d) => (err += d));
    cp.on('close', (code) => resolve({ code: code ?? 1, out: out.trim(), err: err.trim() }));
    cp.on('error', (e) => resolve({ code: 1, out: '', err: e.message }));
  });
}

/** 업로드 PDF 의 대상 매물 — 캡션 사건번호가 우선, 없으면 /registry 대기열. */
async function registryTargetFor(chatId: string, caption: string | undefined): Promise<RegistryTarget | string> {
  const m = caption?.replace(/\s/g, '').match(/\d{4}타경\d+/);
  if (m) {
    const rows = await listingsForCase(m[0]);
    const courts = courtsOf(rows);
    if (!rows.length) return `수집된 매물에 없는 사건: ${m[0]}`;
    if (courts.length > 1) return `${m[0]} 이 여러 법원에 있습니다. 먼저 /registry ${m[0]} 로 법원을 고른 뒤 PDF 를 보내세요.`;
    return { listingId: rows[0]!.id, caseNo: m[0], court: rows[0]!.court, address: rows[0]!.address };
  }
  const pending = pendingRegistry.get(chatId);
  if (!pending || Date.now() - pending.at > PENDING_TTL_MS) return '어느 사건의 등기부인지 모릅니다. /registry <사건번호> 후 보내거나 캡션에 사건번호를 적어 주세요.';
  return pending;
}

async function handleRegistryUpload(chatId: string, doc: TelegramDocument, caption: string | undefined): Promise<Reply> {
  if (doc.mime_type !== 'application/pdf') return { text: 'PDF 파일만 받습니다.' };
  if ((doc.file_size ?? 0) > 20 * 1024 * 1024) return { text: '20MB 넘는 파일은 텔레그램 봇이 받을 수 없습니다.' };
  const target = await registryTargetFor(chatId, caption);
  if (typeof target === 'string') return { text: target };
  const bytes = await telegram.downloadDocument(doc.file_id);
  if (bytes.subarray(0, 5).toString('latin1') !== '%PDF-') return { text: 'PDF 형식이 아닙니다(파일 머리 불일치).' };
  await mkdir(REGISTRY_UPLOAD_DIR, { recursive: true });
  const token = randomBytes(4).toString('hex');
  const file = path.join(REGISTRY_UPLOAD_DIR, `${target.listingId}-${token}.pdf`);
  await writeFile(file, bytes);
  const r = await runReanalyze([`--listing-id=${target.listingId}`, `--file=${file}`, '--doc-type=registry_pdf']);
  if (r.code !== 0) return { text: `재분석 실패 — ${target.caseNo}\n${(r.err || r.out).slice(-800)}` };
  previewedUploads.set(token, { ...target, file });
  pendingRegistry.delete(chatId);
  return {
    text: `📄 미리보기(미반영) — ${target.caseNo} · ${target.court}\n${r.out.slice(0, 3200)}`,
    keyboard: { inline_keyboard: [[{ text: '✅ 반영', callback_data: `pdfok|${token}` }]] },
  };
}

async function applyRegistryUpload(token: string): Promise<Reply> {
  const up = previewedUploads.get(token);
  if (!up) return { text: '반영할 미리보기가 없습니다(봇 재시작 등). PDF 를 다시 보내 주세요.' };
  const r = await runReanalyze([`--listing-id=${up.listingId}`, `--file=${up.file}`, '--doc-type=registry_pdf', '--apply']);
  if (r.code !== 0) return { text: `반영 실패 — ${up.caseNo}\n${(r.err || r.out).slice(-800)}` };
  previewedUploads.delete(token);
  return { text: `✅ 반영 완료 — ${up.caseNo} · ${up.court}\n${r.out.slice(0, 3200)}` };
}

async function cmdStatus(): Promise<string> {
  const h = await query<{ last: string | null; age: number | null }>(`select max(started_at)::date::text last, (current_date - max(started_at)::date) age from gm_crawl_runs where n_found>0`);
  const c = await query<{ total: number; passed: number; results: number }>(`select (select count(*) from gm_listings)::int total, (select count(*) from gm_scores where passed_filter)::int passed, (select count(*) from gm_auction_results)::int results`);
  const lastRun = await query<{ source: string; status: string; n: number; t: string }>(`select source, status, n_found n, started_at::timestamptz(0)::text t from gm_crawl_runs order by started_at desc limit 3`);
  const age = h[0]?.age;
  const out = [`📊 경매 봇 상태`, `마지막 실수집: ${h[0]?.last ?? '없음'}${age != null ? ` (${age}일 전${age >= 2 ? ' ⚠️' : ''})` : ''}`, `매물 ${c[0]?.total ?? 0} · 통과 ${c[0]?.passed ?? 0} · 결과 ${c[0]?.results ?? 0}`, '최근 크롤:'];
  for (const r of lastRun) out.push(`  ${r.t} ${r.source} ${r.status} n=${r.n}`);
  return out.join('\n');
}

interface Reply { text: string; keyboard?: unknown }

function parseBotCallback(data: string): { action: string; caseNo?: string; itemNo?: string; court?: string; kind?: string } {
  const parts = data.split('|');
  const action = parts[0] ?? '';
  if (action === 'use') {
    const kind = parts[1];
    if (kind === 'inspect' || kind === 'hold' || kind === 'reject') {
      return { action, kind, caseNo: parts[2], itemNo: parts[3] || '1', court: parts.slice(4).join('|') || undefined };
    }
    return { action, kind, caseNo: parts[2], court: parts.slice(3).join('|') || undefined };
  }
  const caseNo = parts[1];
  const third = parts[2];
  const rest = parts.slice(3).join('|');
  if (!third) return { action, caseNo };
  if (/^\d+$/.test(third)) return { action, caseNo, itemNo: third, court: rest || undefined };
  return { action, caseNo, court: [third, rest].filter(Boolean).join('|') };
}

async function cmdCase(caseNo: string, court?: string): Promise<Reply> {
  const norm = normCase(caseNo);
  const mine = await listingsForCase(norm);
  const courts = courtsOf(mine);
  if (mine.length && courts.length > 1 && !court) return ambiguousReply(norm, courts, `use|case|${norm}`);
  const row = court ? mine.find((item) => item.court === court) : mine[0];
  const courtName = row?.court ?? court ?? '서울중앙지방법원';
  const cortOfcCd = courtCodeByName(courtName);
  if (!cortOfcCd) return { text: `조회 불가: '${courtName}'는 지원 법원 코드가 없습니다. (수도권만)` };
  const itemNo = row?.item_no ?? '1';

  const map = await collectCaseResults([{ caseNo: norm, cortOfcCd, itemNo }]);
  const rounds: SaleResultRound[] = map.get(`${cortOfcCd}|${norm}|${itemNo}`) ?? [];

  const lines = [`🏛 ${norm} · ${courtName}${itemNo !== '1' ? ` · 물건 ${itemNo}` : ''}`];
  if (row) lines.push(`${row.property_type} · ${row.address.slice(0, 30)}\n감정 ${eok(row.appraisal_value)} / 최저 ${eok(row.min_bid_price)} · 우리점수 ⭐${row.total_score ?? '-'}${row.sm != null ? ` · 진짜마진 ${Math.round(row.sm * 100)}%` : ''}`);
  if (!rounds.length) lines.push('기일결과: (조회 결과 없음 — 종결/미공개)');
  else {
    lines.push('기일내역:');
    for (const rd of rounds) {
      const r = rd.resultCd ? (RSLT[rd.resultCd] ?? rd.resultCd) : '예정';
      lines.push(`  ${rd.date} ${rd.kindCd === '02' ? '(결정)' : ''} ${r}${rd.sold ? ` · 낙찰 ${eok(rd.soldAmount)}` : ''}`);
    }
  }
  return { text: lines.join('\n'), keyboard: caseKeyboard(norm, itemNo, courtName, row?.is_favorite ?? false) };
}

async function cmdWatchlist(): Promise<Reply> {
  const rows = await fetchNextRoundWatchlist(7);
  if (!rows.length) return { text: '🔭 다음 회차 유찰 대기 후보가 현재 없습니다.' };
  const lines = [`🔭 다음 회차 유찰 대기 후보 (${rows.length}건)`];
  for (const r of rows) {
    lines.push(`· ${r.case_no} (${r.court}) ${r.address.slice(0, 18)}\n  다음 최저 ${eok(r.next_min_bid)} ≤ 상한 ${eok(r.hard_cap_bid)} · 예상 세후마진 ${r.projected_margin_pct}% (${eok(r.projected_profit)})`);
  }
  return { text: lines.join('\n') };
}

async function cmdFieldNote(arg: string): Promise<Reply> {
  const m = arg.trim().match(/^(\S+)\s+([\s\S]+)$/);
  if (!m) return { text: '사용법: /fieldnote 2025타경101607 중개소 급매가 4.1억, 수리비 1500만원, 관리비 체납 320만원' };
  const caseNo = normCase(m[1]!);
  const memoText = m[2]!.trim();
  const hits = await listingsForCase(caseNo);
  const target = hits[0];
  if (!target) return { text: `수집된 매물에 없는 사건: ${caseNo}` };
  const parsed = parseFieldworkMemo(memoText);
  await query(
    `insert into gm_fieldwork_notes (listing_id, item_key, checked, note, updated_at)
     values ($1, '텔레그램 현장메모', true, $2, now())
     on conflict (listing_id, item_key) do update set checked = true, note = excluded.note, updated_at = now()`,
    [target.id, memoText],
  );
  const res = await askAuctionAnalyst({
    question: `${caseNo} 임장 메모 반영 What-If: ${memoText}`,
    listingId: target.id,
    caseNo,
    overrides: {
      askingPriceCap: parsed.askingPriceCap,
      capExOverride: parsed.capExOverride,
      unpaidMgmtFeeOverride: parsed.unpaidMgmtFeeOverride,
      evictionMonthsOverride: parsed.evictionMonthsOverride,
    },
    useLlm: false,
  });
  const prefix = parsed.extractedNotes.length
    ? `📝 임장 메모 저장 + 입찰가 재계산 (${parsed.extractedNotes.join(' · ')})\n`
    : '📝 임장 메모 저장 완료(정량 수치 미포함)\n';
  return { text: `${prefix}${res.answer}` };
}

async function handle(text: string, chatId: string): Promise<Reply> {
  const { name, arg } = parseTelegramCommand(text);
  switch (name) {
    case '/case': return arg ? cmdCase(arg) : { text: '사용법: /case 2023타경111644' };
    case '/fav': case '/star': return arg ? toggleFav(arg) : { text: '사용법: /fav 2023타경111644 (★ 토글)' };
    case '/ask': case '/질문': {
      if (!arg) return { text: '사용법: /ask 2025타경101607 조정 2주택자로 3.4억에 들어가면 세후 얼마 남아?' };
      const r = await askAuctionAnalyst({ question: arg });
      return { text: r.answer.slice(0, 3900) };
    }
    case '/whatif': case '/시뮬': {
      if (!arg) return { text: '사용법: /whatif 2025타경101607 3.5억 2주택 조정지역 2년 보유' };
      const r = await askAuctionAnalyst({ question: arg, useLlm: false });
      return { text: r.answer.slice(0, 3900) };
    }
    case '/why': case '/사유': {
      if (!arg) return { text: '사용법: /why 2025타경101607' };
      const r = await askAuctionAnalyst({ question: `${arg} 왜 보류/거절인지 어떻게 하면 추천인지 알려줘`, useLlm: false });
      return { text: r.answer.slice(0, 3900) };
    }
    case '/fieldnote': case '/임장메모': return cmdFieldNote(arg);
    case '/registry': case '/등기': return arg ? cmdRegistry(arg, chatId) : { text: '사용법: /registry 2025타경101607 → 인터넷등기소 열람 PDF 를 이 채팅에 보내면 재분석' };
    case '/watchlist': case '/유찰대기': return cmdWatchlist();
    case '/digest': return { text: await runScript('digest') };
    case '/route': case '/임장': return { text: await runScript('route') };
    case '/status': return { text: await cmdStatus() };
    case '/update': {
      // 배포는 detached — 봇 자신이 재시작돼도 update.sh가 완료 알림을 보낸다.
      spawn('bash', ['deploy/update.sh'], { cwd: process.cwd(), detached: true, stdio: 'ignore' }).unref();
      return { text: '🚀 배포 시작 — pull→빌드→재시작. 완료 알림이 옵니다(봇 재시작으로 잠시 무응답 가능).' };
    }
    default: return {
      text: [
        '경매 봇 명령:',
        '/case <사건번호> — 사건 실시간 조회(+★버튼)',
        '/fav <사건번호> — ★ 관심 토글',
        '/ask <자연어 질문> — AI Tool-Use 경매 애널리스트',
        '/whatif <사건번호> <조건> — 세후·세무 프로파일 즉시 시뮬',
        '/why <사건번호> — 보류/거절 사유 및 추천 승격 조건',
        '/fieldnote <사건번호> <임장메모> — 현장 급매가·수리비 반영 입찰가 재계산',
        '/registry <사건번호> — 등기부 PDF 업로드 → 권리 재분석(미리보기 후 반영)',
        '/watchlist — 다음 회차 유찰 대기 후보',
        '/digest — 지금 추천 · /route — 임장 코스 · /status — 상태',
      ].join('\n'),
    };
  }
}

async function main(): Promise<void> {
  // 원샷 테스트: `npm run bot -- /status` — 루프 없이 명령 1회 실행 후 종료(검증용).
  const cli = process.argv.slice(2);
  if (cli.some((a) => a.startsWith('/'))) {
    console.log((await handle(cli.join(' '), OWNER)).text);
    await pool().end();
    return;
  }
  if (!TOKEN) { console.error('AUCTION_BOT_TOKEN 필요'); process.exit(1); }
  if (!OWNER) { console.error('AUCTION_CHAT_ID 또는 GM_TELEGRAM_CHAT_ID 필요'); process.exit(1); }
  console.log(`[bot] 경매 봇 시작 — owner ${OWNER}`);
  let offset = 0;
  let skipPending = false;
  // 시작 시 밀린 업데이트 건너뛰기(중복 응답 방지). 텔레그램 일시 연결오류에도 죽지 않게 try/catch.
  try {
    const init = await telegram.getUpdates(-1);
    if (init.length) offset = init[init.length - 1]!.update_id + 1;
  } catch (e) {
    skipPending = true;
    offset = -1;
    console.error('[bot] init getUpdates 실패 — 복구 후 밀린 업데이트를 건너뜀:', e instanceof Error ? e.message : e);
  }

  // 짧은 폴링(3초 간격) — 30s 롱폴은 이 VM 네트워크에서 간헐 connect 실패. 짧은 연결(getMe급)은 안정적.
  for (;;) {
    try {
      const updates = await telegram.getUpdates(offset);
      if (skipPending) {
        offset = updates.length ? updates[updates.length - 1]!.update_id + 1 : 0;
        skipPending = false;
        console.log('[bot] Telegram 연결 복구 — 기존 업데이트 건너뜀');
        continue;
      }
      for (const u of updates) {
        offset = u.update_id + 1;
        // 인라인 버튼 콜백(★토글) — 소유자만
        const cq = u.callback_query;
        if (cq) {
          if (String(cq.from.id) !== OWNER) { await answerCallback(cq.id, '소유자 전용'); continue; }
          try {
            const data = cq.data ?? '';
            // 반영은 재분석(LLM 추출 포함)이라 콜백 응답 시한(~15초)을 넘긴다 — 먼저 응답하고 결과는 메시지로 보낸다.
            const pdfok = /^pdfok\|([0-9a-f]{8})$/.exec(data);
            if (pdfok) {
              await answerCallback(cq.id, '반영 중…');
              const done = await applyRegistryUpload(pdfok[1]!);
              if (cq.message) await send(cq.message.chat.id, done.text);
              continue;
            }
            const reason = parseReasonCallback(data);
            const parsed = parseBotCallback(data);
            // 'use|<동작>|…' 은 법원 고르기 버튼의 답이다. 동작은 원래 버튼과 같다.
            const kind = parsed.action === 'use' ? parsed.kind : parsed.action;
            let reply: Reply | null = null;
            if (reason) reply = await recordReasonedDecision(reason.listingId, reason.decision, reason.reason);
            else if (parsed.caseNo) {
              if (kind === 'case' && parsed.action === 'use') reply = await cmdCase(parsed.caseNo, parsed.court);
              else if (kind === 'reg' && parsed.action === 'use') reply = await cmdRegistry(parsed.caseNo, String(cq.message?.chat.id ?? OWNER), parsed.court);
              else if (kind === 'fav') reply = await toggleFav(parsed.caseNo, parsed.court);
              else if (kind === 'inspect' || kind === 'hold' || kind === 'reject') {
                reply = await recordDecisionFromBot(parsed.caseNo, parsed.itemNo ?? '1', kind, parsed.court);
              }
            }
            if (!reply) { await answerCallback(cq.id, '알 수 없는 버튼'); continue; }
            await answerCallback(cq.id, reply.text);
            if (reply.keyboard && cq.message) await send(cq.message.chat.id, reply.text, reply.keyboard);
          } catch (e) {
            await answerCallback(cq.id, `오류: ${e instanceof Error ? e.message : e}`);
          }
          continue;
        }
        const m = u.message ?? u.channel_post;
        if (!m) continue;
        if (!ALLOWED_CHAT_IDS.has(String(m.chat.id))) { await send(m.chat.id, '이 봇은 허용된 채널/소유자 전용입니다.'); continue; }
        try {
          if (m.document) {
            await send(m.chat.id, '📥 받았습니다. 등기부 추출·재판정 중…');
            const r = await handleRegistryUpload(String(m.chat.id), m.document, m.caption);
            await send(m.chat.id, r.text, r.keyboard);
            continue;
          }
          if (!m.text) continue;
          const r = await handle(m.text, String(m.chat.id));
          await send(m.chat.id, r.text, r.keyboard);
        } catch (e) { await send(m.chat.id, `오류: ${e instanceof Error ? e.message : e}`); }
      }
    } catch (e) {
      console.error('[bot] loop 오류:', e instanceof Error ? e.message : e);
    }
    await new Promise((r) => setTimeout(r, 3000));
  }
}

main().catch((e) => { console.error(e); pool().end(); process.exit(1); });
