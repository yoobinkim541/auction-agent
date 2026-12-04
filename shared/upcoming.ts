/**
 * 경매 예정 사건 — 법원경매정보 배당요구종기 공고에 올라온 사건(경매개시결정은 났고 매각기일은 아직 없는 단계).
 * 공고에는 채권자·채무자·소유자 이름이 그대로 실려 오지만 저장하지도, 화면에 쓰지도 않는다.
 */

export interface UpcomingCase {
  caseNo: string;
  /** 담당계 이름(경매1계). */
  dept: string;
  /** 법원의 목록 구분 코드. LIST_KIND_LABEL 에 있는 것(부동산)만 수집한다. */
  listKind: string;
  /** 이 사건의 매각 목적물 수. address 는 그 가운데 대표 1건이다. */
  objectCount: number;
  sido: string;
  sigungu: string;
  dong: string;
  /** 법원이 적은 소재지 그대로(건물명·동·호, "외 2건" 포함). */
  address: string;
  /** 좌표를 찾을 때 쓰는 지번 주소(시도 시군구 읍면동 리 번지). */
  jibunAddress: string;
  roadAddress: string;
  buildingName: string;
  /** 경매개시결정일 · 배당요구종기 공고일 · 배당요구종기. */
  decidedOn: string | null;
  announcedOn: string | null;
  claimDeadline: string | null;
}

/**
 * 목록 구분 코드의 뜻. 법원 문서가 아니라 2026-12-04 고양지원 응답 770건에서 읽은 것:
 * 01 은 건물명·호가 없는 번지(194건), 02 는 번지만 있는 건물(10건), 03 은 모두 호가 붙은 집합건물(547건),
 * 04 는 소재지가 "사용본거지 : …"인 자동차(19건)였다. 여기 있는 코드(부동산)만 수집한다.
 */
export const LIST_KIND_LABEL: Record<string, string> = { '01': '토지', '02': '건물', '03': '집합건물' };

/** UPCOMING_WATCH_AREAS="서울특별시 은평구, 경기도 고양시 덕양구 화정동" → 앞머리 일치용 문자열 목록. */
export function parseWatchAreas(raw: string | undefined): string[] {
  if (!raw) return [];
  const out: string[] = [];
  for (const part of raw.split(',')) {
    const area = part.replace(/\s+/g, ' ').trim();
    // 시도만 적으면 수백 건이 쏟아진다 — 시군구까지 적은 것만 받는다.
    if (area.split(' ').length >= 2 && !out.includes(area)) out.push(area);
  }
  return out;
}

/** 사건의 "시도 시군구 읍면동"이 관심 지역 가운데 하나로 시작하면 그 지역을 돌려준다(낱말 경계에서만 끊는다). */
export function matchWatchArea(areas: string[], c: { sido: string; sigungu: string; dong: string }): string | null {
  const region = `${c.sido} ${c.sigungu} ${c.dong}`.replace(/\s+/g, ' ').trim();
  for (const area of areas) {
    if (region === area || region.startsWith(`${area} `)) return area;
  }
  return null;
}

export interface LatLng { lat: number; lng: number }

/** 두 좌표 사이 거리(m). */
export function distanceMeters(a: LatLng, b: LatLng): number {
  const rad = Math.PI / 180;
  const h = Math.sin(((b.lat - a.lat) * rad) / 2) ** 2
    + Math.cos(a.lat * rad) * Math.cos(b.lat * rad) * Math.sin(((b.lng - a.lng) * rad) / 2) ** 2;
  return 6_371_000 * 2 * Math.asin(Math.sqrt(Math.min(1, h)));
}

export interface WatchedSpot extends LatLng { label: string }

