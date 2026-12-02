/**
 * 온비드 공매 수집 — 입찰 중·예정 부동산 물건(gm_onbid_items)과 개찰 결과(gm_onbid_results).
 *   npm run crawl:onbid                         # 물건 전체 + 결과(마지막 개찰일 3일 전부터 오늘까지)
 *   npm run crawl:onbid -- --items-only | --results-only
 *   npm run crawl:onbid -- --from=20260701      # 결과 백필 시작일(yyyyMMdd)
 *   npm run crawl:onbid -- --region=서울,경기 --max-calls=200
 * 개발계정은 API별 하루 1,000회라 API마다 호출 상한(--max-calls, 기본 200)을 둔다. 물건은 지우지 않고
 * last_seen_at 을 갱신한다(목록에서 빠진 물건은 화면 쿼리가 거른다). gm_crawl_runs 에는 남기지 않는다 —
 * 그 테이블의 신선도는 법원경매 수집 감시용이라 공매 성공이 법원 수집 공백을 가린다.
 */
import 'dotenv/config';
import { pool, query } from '../shared/db.ts';
import {
  fetchOnbidPage, monthWindows, normalizeOnbidItem, normalizeOnbidResult,
  ONBID_ITEMS_URL, ONBID_PAGE_ROWS, ONBID_PROPERTY_DIVISIONS, ONBID_RESULTS_URL, ONBID_SIDO,
  type OnbidItem, type OnbidRawItem, type OnbidRawResult, type OnbidResult,
} from '../crawler/adapters/onbid.ts';

const RESULTS_DEFAULT_FROM = '20260701';

interface Budget { left: number }

class BudgetExhausted extends Error {}

function arg(name: string): string | undefined {
  const a = process.argv.find((x) => x.startsWith(`--${name}=`));
  return a?.slice(name.length + 3);
}

function spend(b: Budget): void {
  if (b.left <= 0) throw new BudgetExhausted('호출 상한 도달');
  b.left -= 1;
}

const ymd = (d: Date): string => d.toLocaleDateString('sv-SE', { timeZone: 'Asia/Seoul' }).replaceAll('-', '');

async function upsertItems(items: OnbidItem[]): Promise<number> {
  if (!items.length) return 0;
  const rows = await query<{ inserted: boolean }>(
    `insert into gm_onbid_items as t (
       cltr_mng_no, pbct_cdtn_no, onbid_cltr_no, pbanc_no, pbct_no, prpt_div_cd, prpt_div, name, sido, sgg, emd,
       usage_mid, usage_small, property_type, appraisal_value, min_bid_price, fail_count, bid_round,
       bid_begin_at, bid_end_at, status, private_contract, share_sale, bundle_sale, eviction_by,
       land_m2, building_m2, org_name, raw_json, last_seen_at)
     select x."cltrMngNo", x."pbctCdtnNo", x."onbidCltrNo", x."pbancNo", x."pbctNo", x."prptDivCd", x."prptDiv", x.name,
            x.sido, x.sgg, x.emd, x."usageMid", x."usageSmall", x."propertyType", x."appraisalValue", x."minBidPrice",
            x."failCount", x."bidRound", x."bidBeginAt", x."bidEndAt", x.status, x."privateContract", x."shareSale",
            x."bundleSale", x."evictionBy", x."landM2", x."buildingM2", x."orgName", x.raw, now()
       from jsonb_to_recordset($1::jsonb) as x(
         "cltrMngNo" text, "pbctCdtnNo" bigint, "onbidCltrNo" bigint, "pbancNo" bigint, "pbctNo" bigint,
         "prptDivCd" text, "prptDiv" text, name text, sido text, sgg text, emd text, "usageMid" text, "usageSmall" text,
         "propertyType" text, "appraisalValue" bigint, "minBidPrice" bigint, "failCount" int, "bidRound" text,
         "bidBeginAt" timestamptz, "bidEndAt" timestamptz, status text, "privateContract" boolean, "shareSale" boolean,
         "bundleSale" boolean, "evictionBy" text, "landM2" numeric, "buildingM2" numeric, "orgName" text, raw jsonb)
     on conflict (cltr_mng_no, pbct_cdtn_no) do update set
       onbid_cltr_no = excluded.onbid_cltr_no, pbanc_no = excluded.pbanc_no, pbct_no = excluded.pbct_no,
       prpt_div_cd = excluded.prpt_div_cd, prpt_div = excluded.prpt_div, name = excluded.name, sido = excluded.sido,
       sgg = excluded.sgg, emd = excluded.emd, usage_mid = excluded.usage_mid, usage_small = excluded.usage_small,
       property_type = excluded.property_type, appraisal_value = excluded.appraisal_value,
       min_bid_price = excluded.min_bid_price, fail_count = excluded.fail_count, bid_round = excluded.bid_round,
       bid_begin_at = excluded.bid_begin_at, bid_end_at = excluded.bid_end_at, status = excluded.status,
       private_contract = excluded.private_contract, share_sale = excluded.share_sale,
       bundle_sale = excluded.bundle_sale, eviction_by = excluded.eviction_by, land_m2 = excluded.land_m2,
       building_m2 = excluded.building_m2, org_name = excluded.org_name, raw_json = excluded.raw_json,
       last_seen_at = excluded.last_seen_at
     returning (xmax = 0) as inserted`,
    [JSON.stringify(items)],
  );
  return rows.filter((r) => r.inserted).length;
}

