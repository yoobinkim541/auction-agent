/**
 * LLM 투자 심의서(Structured IC Memo) + 숫자·조문 환각 검증기(Grounding Verifier).
 *
 * - 통과 상위·정밀 추천 후보에 대해 Claude 구독 CLI로 구조화 투자 심의서 JSON 생성.
 * - 입력에 정밀 판정(conservativeValue/hardCapBid/recommendedBid), 3중 가치·AVM, 세후 순차익·3단 입찰가,
 *   명도·임대, 체크리스트 위험항목, 법령 근거, 원문 비고를 종합 투입한다.
 * - 후처리 verifyMemoGrounding()가 LLM 출력의 금액·비율·법조문·판례 인용을 입력 컨텍스트와 교차 검증해
 *   근거 없는 숫자/조문 환각을 자동 탐지·표시한다.
 * - 기존 report.memo(평문) 필드를 유지하면서 report.structuredMemo 를 함께 저장(하위 호환 100%).
 */
import { spawn } from 'node:child_process';
import { CLAUDE_PRINT_ARGS } from '../../shared/claude-cli.ts';
import { createHash } from 'node:crypto';
import { query } from '../../shared/db.ts';
import { eok } from '../../shared/format.ts';
import type {
  EvictionAnalysis, IncomeAnalysis, ListingReport, StructuredIcMemo,
} from '../../shared/types.ts';

export const MEMO_MODEL = 'claude-cli(subscription)';

export interface MemoPrecisionContext {
  status: string;
  confidence: string;
  conservativeValue: number | null;
  recommendedBid: number | null;
  hardCapBid: number | null;
  reasonCodes: string[];
}

export interface MemoCandidate {
  id: number; caseNo: string; address: string; propertyType: string;
  appraisal: number | null; minBid: number | null; safetyMargin: number | null; totalScore: number | null;
  inq: number | null; interest: number | null; report: ListingReport;
  precision?: MemoPrecisionContext | null;
  income?: IncomeAnalysis | null;
  eviction?: EvictionAnalysis | null;
  rawNotes?: string[];
}

/** 재생성 판단용 해시 — 의견서에 영향 주는 핵심 수치/결론이 바뀌면 값이 달라진다(순수). */
export function memoHash(c: MemoCandidate): string {
  const r = c.report ?? ({} as ListingReport);
  const key = JSON.stringify([
    'ic-v2',
    c.caseNo, c.minBid, c.appraisal, c.safetyMargin, c.totalScore,
    r.recommendation, r.dangerCount, r.warnCount, r.headline, c.inq, c.interest,
    c.precision?.status ?? null, c.precision?.hardCapBid ?? null, c.precision?.recommendedBid ?? null,
    r.profitAnalysis?.netAfterTaxProfit ?? null,
    r.valuation?.dualAnchorConservativeValue ?? null,
  ]);
  return createHash('sha1').update(key).digest('hex').slice(0, 16);
}

