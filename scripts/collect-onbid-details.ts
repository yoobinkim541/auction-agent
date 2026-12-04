/**
 * 온비드 공매 물건 상세·입찰정보 수집 → gm_onbid_details.
 *   npm run collect:onbid-details
 * 화면에 보이는 물건(물건관리번호별 가장 이른 진행 회차) 중 아직 안 받았거나, 목록의 수정일시가 바뀌었거나,
 * 받은 지 ONBID_DETAIL_REFRESH_DAYS 일이 지난 것을 하루 ONBID_DETAIL_LIMIT 건까지 받는다(안 받은 것·마감 가까운 것 먼저).
 * data.go.kr 15157247·15157251 활용신청이 필요하다(개발계정 API별 하루 1,000회). 법원경매 평가·추천과 무관한 표시용 자료다.
 */
import 'dotenv/config';
import { pool, query } from '../shared/db.ts';
import { fetchOnbidBidInfo, fetchOnbidDetail } from '../crawler/adapters/onbid-detail.ts';
import { readOnbidDetailOptions, runOnbidDetails, type OnbidDetailSave, type OnbidDetailTarget } from './onbid-detail-run.ts';

const PAUSE_MS = 200;

async function targets(limit: number, refreshDays: number): Promise<OnbidDetailTarget[]> {
  return query<OnbidDetailTarget>(
    `with cur as (
       select distinct on (cltr_mng_no) cltr_mng_no, pbct_cdtn_no, bid_end_at, raw_json->>'mdfcnDt' as mdfcn
         from gm_onbid_items
        where last_seen_at > now() - interval '3 days'
          and (bid_end_at is null or bid_end_at >= now())
        order by cltr_mng_no, bid_begin_at asc nulls last, pbct_cdtn_no
     )
     select c.cltr_mng_no as "cltrMngNo", c.pbct_cdtn_no::float8 as "pbctCdtnNo", c.mdfcn as "listMdfcnDt"
       from cur c
       left join gm_onbid_details d on d.cltr_mng_no = c.cltr_mng_no and d.pbct_cdtn_no = c.pbct_cdtn_no
      where d.cltr_mng_no is null
         or d.detail_fetched_at is null or d.bid_fetched_at is null
         or d.list_mdfcn_dt is distinct from c.mdfcn
         or least(d.detail_fetched_at, d.bid_fetched_at) < now() - make_interval(days => $2::int)
      order by (d.cltr_mng_no is null) desc, c.bid_end_at asc nulls last, c.cltr_mng_no
      limit $1`,
    [limit, refreshDays],
  );
}

/** 받은 쪽만 덮어쓴다. 목록 수정일시는 양쪽을 다 받았을 때만 적는다. */
async function save(t: OnbidDetailTarget, s: OnbidDetailSave): Promise<void> {
  await query(
    `insert into gm_onbid_details as d (cltr_mng_no, pbct_cdtn_no, detail, bid, list_mdfcn_dt, detail_fetched_at, bid_fetched_at)
     values ($1, $2, $3::jsonb, $4::jsonb, case when $7 then $8::text end, case when $5 then now() end, case when $6 then now() end)
     on conflict (cltr_mng_no, pbct_cdtn_no) do update set
       detail = case when $5 then excluded.detail else d.detail end,
       detail_fetched_at = case when $5 then now() else d.detail_fetched_at end,
       bid = case when $6 then excluded.bid else d.bid end,
       bid_fetched_at = case when $6 then now() else d.bid_fetched_at end,
       list_mdfcn_dt = case when $7 then $8::text else d.list_mdfcn_dt end`,
    [
      t.cltrMngNo, t.pbctCdtnNo,
      s.detail?.value ? JSON.stringify(s.detail.value) : null, s.bid?.value ? JSON.stringify(s.bid.value) : null,
      s.detail !== undefined, s.bid !== undefined, s.complete, t.listMdfcnDt,
    ],
  );
}

async function main(): Promise<void> {
  const key = process.env.MOLIT_SERVICE_KEY;
  if (!key) throw new Error('MOLIT_SERVICE_KEY(data.go.kr 디코딩 키)가 필요합니다');
  const opt = readOnbidDetailOptions();
  if (opt.limit === 0) { console.log('[onbid-detail] ONBID_DETAIL_LIMIT=0 — 받지 않음'); return; }
  const list = await targets(opt.limit, opt.refreshDays);
  const sum = await runOnbidDetails(list, {
    fetchDetail: (t) => fetchOnbidDetail(key, t.cltrMngNo, t.pbctCdtnNo),
    fetchBid: (t) => fetchOnbidBidInfo(key, t.cltrMngNo, t.pbctCdtnNo),
    save,
    pause: () => new Promise((r) => setTimeout(r, PAUSE_MS)),
    warn: (m) => console.warn(`[onbid-detail] ⚠ ${m}`),
  });
  console.log(
    `[onbid-detail] 대상 ${sum.targets}건 중 ${sum.saved}건 저장(상세 ${sum.detailSaved} · 입찰정보 ${sum.bidSaved} · 자료 없음 응답 ${sum.missing})`
    + ` · 실패 ${sum.failed}건 · 호출 ${sum.calls}회`,
  );
  if (sum.stopped === 'key') {
    console.error(`[onbid-detail] ✖ 활용신청 필요 — data.go.kr 15157247(물건 상세)·15157251(입찰정보)를 같은 계정으로 신청해야 합니다: ${sum.stopMessage}`);
    process.exitCode = 1;
  } else if (sum.stopped) {
    console.error(`[onbid-detail] ✖ 중단: ${sum.stopMessage}`);
    process.exitCode = 1;
  }
}

main()
  .catch((e: unknown) => {
    console.error('[onbid-detail] 실패:', e instanceof Error ? e.message : e);
    process.exitCode = 1;
  })
  .finally(() => pool().end());