async function upsertResults(results: OnbidResult[]): Promise<void> {
  if (!results.length) return;
  await query(
    `insert into gm_onbid_results (
       cltr_mng_no, pbct_cdtn_no, name, sido, usage_mid, usage_small, property_type, prpt_div,
       appraisal_value, min_bid_price, opened_at, status, winning_bid, valid_bidders, raw_json, crawled_at)
     select x."cltrMngNo", x."pbctCdtnNo", x.name, x.sido, x."usageMid", x."usageSmall", x."propertyType", x."prptDiv",
            x."appraisalValue", x."minBidPrice", x."openedAt", x.status, x."winningBid", x."validBidders", x.raw, now()
       from jsonb_to_recordset($1::jsonb) as x(
         "cltrMngNo" text, "pbctCdtnNo" bigint, name text, sido text, "usageMid" text, "usageSmall" text,
         "propertyType" text, "prptDiv" text, "appraisalValue" bigint, "minBidPrice" bigint, "openedAt" timestamptz,
         status text, "winningBid" bigint, "validBidders" int, raw jsonb)
     on conflict (cltr_mng_no, pbct_cdtn_no) do update set
       name = excluded.name, sido = excluded.sido, usage_mid = excluded.usage_mid, usage_small = excluded.usage_small,
       property_type = excluded.property_type, prpt_div = excluded.prpt_div,
       appraisal_value = excluded.appraisal_value, min_bid_price = excluded.min_bid_price,
       opened_at = excluded.opened_at, status = excluded.status, winning_bid = excluded.winning_bid,
       valid_bidders = excluded.valid_bidders, raw_json = excluded.raw_json, crawled_at = excluded.crawled_at`,
    [JSON.stringify(results)],
  );
}

/** pageNo 를 올려 가며 totalCount 를 다 받을 때까지 돈다. 페이지마다 onPage 로 바로 적재한다. */
async function paginate<T>(
  url: string, key: string, params: Record<string, string>, budget: Budget, onPage: (items: T[]) => Promise<void>,
): Promise<number> {
  let seen = 0;
  for (let page = 1; ; page++) {
    spend(budget);
    const res = await fetchOnbidPage<T>(url, key, { ...params, pageNo: String(page), numOfRows: String(ONBID_PAGE_ROWS) });
    await onPage(res.items);
    seen += res.items.length;
    if (res.items.length < ONBID_PAGE_ROWS || seen >= res.totalCount) return seen;
  }
}

async function crawlItems(key: string, regions: string[], budget: Budget): Promise<void> {
  for (const region of regions) {
    const sido = ONBID_SIDO[region]!;
    // 수의계약가능여부가 필수 조건이라 Y·N 을 따로 받는다(두 목록은 겹치지 않는다).
    for (const pvct of ['N', 'Y']) {
      let added = 0;
      const n = await paginate<OnbidRawItem>(ONBID_ITEMS_URL, key, {
        prptDivCd: ONBID_PROPERTY_DIVISIONS, pvctTrgtYn: pvct, dspsMthodCd: '0001', lctnSdnm: sido,
      }, budget, async (raw) => { added += await upsertItems(raw.map((r) => normalizeOnbidItem(r, sido))); });
      console.log(`[onbid] 물건 ${sido} 수의계약${pvct}: ${n.toLocaleString('ko-KR')}건 (신규 ${added.toLocaleString('ko-KR')})`);
    }
  }
}