/** 의견서 생성 프롬프트(순수) — 저장된 리포트·정밀판정·AVM·세후차익·법적리스크·원문비고를 종합 입력으로. */
export function buildMemoPrompt(c: MemoCandidate): string {
  const r = c.report ?? ({} as ListingReport);
  const comp = c.inq != null || c.interest != null ? `조회 ${c.inq ?? '?'}·관심 ${c.interest ?? 0}` : '경쟁 데이터 없음';
  const p = c.precision;
  const val = r.valuation;
  const prof = r.profitAnalysis;
  const inc = c.income;
  const ev = c.eviction;

  const dangerWarnItems = (r.checklist ?? [])
    .filter((item) => item.severity !== 'info')
    .slice(0, 8)
    .map((item) => `- (${item.severity}/${item.category}) ${item.label}: ${item.detail}`);

  const legalCitations = (r.legalRisk?.factors ?? [])
    .flatMap((f) => f.laws.map((l) => `${l.name}${l.article ? ` ${l.article}` : ''}`))
    .filter((v, i, arr) => arr.indexOf(v) === i);

  const lines: string[] = [
    '당신은 대한민국 부동산 경매 투자 심의 분석가입니다. 아래 한 매물의 결정형 분석 결과를 바탕으로 근거 인용형 "투자 의견서(IC Memo)"를 JSON으로 작성하세요.',
    '',
    '[엄격 규칙]',
    '1) 아래 입력에 없는 숫자(금액·비율·연도)나 법조문·판례를 절대 지어내지 말 것.',
    '2) 단정적 법률자문을 피하고(참고용), 유치권·점유·임차권 등 등기부 외 권리는 현장/전문가 확인으로 안내할 것.',
    '3) 반드시 포함: (1)권리 안전성 (2)입지·시세·AVM 평가 (3)수익성(진짜 안전마진 및 세후 순차익 기준) (4)핵심 리스크·망하는 시나리오(bearCase) (5)보수적 권장 입찰 관점 (6)임장 시 확인 질문(관리사무소·중개소·현장).',
    '4) summaryText는 한국어 3~5문장의 간결한 본문(마크다운·불릿 없음)으로 작성할 것.',
    '',
    `[매물] 사건 ${c.caseNo} · ${c.propertyType} · ${c.address}`,
    `[지표] 감정 ${eok(c.appraisal)} / 최저 ${eok(c.minBid)} / 점수 ${c.totalScore ?? '-'} / 경쟁 ${comp}`,
    `[자동 결론] ${r.recommendation ?? '-'} — ${r.headline ?? ''}`,
    `[권리] ${r.rightsSummary ?? ''}`,
    `[입지] ${r.locationSummary ?? ''}`,
    `[비용] ${r.costSummary ?? ''}`,
    r.summary?.length ? `[요약] ${r.summary.join(' / ')}` : '',
  ];

  if (p) {
    lines.push(
      `[정밀 판정] 상태=${p.status}(신뢰 ${p.confidence}) · 보수적가치 ${eok(p.conservativeValue)} · 권장입찰가 ${eok(p.recommendedBid)} · 절대상한 ${eok(p.hardCapBid)}${p.reasonCodes.length ? ` · 사유코드 ${p.reasonCodes.join(',')}` : ''}`,
    );
  }
  if (val) {
    lines.push(
      `[3중 가치·AVM] 규칙시세 ${eok(val.ruleMarketPrice)} / 시간가중 ${eok(val.timeWeightedPrice)} / AVM ${eok(val.avmPoint)}(하한 ${eok(val.avmLow)}, 근거 ${val.avmBasis ?? '-'}) / 듀얼앵커 ${eok(val.dualAnchorConservativeValue)} / 환금성 ${val.liquidityGrade}(급매할인 ${(val.liquidityHaircutPct * 100).toFixed(1)}%)${val.floorLabel ? ` / 층수 ${val.floorLabel}(${(val.floorAdjustmentPct * 100).toFixed(0)}%)` : ''}`,
    );
  }
  if (prof) {
    const scLine = prof.bidScenarios
      .map((s) => `${s.label} ${eok(s.bidPrice)}(승률 ${s.winProbPct}%, 세후순익 ${eok(s.netAfterTaxProfit)}, 하한손익 ${eok(s.worstCaseProfit)})`)
      .join(' | ');
    lines.push(
      `[세후 순차익] 프로파일(${prof.profileSummary}) · 보유 ${prof.holdingMonths}개월 · 금융비 ${eok(prof.carryCost)} · 수리비 ${eok(prof.capExEstimate)} · 양도세 ${eok(prof.exitYangdoTax)} · 세후순익 ${eok(prof.netAfterTaxProfit)}(마진 ${(prof.netAfterTaxMarginPct * 100).toFixed(1)}%)`,
    );
    if (scLine) lines.push(`[3단 입찰 시나리오] ${scLine}`);
    if (prof.nextRound?.eligible) lines.push(`[다음 회차 유찰 대기] ${prof.nextRound.reason}`);
  }
  if (inc) {
    lines.push(
      `[임대·출구] 전세 ${eok(inc.jeonseDeposit)}(전세가율 ${inc.jeonseRatioPct ?? '-'}%) · 갭 ${eok(inc.gapInvestment)} · 월세 ${inc.monthlyRent != null ? `${Math.round(inc.monthlyRent / 10_000)}만원` : '-'}`,
    );
  }
  if (ev) {
    lines.push(
      `[명도] ${ev.occupantLabel} · 난이도 ${ev.difficulty} · ${ev.remedyLabel} · 기간 ${ev.monthsLow}~${ev.monthsHigh}개월 · 비용 ${eok(ev.costBase)}`,
    );
  }
  if (r.photoInspection) {
    lines.push(
      `[사진 VLM] 노후도 ${r.photoInspection.exteriorAgeScore}/5 · 수리등급 ${r.photoInspection.estimatedRepairTier} · 시각적 위험: ${r.photoInspection.visualRedFlags.join(', ') || '없음'} · ${r.photoInspection.summary}`,
    );
  }
  if (dangerWarnItems.length) {
    lines.push(`[위험·주의 체크리스트]\n${dangerWarnItems.join('\n')}`);
  }
  if (legalCitations.length) {
    lines.push(`[인용 가능 법령·판례(이 목록 안에서만 referencedLaws 기재)] ${legalCitations.join(' | ')}`);
  }
  if (c.rawNotes?.length) {
    lines.push(`[원문 비고 발췌] ${c.rawNotes.join(' / ').slice(0, 1200)}`);
  }

  lines.push(
    '',
    '아래 JSON 객체 **하나만** 출력하라(마크다운/코드펜스/설명 금지):',
    '{"verdict":"적극 검토"|"조건부 검토"|"보류"|"회피","summaryText":"3~5문장 요약 본문","bullCase":["강점1","강점2"],"bearCase":["망하는 시나리오1","리스크2"],"bidStrategy":"보수적 권장 입찰 전략 1~2문장","legalTraps":[{"issue":"쟁점","quote":"원문/체크리스트 근거","mitigation":"대응"}],"fieldworkQuestions":[{"target":"관리사무소"|"중개소"|"현장·점유자"|"관공서","question":"확인 질문"}],"referencedLaws":["입력에 있는 법령·판례명"]}',
  );

  return lines.filter(Boolean).join('\n');
}

