/**
 * 사건 문건·송달 내역 수집 — 법원경매정보 사건상세조회의 문건/송달내역을 gm_case_events 에 쌓는다.
 *   사건당 요청 1건. 하루 상한(CASE_DOCS_LIMIT, 기본 120)까지만, 아래 순서로 고른다.
 *     ① 관심 표시·검토 중인 물건의 사건  ② 정밀 평가 추천·조건부 후보의 사건  ③ 매각기일이 14일 안인 사건
 *   같은 사건은 재수집 주기(scripts/case-docs-budget.ts)가 지나야 다시 본다. 호출량 근거는 docs/crawl-proxy.md §6.
 *   IP 차단(ipcheck=false)이나 연속 실패 5건이면 그 자리에서 멈춘다.
 * 사용: npm run collect:docs   (CASE_DOCS_LIMIT=0 이면 아무것도 하지 않는다)
 */
import 'dotenv/config';
import { query, pool } from '../shared/db.ts';
import {
  CourtAuctionBlockedError, collectCaseDocuments, courtCodeByName, queryableCourtNames,
  type CaseDocsTarget, type CaseDocuments,
} from '../crawler/adapters/courtauction.ts';
import { toCaseEventRows } from '../shared/case-signals.ts';
import { readCaseDocsOptions } from './case-docs-budget.ts';

interface TargetRow { court: string; case_no: string; tier: number }

interface Counters { fetched: number; failed: number; newEvents: number; newSignals: number }

async function saveDocuments(target: CaseDocsTarget, documents: CaseDocuments, counters: Counters): Promise<void> {
  const rows = toCaseEventRows([...documents.docs, ...documents.deliveries]);
  // 이 사건을 처음 수집하는 것이면 과거 줄은 알림 대상에서 뺀다(첫 수집에 알림이 쏟아지지 않게).
  const prior = await query<{ fetched_at: string | null }>(
    `select fetched_at::text from gm_case_doc_fetches where court = $1 and case_no = $2`, [target.court, target.caseNo],
  );
  const firstFetch = !prior[0]?.fetched_at;
  if (rows.length) {
    const saved = await query<{ inserted: boolean; signal: string | null }>(
      `insert into gm_case_events (court, case_no, kind, event_date, body, seq, result, signal, notified)
       select $1, $2, t.kind, t.event_date::date, t.body, t.seq, t.result, t.signal, $9
         from unnest($3::text[], $4::text[], $5::text[], $6::int[], $7::text[], $8::text[])
              as t(kind, event_date, body, seq, result, signal)
       on conflict (court, case_no, kind, event_date, body, seq)
       do update set result = excluded.result, signal = excluded.signal
       returning (xmax = 0) as inserted, signal`,
      [
        target.court, target.caseNo,
        rows.map((r) => r.kind), rows.map((r) => r.date), rows.map((r) => r.text), rows.map((r) => r.seq),
        rows.map((r) => r.result), rows.map((r) => r.signal), firstFetch,
      ],
    );
    for (const s of saved) {
      if (!s.inserted) continue;
      counters.newEvents += 1;
      if (s.signal && !firstFetch) counters.newSignals += 1;
    }
  }
  await query(
    `insert into gm_case_doc_fetches (court, case_no, fetched_at, tried_at, n_docs, n_deliveries, error)
     values ($1, $2, now(), now(), $3, $4, null)
     on conflict (court, case_no) do update set
       fetched_at = excluded.fetched_at, tried_at = excluded.tried_at,
       n_docs = excluded.n_docs, n_deliveries = excluded.n_deliveries, error = null`,
    [target.court, target.caseNo, documents.docs.length, documents.deliveries.length],
  );
  counters.fetched += 1;
}

async function saveFailure(target: CaseDocsTarget, message: string, counters: Counters): Promise<void> {
  await query(
    `insert into gm_case_doc_fetches (court, case_no, fetched_at, tried_at, error)
     values ($1, $2, null, now(), $3)
     on conflict (court, case_no) do update set tried_at = excluded.tried_at, error = excluded.error`,
    [target.court, target.caseNo, message.slice(0, 300)],
  );
  counters.failed += 1;
}

async function main(): Promise<void> {
  const options = readCaseDocsOptions();
  if (options.limit === 0) { console.log('[collect-case-docs] CASE_DOCS_LIMIT=0 — 건너뜀'); return; }

  const targets = await query<TargetRow>(
    `with c as (
       select l.court, l.case_no, min(l.sale_date) as sale_date,
              bool_or(l.is_favorite or coalesce(d.decision in ('reviewing','favorite','fieldwork','bid_review'), false)) as tracked,
              bool_or(coalesce(p.status in ('recommended','conditional'), false)) as candidate
         from gm_listings l
         left join gm_current_decisions d on d.listing_id = l.id
         left join gm_precision_evaluations p on p.listing_id = l.id
        where l.sale_date >= current_date and l.court = any($1::text[]) and l.case_no ~ '^[0-9]{4}타경[0-9]{1,6}$'
        group by l.court, l.case_no
     ), t as (
       select c.*, case when c.tracked then 0 when c.candidate then 1 else 2 end as tier, f.fetched_at, f.tried_at
         from c left join gm_case_doc_fetches f on f.court = c.court and f.case_no = c.case_no
     )
     select court, case_no, tier
       from t
      where (tier < 2 or sale_date <= current_date + $5::int)
        and (tried_at is null
             or (tier = 0 and tried_at < now() - make_interval(hours => $2))
             or (tier = 1 and (tried_at < now() - make_interval(days => $3)
                               or (sale_date <= current_date + 3 and tried_at < now() - make_interval(hours => $2))))
             or (tier = 2 and tried_at < now() - make_interval(days => $4)))
      order by tier, (fetched_at is null) desc, sale_date, court, case_no
      limit $6`,
    [
      queryableCourtNames(), options.trackedRefreshHours, options.candidateRefreshDays, options.generalRefreshDays,
      options.generalHorizonDays, options.limit,
    ],
  );

  const picked: CaseDocsTarget[] = [];
  const tiers = [0, 0, 0];
  for (const t of targets) {
    const cortOfcCd = courtCodeByName(t.court);
    if (!cortOfcCd) continue;
    picked.push({ court: t.court, caseNo: t.case_no, cortOfcCd });
    tiers[t.tier] = (tiers[t.tier] ?? 0) + 1;
  }
  console.log(`[collect-case-docs] 대상 ${picked.length}건 (관심·검토 ${tiers[0]} · 추천 후보 ${tiers[1]} · 기일 임박 ${tiers[2]}) / 상한 ${options.limit}`);

  const counters: Counters = { fetched: 0, failed: 0, newEvents: 0, newSignals: 0 };
  try {
    await collectCaseDocuments(
      picked,
      (target, documents) => saveDocuments(target, documents, counters),
      (target, message) => saveFailure(target, message, counters),
    );
  } catch (e) {
    process.exitCode = 1;
    console.error(e instanceof CourtAuctionBlockedError
      ? '[collect-case-docs] ✖ IP 차단(ipcheck=false) — 남은 사건을 포기하고 멈춤'
      : `[collect-case-docs] ✖ 중단: ${e instanceof Error ? e.message : String(e)}`);
  }
  console.log(`[collect-case-docs] 수집 ${counters.fetched}건 · 실패 ${counters.failed}건 · 새 줄 ${counters.newEvents} · 새 신호 ${counters.newSignals}`);
}

main()
  .catch((e) => { console.error('collect-case-docs 실패:', e instanceof Error ? e.message : e); process.exitCode = 1; })
  .finally(() => pool().end());
