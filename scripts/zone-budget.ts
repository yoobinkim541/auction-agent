/** 정비구역 조회(VWorld)의 하루 양과 다시 보는 주기. VWorld 무료 한도는 하루 40,000건이고 좌표 찾기와 같이 쓴다. */
export interface ZoneOptions {
  /** 한 번 실행에 조회할 매물 수(0 이면 조회 안 함). 매물 1건 = VWorld 호출 최대 2건(주소 검색 + 토지이용계획). */
  lookupLimit: number;
  /** 같은 매물은 이 일수가 지나야 다시 조회한다(구역 지정·해제는 드물다). */
  recheckDays: number;
  /** 서울 정비사업장 목록은 이 일수마다 다시 받는다(요청 1건). 0 이면 받지 않는다. */
  projectRefreshDays: number;
}

type EnvLike = Partial<Record<string, string | undefined>>;

function readInt(env: EnvLike, name: string, fallback: number, min: number, max: number): number {
  const raw = env[name];
  if (raw == null || raw.trim() === '') return fallback;
  const n = Number(raw);
  if (!Number.isFinite(n)) return fallback;
  return Math.min(max, Math.max(min, Math.floor(n)));
}

/** 환경변수로 올려도 하루 8,000건(호출 16,000건)을 넘지 않는다 — 좌표 찾기 몫을 남긴다. */
export const ZONE_HARD_LOOKUP_LIMIT = 8000;
/** 서울 정비사업장 대표지번의 좌표를 한 번 실행에 찾는 수(주소 검색 1건씩). 첫 실행에 전부(약 1,200곳) 끝난다. */
export const PROJECT_GEOCODE_LIMIT = 1500;

export function readZoneOptions(env: EnvLike = process.env): ZoneOptions {
  return {
    lookupLimit: readInt(env, 'ZONE_LOOKUP_LIMIT', 1500, 0, ZONE_HARD_LOOKUP_LIMIT),
    recheckDays: readInt(env, 'ZONE_RECHECK_DAYS', 90, 30, 365),
    projectRefreshDays: readInt(env, 'ZONE_PROJECT_REFRESH_DAYS', 7, 0, 90),
  };
}