/**
 * 시도별로 마지막 개찰일 7일 전이 든 달의 1일부터 다시 받는다. 달 단위로 처음부터 받으므로 호출 상한으로
 * 한 달 중간에 끊겨도 다음 실행이 그 달을 통째로 다시 채우고, 입찰마감→낙찰처럼 늦게 바뀐 상태도 갱신된다.
 */
async function resultsFrom(sido: string): Promise<string> {
  const rows = await query<{ d: string | null }>(
    `select to_char(date_trunc('month', (max(opened_at) at time zone 'Asia/Seoul') - interval '7 days'), 'YYYYMMDD') as d
       from gm_onbid_results where sido = $1`,
    [sido],
  );
  return rows[0]?.d ?? RESULTS_DEFAULT_FROM;
}

async function crawlResults(
  key: string, regions: string[], explicitFrom: string | undefined, to: string, budget: Budget,
): Promise<void> {
  // 시도를 바깥에 두어 한 시도의 달들을 시간순으로 끝까지 받는다 — 위 이어 받기 기준이 시도별이라서다.
  for (const region of regions) {
    const sido = ONBID_SIDO[region]!;
    for (const [start, end] of monthWindows(explicitFrom ?? await resultsFrom(sido), to)) {
      let kept = 0;
      const n = await paginate<OnbidRawResult>(ONBID_RESULTS_URL, key, {
        cltrTypeCd: '0001', prptDivCd: ONBID_PROPERTY_DIVISIONS, dspsMthodCd: '0001', lctnSdnm: sido,
        opbdDtStart: start, opbdDtEnd: end,
      }, budget, async (raw) => {
        const rows = raw.map((r) => normalizeOnbidResult(r, sido)).filter((r): r is OnbidResult => r !== null);
        kept += rows.length;
        await upsertResults(rows);
      });
      console.log(`[onbid] 결과 ${sido} ${start}~${end}: ${n.toLocaleString('ko-KR')}건 (적재 ${kept.toLocaleString('ko-KR')})`);
    }
  }
}

async function main(): Promise<void> {
  const key = process.env.MOLIT_SERVICE_KEY;
  if (!key) throw new Error('MOLIT_SERVICE_KEY(data.go.kr 디코딩 키)가 필요합니다');
  const regions = (arg('region') ?? Object.keys(ONBID_SIDO).join(',')).split(',').filter(Boolean);
  const unknown = regions.filter((r) => !ONBID_SIDO[r]);
  if (unknown.length) throw new Error(`지원하지 않는 지역: ${unknown.join(',')} (가능: ${Object.keys(ONBID_SIDO).join(',')})`);
  const maxCalls = Number(arg('max-calls') ?? 200);
  if (!Number.isInteger(maxCalls) || maxCalls < 1) throw new Error(`--max-calls 는 1 이상의 정수: ${arg('max-calls')}`);
  const explicitFrom = arg('from');
  if (explicitFrom !== undefined && !/^\d{8}$/.test(explicitFrom)) throw new Error(`--from 은 yyyyMMdd: ${explicitFrom}`);
  const itemsOnly = process.argv.includes('--items-only');
  const resultsOnly = process.argv.includes('--results-only');

  const run = async (label: string, job: (b: Budget) => Promise<void>): Promise<void> => {
    const budget: Budget = { left: maxCalls };
    try {
      await job(budget);
    } catch (e) {
      if (!(e instanceof BudgetExhausted)) throw e;
      console.warn(`[onbid] ⚠ ${label} 호출 상한 ${maxCalls}회 도달 — 남은 구간은 다음 실행에서 이어 받는다`);
    }
    console.log(`[onbid] ${label} 호출 ${maxCalls - budget.left}회`);
  };
  if (!resultsOnly) await run('물건', (b) => crawlItems(key, regions, b));
  if (!itemsOnly) await run('결과', (b) => crawlResults(key, regions, explicitFrom, ymd(new Date()), b));
}

main()
  .catch((e: unknown) => {
    console.error('[onbid] 실패:', e instanceof Error ? e.message : e);
    process.exitCode = 1;
  })
  .finally(() => pool().end());
