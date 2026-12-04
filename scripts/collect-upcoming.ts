/**
 * 경매 예정 사건 수집 — 법원경매정보 배당요구종기 공고를 법원·담당계별로 받아 gm_upcoming_cases 에 쌓는다.
 *   법원 1곳 = 담당계 목록 1건 + 담당계마다 1건. 한 번 실행에 UPCOMING_REQUEST_LIMIT(기본 60)건까지만 보내고,
 *   오래 안 본 법원부터 훑는다(같은 법원은 UPCOMING_SWEEP_DAYS, 기본 7일 뒤에 다시). 호출량 근거는 docs/crawl-proxy.md §7.
 *   IP 차단(ipcheck=false)이나 법원 2곳 연속 실패면 그 자리에서 멈춘다. 끝나면 새 사건의 좌표를 카카오 주소 검색으로 찾는다.
 *   공고에 실려 오는 채권자·채무자·소유자 이름은 저장하지 않는다.
 * 사용: npm run collect:upcoming   (UPCOMING_REQUEST_LIMIT=0 이면 법원 호출을 하지 않는다)
 */
import 'dotenv/config';
import { query, pool } from '../shared/db.ts';
import {
  CourtAuctionBlockedError, collectUpcomingCases, courtCodeByName, queryableCourtNames, type UpcomingCourt,
} from '../crawler/adapters/courtauction.ts';
import { kakaoGeocode } from '../pipeline/location/index.ts';
import { geocodePending, type GeocodeTarget, type UpcomingCase } from '../shared/upcoming.ts';
import { UPCOMING_DEFAULT_COURT_REQUESTS, readUpcomingOptions } from './upcoming-budget.ts';

interface Counters { courts: number; failed: number; cases: number; newCases: number }

async function saveCourt(court: UpcomingCourt, deptCount: number, cases: UpcomingCase[], counters: Counters): Promise<void> {
  // 이 법원을 처음 훑는 것이면 이미 올라와 있던 사건은 알림 대상에서 뺀다(첫 수집에 알림이 쏟아지지 않게).
  const prior = await query<{ swept_at: string | null }>(`select swept_at::text from gm_upcoming_sweeps where court = $1`, [court.court]);
  const firstSweep = !prior[0]?.swept_at;
  if (cases.length) {
    const saved = await query<{ inserted: boolean }>(
      `insert into gm_upcoming_cases (court, case_no, dept, list_kind, object_count, sido, sigungu, dong, address,
                                      jibun_address, road_address, building_name, decided_on, announced_on, claim_deadline, notified)
       select $1, t.case_no, t.dept, t.list_kind, t.object_count, t.sido, t.sigungu, t.dong, t.address,
              t.jibun_address, t.road_address, t.building_name, t.decided_on::date, t.announced_on::date, t.claim_deadline::date, $16
         from unnest($2::text[], $3::text[], $4::text[], $5::int[], $6::text[], $7::text[], $8::text[], $9::text[],
                     $10::text[], $11::text[], $12::text[], $13::text[], $14::text[], $15::text[])
              as t(case_no, dept, list_kind, object_count, sido, sigungu, dong, address,
                   jibun_address, road_address, building_name, decided_on, announced_on, claim_deadline)
       on conflict (court, case_no) do update set
         dept = excluded.dept, list_kind = excluded.list_kind, object_count = excluded.object_count,
         sido = excluded.sido, sigungu = excluded.sigungu, dong = excluded.dong, address = excluded.address,
         building_name = excluded.building_name,
         decided_on = excluded.decided_on, announced_on = excluded.announced_on, claim_deadline = excluded.claim_deadline,
         last_seen_at = now(),
         lat = case when gm_upcoming_cases.jibun_address = excluded.jibun_address
                     and gm_upcoming_cases.road_address = excluded.road_address then gm_upcoming_cases.lat end,
         lng = case when gm_upcoming_cases.jibun_address = excluded.jibun_address
                     and gm_upcoming_cases.road_address = excluded.road_address then gm_upcoming_cases.lng end,
         geocode_tried_at = case when gm_upcoming_cases.jibun_address = excluded.jibun_address
                                  and gm_upcoming_cases.road_address = excluded.road_address then gm_upcoming_cases.geocode_tried_at end,
         jibun_address = excluded.jibun_address, road_address = excluded.road_address
       returning (xmax = 0) as inserted`,
      [
        court.court,
        cases.map((c) => c.caseNo), cases.map((c) => c.dept), cases.map((c) => c.listKind), cases.map((c) => c.objectCount),
        cases.map((c) => c.sido), cases.map((c) => c.sigungu), cases.map((c) => c.dong), cases.map((c) => c.address),
        cases.map((c) => c.jibunAddress), cases.map((c) => c.roadAddress), cases.map((c) => c.buildingName),
        cases.map((c) => c.decidedOn), cases.map((c) => c.announcedOn), cases.map((c) => c.claimDeadline),
        firstSweep,
      ],
    );
    counters.cases += saved.length;
    counters.newCases += saved.filter((s) => s.inserted).length;
  }
  await query(
    `insert into gm_upcoming_sweeps (court, swept_at, tried_at, n_depts, n_cases, error)
     values ($1, now(), now(), $2, $3, null)
     on conflict (court) do update set
       swept_at = excluded.swept_at, tried_at = excluded.tried_at, n_depts = excluded.n_depts, n_cases = excluded.n_cases, error = null`,
    [court.court, deptCount, cases.length],
  );
  counters.courts += 1;
}

