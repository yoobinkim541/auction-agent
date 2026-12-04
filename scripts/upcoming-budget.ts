/** 경매 예정 사건(배당요구종기 공고) 수집의 하루 호출량과 재수집 주기. 법원 1곳 = 담당계 목록 1건 + 담당계마다 1건. */
export interface UpcomingOptions {
  /** 한 번 실행에 법원경매정보로 보내는 요청 수 상한(0 이면 수집 안 함). */
  requestLimit: number;
  /** 같은 법원은 이 일수가 지나야 다시 훑는다. */
  sweepDays: number;
  /** 한 번 실행에 좌표를 찾는 사건 수(카카오 주소 검색). */
  geocodeLimit: number;
  /** 관심물건에서 이 거리 안에 새로 접수된 사건을 알린다(m). */
  watchRadiusM: number;
}

type EnvLike = Partial<Record<string, string | undefined>>;

function readInt(env: EnvLike, name: string, fallback: number, min: number, max: number): number {
  const raw = env[name];
  if (raw == null || raw.trim() === '') return fallback;
  const n = Number(raw);
  if (!Number.isFinite(n)) return fallback;
  return Math.min(max, Math.max(min, Math.floor(n)));
}

/** 요청 상한은 환경변수로 올려도 200건을 넘지 않는다 — 넘겨야 하면 docs/crawl-proxy.md §7 의 호출량 설계를 먼저 고친다. */
export const UPCOMING_HARD_REQUEST_LIMIT = 200;
/** 담당계 수를 아직 모르는 법원의 요청 수 어림(담당계 목록 1 + 담당계 12). 서울서부가 9계다. */
export const UPCOMING_DEFAULT_COURT_REQUESTS = 13;

export function readUpcomingOptions(env: EnvLike = process.env): UpcomingOptions {
  return {
    requestLimit: readInt(env, 'UPCOMING_REQUEST_LIMIT', 60, 0, UPCOMING_HARD_REQUEST_LIMIT),
    sweepDays: readInt(env, 'UPCOMING_SWEEP_DAYS', 7, 3, 60),
    geocodeLimit: readInt(env, 'UPCOMING_GEOCODE_LIMIT', 1500, 0, 5000),
    watchRadiusM: readInt(env, 'UPCOMING_WATCH_RADIUS_M', 1000, 100, 5000),
  };
}