/** 텍스트에서 금액(억/만원)·퍼센트 숫자를 정규화해 추출한다(환각 검증용). */
function extractGroundedNumbers(text: string): { raw: string; value: number; unit: 'won' | 'pct' }[] {
  const out: { raw: string; value: number; unit: 'won' | 'pct' }[] = [];
  for (const m of text.matchAll(/(-?\d+(?:\.\d+)?)\s*억/g)) {
    const v = parseFloat(m[1]!);
    if (Number.isFinite(v)) out.push({ raw: m[0], value: v * 1e8, unit: 'won' });
  }
  for (const m of text.matchAll(/(-?\d{1,3}(?:,\d{3})*|\d+)\s*만\s*원?/g)) {
    const v = parseFloat(m[1]!.replace(/,/g, ''));
    if (Number.isFinite(v)) out.push({ raw: m[0], value: v * 1e4, unit: 'won' });
  }
  for (const m of text.matchAll(/(-?\d+(?:\.\d+)?)\s*%/g)) {
    const v = parseFloat(m[1]!);
    if (Number.isFinite(v)) out.push({ raw: m[0], value: v, unit: 'pct' });
  }
  return out;
}

/** 텍스트에서 법조문(제N조)·대법원 판례번호(YYYY다NNNN) 추출. */
function extractLawRefs(text: string): string[] {
  const refs = new Set<string>();
  for (const m of text.matchAll(/제\s*\d+\s*조(?:의\s*\d+)?/g)) {
    refs.add(m[0].replace(/\s+/g, ''));
  }
  for (const m of text.matchAll(/\d{2,4}다\d{4,6}/g)) {
    refs.add(m[0]);
  }
  return [...refs];
}

/**
 * 숫자·법조문 환각 검증기(순수).
 * LLM이 생성한 IC 메모의 모든 금액(억/만원)·비율(%)·조문/판례 번호가 입력 프롬프트에 근거를 두는지 검증한다.
 */
