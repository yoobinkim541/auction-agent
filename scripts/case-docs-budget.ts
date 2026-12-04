/** 문건·송달 수집의 하루 호출량과 재수집 주기. 사건당 법원경매정보 요청 1건이라 limit 이 곧 하루 요청 수다. */
export interface CaseDocsOptions {
  /** 한 번 실행에 조회할 사건 수(0 이면 수집 안 함). */
  limit: number;
  /** 관심 표시·검토 중인 물건의 사건: 이 시간이 지나면 다시 본다. */
  trackedRefreshHours: number;
  /** 정밀 평가 추천·조건부 후보의 사건: 이 일수가 지나면 다시 본다(기일 3일 전부터는 trackedRefreshHours). */
  candidateRefreshDays: number;
  /** 그 밖의 사건: 이 일수가 지나면 다시 본다. */
  generalRefreshDays: number;
  /** 그 밖의 사건은 매각기일이 이 일수 안인 것만 본다. */
  generalHorizonDays: number;
}

type EnvLike = Partial<Record<string, string | undefined>>;

function readInt(env: EnvLike, name: string, fallback: number, min: number, max: number): number {
  const raw = env[name];
  if (raw == null || raw.trim() === '') return fallback;
  const n = Number(raw);
  if (!Number.isFinite(n)) return fallback;
  return Math.min(max, Math.max(min, Math.floor(n)));
}

/** 하루 상한은 환경변수로 올려도 400건을 넘지 않는다 — 넘겨야 하면 docs/crawl-proxy.md 의 호출량 설계를 먼저 고친다. */
export const CASE_DOCS_HARD_LIMIT = 400;

export function readCaseDocsOptions(env: EnvLike = process.env): CaseDocsOptions {
  return {
    limit: readInt(env, 'CASE_DOCS_LIMIT', 120, 0, CASE_DOCS_HARD_LIMIT),
    trackedRefreshHours: readInt(env, 'CASE_DOCS_TRACKED_REFRESH_HOURS', 20, 12, 24 * 30),
    candidateRefreshDays: readInt(env, 'CASE_DOCS_CANDIDATE_REFRESH_DAYS', 3, 1, 30),
    generalRefreshDays: readInt(env, 'CASE_DOCS_GENERAL_REFRESH_DAYS', 7, 3, 60),
    generalHorizonDays: readInt(env, 'CASE_DOCS_GENERAL_HORIZON_DAYS', 14, 1, 60),
  };
}