/** 반경 안에서 가장 가까운 관심물건. 없으면 null. */
export function nearestSpot(spots: WatchedSpot[], at: LatLng, radiusM: number): { spot: WatchedSpot; distanceM: number } | null {
  let best: WatchedSpot | null = null;
  let bestDistance = Infinity;
  for (const spot of spots) {
    const d = distanceMeters(spot, at);
    if (d <= radiusM && d < bestDistance) { best = spot; bestDistance = d; }
  }
  return best ? { spot: best, distanceM: Math.round(bestDistance) } : null;
}

export interface UpcomingAlertRow {
  court: string;
  caseNo: string;
  address: string;
  listKind: string;
  objectCount: number;
  decidedOn: string | null;
  claimDeadline: string | null;
  /** 왜 알리는지 — "관심 지역 서울특별시 은평구" 또는 "관심물건 2026타경50708에서 320m". */
  reason: string;
}

/** 한 번에 싣는 줄 수. 넘는 것은 건수만 알린다. */
export const UPCOMING_ALERT_MAX_LINES = 15;

/** 텔레그램용 알림 본문. 줄이 없으면 빈 문자열(발송 생략). */
export function formatUpcomingAlert(rows: UpcomingAlertRow[]): string {
  if (rows.length === 0) return '';
  const lines = [`🆕 경매 예정 신규 접수 ${rows.length}건 (배당요구종기 공고 · 매각기일 미정)`];
  for (const r of rows.slice(0, UPCOMING_ALERT_MAX_LINES)) {
    const kind = LIST_KIND_LABEL[r.listKind] ?? '';
    const extra = [kind, r.objectCount > 1 ? `목적물 ${r.objectCount}건` : ''].filter(Boolean).join(' · ');
    lines.push('', `${r.court} ${r.caseNo}${extra ? ` (${extra})` : ''}`, r.address);
    lines.push(`개시결정 ${r.decidedOn ?? '-'} · 배당요구종기 ${r.claimDeadline ?? '-'}`, `↳ ${r.reason}`);
  }
  if (rows.length > UPCOMING_ALERT_MAX_LINES) lines.push('', `외 ${rows.length - UPCOMING_ALERT_MAX_LINES}건`);
  lines.push('', '취하·기각으로 매각까지 가지 않을 수 있고, 매각기일은 보통 종기 뒤 몇 달 지나 잡힙니다.');
  return lines.join('\n');
}

export interface GeocodeTarget { court: string; caseNo: string; jibunAddress: string; roadAddress: string }

/** 연속으로 이만큼 좌표를 못 찾으면 지오코딩을 멈춘다 — 키 만료·한도 초과 때 나머지를 "찾아 봤음"으로 만들지 않는다. */
export const GEOCODE_MAX_CONSECUTIVE_MISSES = 20;

/**
 * 좌표 없는 사건의 좌표를 찾는다(지번 주소 → 없으면 도로명 주소). 찾든 못 찾든 save 를 한 번 부른다.
 * 주소가 둘 다 빈 사건은 찾아볼 것이 없어 연속 실패로 세지 않는다.
 * 연속 GEOCODE_MAX_CONSECUTIVE_MISSES 건을 못 찾으면 멈추고 found·missed·stopped 를 돌려준다.
 */
export async function geocodePending(
  targets: GeocodeTarget[],
  geocode: (address: string) => Promise<LatLng | null>,
  save: (target: GeocodeTarget, at: LatLng | null) => Promise<void>,
): Promise<{ found: number; missed: number; stopped: boolean }> {
  let found = 0;
  let missed = 0;
  let streak = 0;
  for (const target of targets) {
    let at = target.jibunAddress ? await geocode(target.jibunAddress) : null;
    if (!at && target.roadAddress) at = await geocode(target.roadAddress);
    await save(target, at);
    if (at) { found += 1; streak = 0; } else { missed += 1; if (target.jibunAddress || target.roadAddress) streak += 1; }
    if (streak >= GEOCODE_MAX_CONSECUTIVE_MISSES) return { found, missed, stopped: true };
  }
  return { found, missed, stopped: false };
}