export function verifyMemoGrounding(
  memo: Omit<StructuredIcMemo, 'grounding'>,
  inputContext: string,
): StructuredIcMemo['grounding'] {
  const outputText = [
    memo.summaryText,
    ...memo.bullCase,
    ...memo.bearCase,
    memo.bidStrategy,
    ...memo.legalTraps.map((t) => `${t.issue} ${t.quote ?? ''} ${t.mitigation}`),
    ...memo.referencedLaws,
  ].join('\n');

  const inputNums = extractGroundedNumbers(inputContext);
  const outputNums = extractGroundedNumbers(outputText);
  const unmatchedNumbers: string[] = [];

  for (const outN of outputNums) {
    // 0%, 10%(보증금 기본), 100% 같은 보편 상수는 오탐 제외
    if (outN.unit === 'pct' && (outN.value === 0 || outN.value === 10 || outN.value === 100)) continue;
    const matched = inputNums.some((inN) => {
      if (inN.unit !== outN.unit) return false;
      const denom = Math.max(Math.abs(inN.value), outN.unit === 'won' ? 1_000_000 : 1);
      // 반올림 오차(예: 2.34억 vs 2.3억) ±5% 또는 1.5%p 이내 허용
      return outN.unit === 'pct'
        ? Math.abs(inN.value - outN.value) <= 1.5
        : Math.abs(inN.value - outN.value) / denom <= 0.06;
    });
    if (!matched && !unmatchedNumbers.includes(outN.raw)) {
      unmatchedNumbers.push(outN.raw);
    }
  }

  const inputLawRefs = new Set(extractLawRefs(inputContext));
  const outputLawRefs = extractLawRefs(outputText);
  const unmatchedLaws = outputLawRefs.filter((ref) => !inputLawRefs.has(ref));

  const warnings: string[] = [];
  if (unmatchedNumbers.length > 0) {
    warnings.push(`입력 근거 미확인 수치 ${unmatchedNumbers.length}건: ${unmatchedNumbers.slice(0, 5).join(', ')}`);
  }
  if (unmatchedLaws.length > 0) {
    warnings.push(`입력 근거 미확인 법조문/판례 ${unmatchedLaws.length}건: ${unmatchedLaws.slice(0, 5).join(', ')}`);
  }

  return {
    verified: unmatchedNumbers.length === 0 && unmatchedLaws.length === 0,
    checkedNumbers: outputNums.length,
    unmatchedNumbers,
    unmatchedLaws,
    warnings,
  };
}

const VALID_VERDICTS: ReadonlySet<StructuredIcMemo['verdict']> = new Set(['적극 검토', '조건부 검토', '보류', '회피']);
const VALID_TARGETS: ReadonlySet<StructuredIcMemo['fieldworkQuestions'][number]['target']> = new Set([
  '관리사무소', '중개소', '현장·점유자', '관공서',
]);

