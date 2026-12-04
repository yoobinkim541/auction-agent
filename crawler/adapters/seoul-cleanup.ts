/**
 * 서울시 정비사업 정보몽땅(cleanup.seoul.go.kr) 사업장 목록 — 자치구·사업구분·사업장명·대표지번·진행단계.
 * 공개 목록 화면 한 장을 받아 읽는다(pageSize 를 크게 주면 전체가 한 번에 온다. 2026-12-04 기준 1,197곳, 약 1MB).
 * 서울만 있다. 경기·인천은 같은 형태의 공개 목록이 없어 수집하지 않는다.
 */
export interface SeoulProject {
  /** 사업장 고유값: 사업장 누리집 ID 가 있으면 그것, 없으면 자치구|사업장명|대표지번. */
  key: string;
  gu: string;
  kind: string;
  name: string;
  /** 대표지번("개포동 138"). 구역 전체가 아니라 구역 안의 한 필지다. */
  lot: string;
  stage: string;
  /** 서울 도시계획포털 지도 ID(없는 사업장이 많다). */
  mapId: string | null;
}

export const SEOUL_PROJECTS_URL = 'https://cleanup.seoul.go.kr/cleanup/bsnssttus/lscrMainIndx.do';
/** 한 번에 받는 줄 수. 목록이 이보다 길어지면 잘린 것이므로 실패로 본다. */
export const SEOUL_PROJECTS_PAGE_SIZE = 3000;
/** 이보다 적게 읽히면 화면이 바뀌었거나 점검 중인 것으로 보고 기존 자료를 지우지 않는다. */
export const SEOUL_PROJECTS_MIN_ROWS = 500;

const ENTITIES: Record<string, string> = { amp: '&', lt: '<', gt: '>', quot: '"', apos: "'", nbsp: ' ' };

function cellText(html: string): string {
  return html
    .replace(/<[^>]*>/g, ' ')
    .replace(/&#(\d+);/g, (_, n: string) => String.fromCodePoint(Number(n)))
    .replace(/&([a-z]+);/g, (whole, name: string) => ENTITIES[name] ?? whole)
    .replace(/\s+/g, ' ')
    .trim();
}

/**
 * 사업장 목록 HTML → 사업장. 칸 순서: 번호·자치구·사업구분·사업장명·대표지번·진행단계·…·이동(사업장/지도 버튼).
 * 표를 찾지 못하면 null(화면이 바뀜). 자치구·사업장명·대표지번이 빈 줄은 버린다.
 */
export function parseSeoulProjects(html: string): SeoulProject[] | null {
  return readSeoulProjects(html)?.projects ?? null;
}

/** 사업장과 함께 표의 줄 수를 돌려준다(합치거나 버린 줄 포함 — 목록이 잘렸는지 가릴 때 쓴다). */
function readSeoulProjects(html: string): { projects: SeoulProject[]; rows: number } | null {
  const table = html.match(/<table[^>]*>\s*<caption>사업장 목록[^<]*<\/caption>([\s\S]*?)<\/table>/)?.[1];
  const body = table?.match(/<tbody[^>]*>([\s\S]*?)<\/tbody>/)?.[1];
  if (body == null) return null;
  const byKey: Record<string, SeoulProject> = {};
  const rows = body.split(/<tr[^>]*>/).slice(1);
  for (const row of rows) {
    const cells = [...row.matchAll(/<td[^>]*>([\s\S]*?)<\/td>/g)].map((m) => m[1] ?? '');
    if (cells.length < 7) continue;
    const [, gu, kind, name, lot, stage] = cells.map(cellText);
    if (!gu || !name || !lot || !/구$/.test(gu)) continue;
    const siteId = row.match(/cafeOpenPopup\('([^']+)'\)/)?.[1] ?? null;
    const key = siteId ? `site:${siteId}` : `${gu}|${name}|${lot}`;
    byKey[key] = {
      key, gu, kind: kind ?? '', name, lot, stage: stage ?? '',
      mapId: row.match(/mapOpenPopup\('([^']+)'\)/)?.[1] ?? null,
    };
  }
  return { projects: Object.values(byKey), rows: rows.length };
}

/**
 * 받은 화면 → 사업장. 표가 없거나, 사업장이 너무 적거나(화면 변경·점검), 줄 수가 한 번에 받는 양에 닿았으면(잘림) 던진다 —
 * 호출하는 쪽이 기존 목록을 지우지 않게.
 */
export function seoulProjectsFromHtml(html: string): SeoulProject[] {
  const read = readSeoulProjects(html);
  if (!read) throw new Error('정보몽땅 사업장 목록 표를 찾지 못함');
  if (read.projects.length < SEOUL_PROJECTS_MIN_ROWS) throw new Error(`정보몽땅 사업장이 ${read.projects.length}곳뿐 — 화면 변경·점검 의심`);
  if (read.rows >= SEOUL_PROJECTS_PAGE_SIZE) throw new Error(`정보몽땅 사업장이 ${SEOUL_PROJECTS_PAGE_SIZE}줄 이상 — 목록이 잘렸을 수 있음`);
  return read.projects;
}

/** 목록 전체를 한 번의 요청으로 받는다. 줄 수가 모자라거나 잘렸으면 던진다. */
export async function fetchSeoulProjects(): Promise<SeoulProject[]> {
  const url = `${SEOUL_PROJECTS_URL}?cpage=1&pageSize=${SEOUL_PROJECTS_PAGE_SIZE}`;
  const res = await fetch(url, { headers: { 'user-agent': 'Mozilla/5.0 (compatible; gyeongmae-agent)' }, signal: AbortSignal.timeout(60_000) });
  if (!res.ok) throw new Error(`정보몽땅 HTTP ${res.status}`);
  return seoulProjectsFromHtml(await res.text());
}
