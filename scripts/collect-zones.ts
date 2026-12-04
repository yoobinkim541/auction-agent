/**
 * 정비구역 표시용 자료 수집(R6).
 *   ① 서울 정비사업장 목록(정보몽땅) — ZONE_PROJECT_REFRESH_DAYS(기본 7일)마다 요청 1건으로 전체를 바꿔 넣고,
 *      대표지번의 좌표를 VWorld 주소 검색으로 찾는다.
 *   ② 진행 중인 매물의 필지가 정비구역 등에 들어가는지 — VWorld 주소 검색 + 토지이용계획, 하루 ZONE_LOOKUP_LIMIT(기본 1,500건),
 *      같은 매물은 ZONE_RECHECK_DAYS(기본 90일) 뒤에 다시.
 * 법원경매정보를 부르지 않는다. 표시 전용이며 추천·정밀 평가·ML 에 쓰지 않는다.
 * 사용: npm run collect:zones
 */
import 'dotenv/config';
import { query, pool } from '../shared/db.ts';
import { fetchSeoulProjects } from '../crawler/adapters/seoul-cleanup.ts';
import {
  VworldStopError, ZONE_MAX_CONSECUTIVE_ERRORS, parseVworldParcel, runZoneLookup, vworldLandUseRequest, vworldParcelRequest, type ZoneTarget,
} from '../pipeline/location/zones.ts';
import { jibunQuery } from '../shared/zones.ts';
import { PROJECT_GEOCODE_LIMIT, readZoneOptions } from './zone-budget.ts';

const pause = (): Promise<void> => new Promise((resolve) => setTimeout(resolve, 120));

async function refreshSeoulProjects(refreshDays: number): Promise<void> {
  if (refreshDays === 0) { console.log('[collect-zones] ZONE_PROJECT_REFRESH_DAYS=0 — 사업장 목록 건너뜀'); return; }
  const last = await query<{ fresh: boolean }>(
    `select coalesce(max(fetched_at) > now() - make_interval(days => $1), false) as fresh
       from gm_redevelopment_projects where source = 'seoul'`,
    [refreshDays],
  );
  if (last[0]?.fresh) { console.log(`[collect-zones] 서울 사업장 목록은 ${refreshDays}일 안에 받았음 — 건너뜀`); return; }
  const projects = await fetchSeoulProjects();
  // 한 문장으로 바꿔 넣는다(중간에 실패하면 기존 목록이 그대로 남는다). 대표지번이 그대로면 좌표를 물려받는다.
  await query(
    `with incoming as (
       select * from unnest($1::text[], $2::text[], $3::text[], $4::text[], $5::text[], $6::text[], $7::text[])
              as t(key, gu, kind, name, lot, stage, map_id)
     ), gone as (
       delete from gm_redevelopment_projects p
        where p.source = 'seoul' and not exists (select 1 from incoming i where i.key = p.key)
     )
     insert into gm_redevelopment_projects as p (source, key, gu, kind, name, lot, stage, map_id, fetched_at)
     select 'seoul', key, gu, kind, name, lot, stage, map_id, now() from incoming
     on conflict (source, key) do update set
       kind = excluded.kind, name = excluded.name, stage = excluded.stage, map_id = excluded.map_id, fetched_at = excluded.fetched_at,
       lat = case when p.gu = excluded.gu and p.lot = excluded.lot then p.lat end,
       lng = case when p.gu = excluded.gu and p.lot = excluded.lot then p.lng end,
       geocode_tried_at = case when p.gu = excluded.gu and p.lot = excluded.lot then p.geocode_tried_at end,
       gu = excluded.gu, lot = excluded.lot`,
    [
      projects.map((p) => p.key), projects.map((p) => p.gu), projects.map((p) => p.kind), projects.map((p) => p.name),
      projects.map((p) => p.lot), projects.map((p) => p.stage), projects.map((p) => p.mapId),
    ],
  );
  console.log(`[collect-zones] 서울 사업장 ${projects.length}곳 갱신`);
}

/**
 * 대표지번의 좌표. 다른 필지로 보정된 결과도 근처라 받는다(구역 위치를 어림하는 용도).
 * 인증키·한도 오류로 멈췄으면 false — 같은 키로 매물 조회를 이어 가지 않게 한다.
 */
