/**
 * 경매 예정 신규 접수 알림 — 새로 올라온 배당요구종기 공고 사건 가운데
 *   ① UPCOMING_WATCH_AREAS(쉼표 구분, "서울특별시 은평구")로 적어 둔 관심 지역의 사건
 *   ② 관심물건(★)에서 UPCOMING_WATCH_RADIUS_M(기본 1000m) 안의 사건
 * 만 텔레그램용 텍스트로 stdout 에 낸다(없으면 무출력 = 발송 생략). 발송은 deploy/evening-collect.sh 가 한다.
 * 처음 본 지 7일이 지난 사건은 알리지 않는다. 법원을 처음 훑을 때 이미 올라와 있던 사건도 알리지 않는다.
 * 사용: npm run watch:upcoming
 */
import 'dotenv/config';
import { query, pool } from '../shared/db.ts';
import {
  formatUpcomingAlert, matchWatchArea, nearestSpot, parseWatchAreas, type UpcomingAlertRow, type WatchedSpot,
} from '../shared/upcoming.ts';
import { readUpcomingOptions } from './upcoming-budget.ts';

interface PendingRow {
  court: string; case_no: string; address: string; list_kind: string; object_count: number;
  sido: string; sigungu: string; dong: string; decided_on: string | null; claim_deadline: string | null;
  lat: number | null; lng: number | null;
}

async function main(): Promise<void> {
  const options = readUpcomingOptions();
  const areas = parseWatchAreas(process.env.UPCOMING_WATCH_AREAS);
  const spots = (await query<{ case_no: string; lat: number; lng: number }>(
    `select distinct on (court, case_no, coalesce(nullif(item_no, ''), '1')) case_no, lat::float8, lng::float8
       from gm_listings
      where is_favorite and lat is not null and lng is not null
      order by court, case_no, coalesce(nullif(item_no, ''), '1'), crawled_at desc nulls last, id desc`,
  )).map((s): WatchedSpot => ({ label: s.case_no, lat: s.lat, lng: s.lng }));
  if (areas.length === 0 && spots.length === 0) return;

  // 이미 매각공고가 난 사건(매물 목록에 있는 사건)과 종기가 1년 넘게 지난 사건은 "예정"이 아니다(화면과 같은 조건).
  // 종기를 모르는 사건은 처음 본 날로 따진다.
  const pending = await query<PendingRow>(
    `select u.court, u.case_no, u.address, u.list_kind, u.object_count, u.sido, u.sigungu, u.dong,
            u.decided_on::text, u.claim_deadline::text, u.lat::float8, u.lng::float8
       from gm_upcoming_cases u
      where not u.notified and u.first_seen_at >= now() - interval '7 days'
        and (u.claim_deadline >= current_date - 365
             or (u.claim_deadline is null and u.first_seen_at >= now() - interval '365 days'))
        and not exists (select 1 from gm_listings l where l.court = u.court and l.case_no = u.case_no)
      order by u.first_seen_at, u.court, u.case_no`,
  );
  const rows: UpcomingAlertRow[] = [];
  for (const p of pending) {
    const area = matchWatchArea(areas, p);
    const near = p.lat != null && p.lng != null ? nearestSpot(spots, { lat: p.lat, lng: p.lng }, options.watchRadiusM) : null;
    const reason = near ? `관심물건 ${near.spot.label}에서 ${near.distanceM}m` : area ? `관심 지역 ${area}` : null;
    if (!reason) continue;
    rows.push({
      court: p.court, caseNo: p.case_no, address: p.address, listKind: p.list_kind, objectCount: p.object_count,
      decidedOn: p.decided_on, claimDeadline: p.claim_deadline, reason,
    });
  }
  if (rows.length === 0) return;
  // 줄 수 제한으로 본문에서 빠진 사건도 건수로는 알렸으므로 함께 표시한다.
  await query(
    `update gm_upcoming_cases u set notified = true
       from unnest($1::text[], $2::text[]) as t(court, case_no)
      where u.court = t.court and u.case_no = t.case_no`,
    [rows.map((r) => r.court), rows.map((r) => r.caseNo)],
  );
  console.log(formatUpcomingAlert(rows));
}

main()
  .catch((e) => { console.error('watch-upcoming 실패:', e instanceof Error ? e.message : e); process.exitCode = 1; })
  .finally(() => pool().end());