async function saveFailure(court: UpcomingCourt, message: string, deptCount: number | null, counters: Counters): Promise<void> {
  await query(
    `insert into gm_upcoming_sweeps (court, swept_at, tried_at, n_depts, error)
     values ($1, null, now(), $2, $3)
     on conflict (court) do update set
       tried_at = excluded.tried_at, n_depts = coalesce(excluded.n_depts, gm_upcoming_sweeps.n_depts), error = excluded.error`,
    [court.court, deptCount, message.slice(0, 300)],
  );
  counters.failed += 1;
}

async function geocodeNew(limit: number): Promise<void> {
  if (limit === 0) return;
  if (!process.env.KAKAO_REST_KEY) { console.log('[collect-upcoming] KAKAO_REST_KEY 없음 — 좌표 찾기 건너뜀'); return; }
  // 못 찾은 주소는 30일 뒤에 한 번 더 본다(일시 장애로 놓친 것을 되살린다).
  const targets = await query<{ court: string; case_no: string; jibun_address: string; road_address: string }>(
    `select court, case_no, jibun_address, road_address
       from gm_upcoming_cases
      where lat is null and (geocode_tried_at is null or geocode_tried_at < now() - interval '30 days')
        and (jibun_address <> '' or road_address <> '')
      order by (geocode_tried_at is null) desc, first_seen_at desc, court, case_no
      limit $1`,
    [limit],
  );
  const result = await geocodePending(
    targets.map((t): GeocodeTarget => ({ court: t.court, caseNo: t.case_no, jibunAddress: t.jibun_address, roadAddress: t.road_address })),
    async (address) => {
      const g = await kakaoGeocode(address);
      return g && Number.isFinite(g.lat) && Number.isFinite(g.lng) ? { lat: g.lat, lng: g.lng } : null;
    },
    async (target, at) => {
      await query(
        `update gm_upcoming_cases set lat = $3, lng = $4, geocode_tried_at = now() where court = $1 and case_no = $2`,
        [target.court, target.caseNo, at?.lat ?? null, at?.lng ?? null],
      );
    },
  );
  console.log(`[collect-upcoming] 좌표 ${result.found}건 찾음 · ${result.missed}건 못 찾음${result.stopped ? ' · 연속 실패로 중단' : ''}`);
}

async function main(): Promise<void> {
  const options = readUpcomingOptions();
  const counters: Counters = { courts: 0, failed: 0, cases: 0, newCases: 0 };
  if (options.requestLimit === 0) {
    console.log('[collect-upcoming] UPCOMING_REQUEST_LIMIT=0 — 법원 호출 건너뜀');
  } else {
    // 훑을 때가 된 법원만, 오래 안 본 순으로. 오늘 이미 시도한 법원은 내일 다시 본다.
    const due = await query<{ court: string; n_depts: number | null }>(
      `select n.court, s.n_depts
         from unnest($1::text[]) as n(court)
         left join gm_upcoming_sweeps s on s.court = n.court
        where (s.swept_at is null or s.swept_at < now() - make_interval(days => $2))
          and (s.tried_at is null or s.tried_at < now() - interval '20 hours')
        order by s.swept_at asc nulls first, s.tried_at asc nulls first, n.court`,
      [queryableCourtNames(), options.sweepDays],
    );
    const courts: UpcomingCourt[] = [];
    for (const d of due) {
      const cortOfcCd = courtCodeByName(d.court);
      if (cortOfcCd) courts.push({ court: d.court, cortOfcCd, estimatedRequests: d.n_depts != null ? d.n_depts + 1 : UPCOMING_DEFAULT_COURT_REQUESTS });
    }
    console.log(`[collect-upcoming] 훑을 법원 ${courts.length}곳 / 요청 상한 ${options.requestLimit}`);
    let requests = 0;
    try {
      requests = await collectUpcomingCases(
        courts, options.requestLimit,
        (court, deptCount, cases) => saveCourt(court, deptCount, cases, counters),
        (court, message, deptCount) => saveFailure(court, message, deptCount, counters),
      );
    } catch (e) {
      process.exitCode = 1;
      console.error(e instanceof CourtAuctionBlockedError
        ? '[collect-upcoming] ✖ IP 차단(ipcheck=false) — 남은 법원을 포기하고 멈춤'
        : `[collect-upcoming] ✖ 중단: ${e instanceof Error ? e.message : String(e)}`);
    }
    console.log(`[collect-upcoming] 법원 ${counters.courts}곳 · 실패·미룸 ${counters.failed}곳 · 요청 ${requests}건 · 사건 ${counters.cases}건(새로 ${counters.newCases}건)`);
  }
  await geocodeNew(options.geocodeLimit);
}

main()
  .catch((e) => { console.error('collect-upcoming 실패:', e instanceof Error ? e.message : e); process.exitCode = 1; })
  .finally(() => pool().end());