async function geocodeProjects(key: string): Promise<boolean> {
  const targets = await query<{ key: string; gu: string; lot: string }>(
    `select key, gu, lot from gm_redevelopment_projects
      where source = 'seoul' and lat is null and (geocode_tried_at is null or geocode_tried_at < now() - interval '30 days')
      order by (geocode_tried_at is null) desc, key
      limit $1`,
    [PROJECT_GEOCODE_LIMIT],
  );
  let found = 0;
  let errors = 0;
  let streak = 0;
  let keyOk = true;
  for (const t of targets) {
    const q = jibunQuery(`서울특별시 ${t.gu} ${t.lot}`);
    let at: { lat: number; lng: number } | null = null;
    if (q) {
      try {
        const parcel = parseVworldParcel(await vworldParcelRequest(key, q.query), q.lotCode);
        await pause();
        if (!parcel) throw new Error('주소 검색 응답 형식이 다름');
        if (parcel.status !== 'not_found') at = { lat: parcel.lat, lng: parcel.lng };
        streak = 0;
      } catch (e) {
        if (e instanceof VworldStopError) { console.error(`[collect-zones] ✖ 사업장 좌표 중단: ${e.message}`); process.exitCode = 1; keyOk = false; break; }
        // 일시 오류는 기록하지 않아 다음 실행에서 다시 본다.
        errors += 1;
        streak += 1;
        if (streak >= ZONE_MAX_CONSECUTIVE_ERRORS) { console.error(`[collect-zones] ✖ 사업장 좌표 연속 오류 ${streak}건 — 중단`); process.exitCode = 1; break; }
        continue;
      }
    }
    await query(
      `update gm_redevelopment_projects set lat = $3, lng = $4, geocode_tried_at = now() where source = 'seoul' and key = $1 and lot = $2`,
      [t.key, t.lot, at?.lat ?? null, at?.lng ?? null],
    );
    if (at) found += 1;
  }
  if (targets.length) console.log(`[collect-zones] 사업장 좌표 ${found}/${targets.length}곳 찾음${errors ? ` · 오류 ${errors}건` : ''}`);
  return keyOk;
}

async function lookupListings(key: string, lookupLimit: number, recheckDays: number): Promise<void> {
  if (lookupLimit === 0) { console.log('[collect-zones] ZONE_LOOKUP_LIMIT=0 — 매물 조회 건너뜀'); return; }
  // 아직 안 본 매물 먼저, 그다음 관심물건, 매각기일이 가까운 순.
  const targets = await query<{ id: string; address: string }>(
    `select l.id::text, l.address
       from gm_listings l
       left join gm_listing_zones z on z.listing_id = l.id
      where l.sale_date >= current_date and l.crawled_at > now() - interval '7 days' and l.address is not null
        and (z.listing_id is null or z.checked_at < now() - make_interval(days => $2))
      order by (z.listing_id is null) desc, l.is_favorite desc, l.sale_date, l.id
      limit $1`,
    [lookupLimit, recheckDays],
  );
  const counts: Record<string, number> = {};
  let inZone = 0;
  const summary = await runZoneLookup(
    targets.map((t): ZoneTarget => ({ listingId: Number(t.id), address: t.address })),
    lookupLimit * 2,
    { parcel: (q) => vworldParcelRequest(key, q), landUse: (pnu) => vworldLandUseRequest(key, pnu), pause },
    async (target, result) => {
      await query(
        `insert into gm_listing_zones (listing_id, status, jibun, pnu, zones, checked_at)
         values ($1, $2, $3, $4, $5::jsonb, now())
         on conflict (listing_id) do update set
           status = excluded.status, jibun = excluded.jibun, pnu = excluded.pnu, zones = excluded.zones, checked_at = excluded.checked_at`,
        [target.listingId, result.status, result.jibun, result.pnu, JSON.stringify(result.zones)],
      );
      counts[result.status] = (counts[result.status] ?? 0) + 1;
      if (result.zones.length) inZone += 1;
    },
  );
  const byStatus = Object.entries(counts).map(([k, v]) => `${k} ${v}`).join(' · ');
  console.log(`[collect-zones] 매물 ${targets.length}건 중 ${summary.saved}건 저장(${byStatus || '없음'}) · 지정 있음 ${inZone}건 · VWorld ${summary.calls}건 · 오류 ${summary.errors}건`);
  if (summary.stopped) {
    console.error(`[collect-zones] ✖ 멈춤: ${summary.stopped}`);
    if (summary.stopped !== '호출 상한') process.exitCode = 1;
  }
}

async function main(): Promise<void> {
  const options = readZoneOptions();
  const key = process.env.VWORLD_KEY;
  try {
    await refreshSeoulProjects(options.projectRefreshDays);
  } catch (e) {
    process.exitCode = 1;
    console.error(`[collect-zones] ✖ 서울 사업장 목록 실패(기존 목록 유지): ${e instanceof Error ? e.message : String(e)}`);
  }
  if (!key) { console.log('[collect-zones] VWORLD_KEY 없음 — 좌표·토지이용계획 조회 건너뜀'); return; }
  if (!(await geocodeProjects(key))) { console.error('[collect-zones] ✖ 인증키·한도 오류 — 매물 조회 건너뜀'); return; }
  await lookupListings(key, options.lookupLimit, options.recheckDays);
}

main()
  .catch((e) => { console.error('collect-zones 실패:', e instanceof Error ? e.message : e); process.exitCode = 1; })
  .finally(() => pool().end());