/** LLM 원문 응답 → 정규화된 StructuredIcMemo + Grounding 검증 결과(순수). */
export function parseStructuredMemo(rawText: string, inputContext: string): StructuredIcMemo {
  let cleaned = rawText.trim().replace(/^```(?:json)?\s*/i, '').replace(/\s*```$/i, '');
  const s = cleaned.indexOf('{');
  const e = cleaned.lastIndexOf('}');
  let parsed: Record<string, unknown> | null = null;
  if (s >= 0 && e > s) {
    try {
      const obj = JSON.parse(cleaned.slice(s, e + 1));
      if (obj && typeof obj === 'object') parsed = obj as Record<string, unknown>;
    } catch {
      parsed = null;
    }
  }

  const str = (v: unknown) => (typeof v === 'string' ? v.trim() : '');
  const strArr = (v: unknown, max = 5) =>
    (Array.isArray(v) ? v.map(str).filter(Boolean).slice(0, max) : []);

  if (!parsed) {
    // 평문 응답 폴백
    const fallback: Omit<StructuredIcMemo, 'grounding'> = {
      verdict: '조건부 검토',
      summaryText: cleaned.slice(0, 1500),
      bullCase: [],
      bearCase: [],
      bidStrategy: '',
      legalTraps: [],
      fieldworkQuestions: [],
      referencedLaws: [],
    };
    return { ...fallback, grounding: verifyMemoGrounding(fallback, inputContext) };
  }

  const rawVerdict = str(parsed.verdict) as StructuredIcMemo['verdict'];
  const verdict: StructuredIcMemo['verdict'] = VALID_VERDICTS.has(rawVerdict) ? rawVerdict : '조건부 검토';
  const legalTraps = Array.isArray(parsed.legalTraps)
    ? parsed.legalTraps
      .filter((x): x is Record<string, unknown> => !!x && typeof x === 'object')
      .map((x) => ({
        issue: str(x.issue),
        quote: str(x.quote) || undefined,
        mitigation: str(x.mitigation),
      }))
      .filter((x) => x.issue)
      .slice(0, 5)
    : [];
  const fieldworkQuestions = Array.isArray(parsed.fieldworkQuestions)
    ? parsed.fieldworkQuestions
      .filter((x): x is Record<string, unknown> => !!x && typeof x === 'object')
      .map((x) => {
        const rawTarget = str(x.target) as StructuredIcMemo['fieldworkQuestions'][number]['target'];
        return {
          target: VALID_TARGETS.has(rawTarget) ? rawTarget : '현장·점유자',
          question: str(x.question),
        };
      })
      .filter((x) => x.question)
      .slice(0, 6)
    : [];

  const body: Omit<StructuredIcMemo, 'grounding'> = {
    verdict,
    summaryText: str(parsed.summaryText) || str(parsed.summary) || cleaned.slice(0, 1000),
    bullCase: strArr(parsed.bullCase, 4),
    bearCase: strArr(parsed.bearCase, 4),
    bidStrategy: str(parsed.bidStrategy),
    legalTraps,
    fieldworkQuestions,
    referencedLaws: strArr(parsed.referencedLaws, 8),
  };

  return {
    ...body,
    grounding: verifyMemoGrounding(body, inputContext),
  };
}

/** claude 구독 CLI 1회 호출 → 모델 최종 텍스트. (claude-verify-cli.ts와 동일 패턴) */
async function runClaude(prompt: string, timeoutMs = 120_000): Promise<string> {
  const out = await new Promise<string>((resolve, reject) => {
    const cp = spawn('claude', [...CLAUDE_PRINT_ARGS], { stdio: ['pipe', 'pipe', 'pipe'] });
    let stdout = '', stderr = '';
    const timer = setTimeout(() => { cp.kill('SIGKILL'); reject(new Error('claude CLI 타임아웃')); }, timeoutMs);
    cp.stdout.on('data', (d) => (stdout += d));
    cp.stderr.on('data', (d) => (stderr += d));
    cp.on('error', reject);
    cp.on('close', (code) => {
      clearTimeout(timer);
      if (code !== 0) return reject(new Error(`claude CLI exit ${code}: ${(stderr || stdout).slice(0, 200) || '(빈 stderr — 레이트리밋 추정)'}`));
      resolve(stdout);
    });
    cp.stdin.write(prompt);
    cp.stdin.end();
  });
  const envelope = JSON.parse(out) as { result?: string; is_error?: boolean; subtype?: string; api_error_status?: unknown };
  if (envelope.is_error || envelope.api_error_status || (envelope.subtype && envelope.subtype !== 'success')) {
    throw new Error(`claude 응답 오류: ${envelope.subtype ?? ''} ${JSON.stringify(envelope.api_error_status ?? '')}`.trim());
  }
  return (envelope.result ?? out).trim();
}

const sleep = (ms: number): Promise<void> => new Promise((r) => setTimeout(r, ms));

export async function generateStructuredMemo(c: MemoCandidate): Promise<StructuredIcMemo> {
  const prompt = buildMemoPrompt(c);
  const raw = await runClaude(prompt);
  return parseStructuredMemo(raw, prompt);
}

export async function generateMemo(c: MemoCandidate): Promise<string> {
  const structured = await generateStructuredMemo(c);
  return structured.summaryText;
}

/** claude CLI 사용 가능 여부(--version). */
export async function claudeCliAvailable(): Promise<boolean> {
  return new Promise((resolve) => {
    const cp = spawn('claude', ['--version'], { stdio: 'ignore' });
    cp.on('error', () => resolve(false));
    cp.on('close', (code) => resolve(code === 0));
  });
}

