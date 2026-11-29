/**
 * 건축물대장 표제부(사용승인연도·층수·주용도·세대수) 배치 백필 스크립트.
 *
 * 배경: docs/phase2/ml-plan.md 에 기록된 대로 연립다세대 13,437건 중 approvalDate 커버리지가 2.9%(388건)에
 * 불과해 AVM building_age 피처(빌라 MdAPE 13.8% → 11.8%)와 동·연식 비교군 매칭이 제한되어 있었다.
 * data.go.kr 건축HUB API(BldRgstHubService)를 우선 조회해 gm_location_analysis.building 을 보강한다.
 *
 * 사용:
 *   npm run backfill:building -- --limit=500 --types=villa,officetel
 *   npm run backfill:building -- --limit=200 --active-only
 */
import 'dotenv/config';
import { query, pool } from '../shared/db.ts';
import { enrichListingRecords, mergeBuilding } from '../pipeline/location/public-records.ts';
import type { BuildingInfo, Listing, PropertyType } from '../shared/types.ts';

interface BackfillRow {
  id: number;
  case_no: string;
  item_no: string | null;
  court: string;
  address: string;
  road_address: string | null;
  property_type: PropertyType;
  appraisal_value: number;
  min_bid_price: number;
  fail_count: number | null;
  sale_date: string | null;
  area_m2: number | null;
  is_collective_building: boolean | null;
  source: 'deonakchal' | 'courtauction';
  crawled_at: Date | string;
  building: BuildingInfo | null;
}

async function main(): Promise<void> {
  const limitArg = process.argv.find((a) => a.startsWith('--limit='));
  const limit = Math.max(1, parseInt(limitArg?.split('=')[1] ?? process.env.BUILDING_BACKFILL_LIMIT ?? '300', 10) || 300);
  const typesArg = process.argv.find((a) => a.startsWith('--types='));
  const types = (typesArg?.split('=')[1] ?? 'villa,officetel,apartment')
    .split(',')
    .map((s) => s.trim())
    .filter(Boolean);
  const activeOnly = process.argv.includes('--active-only');

  const rows = await query<BackfillRow>(
    `select l.id, l.case_no, l.item_no, l.court, l.address, l.road_address, l.property_type,
            coalesce(l.appraisal_value, 0)::float8 as appraisal_value,
            coalesce(l.min_bid_price, 0)::float8 as min_bid_price,
            l.fail_count, l.sale_date::text as sale_date, l.area_m2::float8 as area_m2,
            l.is_collective_building, l.source, l.crawled_at, loc.building
       from gm_listings l
       join gm_location_analysis loc on loc.listing_id = l.id
      where l.property_type = any($1::text[])
        and (loc.building is null or nullif(trim(coalesce(loc.building->>'approvalDate', '')), '') is null)
        ${activeOnly ? 'and (l.sale_date is null or l.sale_date >= current_date)' : ''}
      order by (l.sale_date >= current_date) desc nulls last, l.sale_date asc nulls last, l.id desc
      limit $2`,
    [types, limit],
  );

  console.log(`[backfill:building] 대상 ${rows.length}건 (types=${types.join(',')}, activeOnly=${activeOnly})`);
  let updated = 0;
  let missed = 0;
  let failed = 0;

  for (const r of rows) {
    const listing: Listing = {
      caseNo: r.case_no,
      itemNo: r.item_no ?? '1',
      court: r.court,
      address: r.address,
      roadAddress: r.road_address ?? undefined,
      propertyType: r.property_type,
      appraisalValue: r.appraisal_value,
      minBidPrice: r.min_bid_price,
      failCount: r.fail_count ?? 0,
      saleDate: r.sale_date ?? undefined,
      areaM2: r.area_m2 ?? undefined,
      isCollectiveBuilding: r.is_collective_building ?? false,
      source: r.source,
      crawledAt: r.crawled_at instanceof Date ? r.crawled_at.toISOString() : r.crawled_at,
    };
    try {
      // existing.building.mainUse 만 있고 approvalDate 가 비어 있는 행도 건축물대장 표제부를 조회하도록
      // building 은 비우고 gongPrice 는 더미(1)로 넘겨 불필요한 공시가격 외부 호출을 생략한다.
      const extra = await enrichListingRecords(listing, { gongPrice: 1 });
      const merged = mergeBuilding(r.building ?? undefined, extra.building);
      if (merged?.approvalDate || (merged && JSON.stringify(merged) !== JSON.stringify(r.building))) {
        await query(
          `update gm_location_analysis set building = $2::jsonb where listing_id = $1`,
          [r.id, JSON.stringify(merged)],
        );
        updated++;
      } else {
        missed++;
      }
    } catch (err) {
      failed++;
      console.warn(`[backfill:building] 실패 ${r.case_no}: ${err instanceof Error ? err.message : String(err)}`);
    }
    if ((updated + missed + failed) % 50 === 0) {
      console.log(`[backfill:building] 진행 ${updated + missed + failed}/${rows.length} (갱신 ${updated} · 미확보 ${missed} · 오류 ${failed})`);
    }
  }
  console.log(`[backfill:building] 완료: 갱신 ${updated} · 미확보 ${missed} · 오류 ${failed}`);
  await pool().end();
}

main().catch((err) => {
  console.error(err);
  process.exitCode = 1;
});