/** 통과 + 정밀 추천·조건부 상위 N건에 구조화 의견서 생성(미래 매각기일만). 해시 동일하면 캐시 재사용. */
export async function generateMemosForTopCandidates(n: number): Promise<{ candidates: number; generated: number; cached: number; failed: number }> {
  const rows = await query<{
    id: number; case_no: string; address: string; property_type: string;
    av: number | null; mb: number | null; sm: number | null; ts: number | null;
    inq_cnt: number | null; interest_cnt: number | null;
    report: ListingReport | null;
    income: IncomeAnalysis | null;
    eviction: EvictionAnalysis | null;
    p_status: string | null; p_conf: string | null;
    p_cons: number | null; p_rec: number | null; p_cap: number | null; p_reasons: string[] | null;
  }>(
    `select l.id, l.case_no, l.address, l.property_type,
            l.appraisal_value::float8 av, l.min_bid_price::float8 mb,
            l.inq_cnt, l.interest_cnt, loc.safety_margin::float8 sm, s.total_score::int ts,
            loc.report, loc.income, loc.eviction,
            p.status as p_status, p.confidence as p_conf,
            p.conservative_value::float8 as p_cons, p.recommended_bid::float8 as p_rec,
            p.hard_cap_bid::float8 as p_cap, p.reason_codes as p_reasons
       from gm_scores s
       join gm_listings l on l.id = s.listing_id
       join gm_location_analysis loc on loc.listing_id = l.id
       left join gm_precision_evaluations p on p.listing_id = l.id
      where (s.passed_filter = true or p.status in ('recommended', 'conditional') or l.is_favorite = true)
        and (l.sale_date is null or l.sale_date >= current_date)
      order by (p.status = 'recommended') desc nulls last, l.is_favorite desc, s.total_score desc nulls last
      limit $1`,
    [n],
  );

  let generated = 0, cached = 0, failed = 0;
  for (const row of rows) {
    if (!row.report || row.report.headline?.startsWith('[데이터 불완전]')) continue;
    const c: MemoCandidate = {
      id: row.id, caseNo: row.case_no, address: row.address, propertyType: row.property_type,
      appraisal: row.av, minBid: row.mb, safetyMargin: row.sm, totalScore: row.ts,
      inq: row.inq_cnt, interest: row.interest_cnt, report: row.report,
      income: row.income,
      eviction: row.eviction,
      precision: row.p_status
        ? {
          status: row.p_status,
          confidence: row.p_conf ?? 'low',
          conservativeValue: row.p_cons,
          recommendedBid: row.p_rec,
          hardCapBid: row.p_cap,
          reasonCodes: Array.isArray(row.p_reasons) ? row.p_reasons : [],
        }
        : null,
    };
    const h = memoHash(c);
    if (row.report.memo && row.report.structuredMemo && row.report.memoHash === h) { cached++; continue; }

    // 구독 CLI 버스트 레이트리밋 대비: 실패 시 백오프 재시도(최대 3회), 성공 후 호출 간 간격.
    let structured: StructuredIcMemo | null = null;
    for (let attempt = 1; attempt <= 3 && structured == null; attempt++) {
      try {
        const out = await generateStructuredMemo(c);
        if (out.summaryText) structured = out;
        else if (attempt === 3) failed++;
      } catch (e) {
        if (attempt === 3) { failed++; console.error(`의견서 실패 ${row.case_no}: ${e instanceof Error ? e.message : e}`); }
        else await sleep(5000 * attempt);
      }
    }
    if (structured) {
      await query('update gm_location_analysis set report = report || $2::jsonb where listing_id = $1', [
        row.id,
        JSON.stringify({
          memo: structured.summaryText,
          structuredMemo: structured,
          memoModel: MEMO_MODEL,
          memoHash: h,
        }),
      ]);
      generated++;
      await sleep(Number(process.env.MEMO_THROTTLE_MS) || 1500);
    }
  }
  return { candidates: rows.length, generated, cached, failed };
}
