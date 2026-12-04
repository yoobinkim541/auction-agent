/**
 * 정비구역 조회 — VWorld 주소 검색으로 필지(PNU)를 찾고, 토지이용계획 속성에서 정비사업 관련 지정을 고른다.
 *   주소 검색: GET https://api.vworld.kr/req/address (type=parcel)
 *   토지이용계획: GET https://api.vworld.kr/ned/data/getLandUseAttr (pnu)
 * 둘 다 기존 VWORLD_KEY(무료, 하루 40,000건)를 쓴다. 표시 전용이며 추천 판정에 쓰지 않는다.
 */
import { z } from 'zod';
import { jibunQuery, pickZones, pnuMatchesLot, renamedQuery, type ParcelZone } from '../../shared/zones.ts';

/** 인증키·한도 문제 — 더 불러 봐야 같은 답이라 실행을 멈춘다. */
export class VworldStopError extends Error {
  constructor(code: string, text: string) {
    super(`VWorld ${code}${text ? `: ${text}` : ''}`);
    this.name = 'VworldStopError';
  }
}

const FATAL_CODE = /KEY|AUTH|LIMIT|QUOTA|EXCEED/i;

/** 숫자나 숫자 문자열만 받는다. z.coerce.number() 는 빈 문자열·null 을 0 으로 바꿔 없는 값을 0 으로 읽는다. */
const NumberLike = z.union([z.number(), z.string().regex(/^\s*-?\d+(\.\d+)?\s*$/)]).transform(Number);

/** 우리나라 범위 밖 좌표(0,0 포함)는 응답 오류로 본다. */
const inKorea = (lat: number, lng: number): boolean => lat > 32 && lat < 39.5 && lng > 124 && lng < 132;

const ParcelResponse = z.object({
  response: z.object({
    status: z.string(),
    refined: z.object({ structure: z.object({ level2: z.string().optional(), level4LC: z.string() }) }).optional(),
    result: z.object({ point: z.object({ x: NumberLike, y: NumberLike }) }).optional(),
    error: z.object({ code: z.string().optional(), text: z.string().optional() }).optional(),
  }),
});

export type ParcelLookup =
  | { status: 'ok'; pnu: string; lat: number; lng: number; district: string }
  /** 검색은 됐지만 물어본 지번이 아닌 가까운 필지로 보정됐다. 좌표는 근처라 위치 참고로만 쓴다. */
  | { status: 'mismatch'; pnu: string; lat: number; lng: number; district: string }
  | { status: 'not_found' };

/** 주소 검색 응답 → 필지. 형식이 다르면 null(일시 오류로 다룬다). 인증키·한도 오류는 VworldStopError. */
export function parseVworldParcel(json: unknown, lotCode: string): ParcelLookup | null {
  const parsed = ParcelResponse.safeParse(json);
  if (!parsed.success) return null;
  const r = parsed.data.response;
  if (r.status === 'NOT_FOUND') return { status: 'not_found' };
  if (r.status === 'ERROR') {
    const code = r.error?.code ?? '';
    if (FATAL_CODE.test(code)) throw new VworldStopError(code, r.error?.text ?? '');
    return null;
  }
  if (r.status !== 'OK' || !r.refined || !r.result) return null;
  const pnu = r.refined.structure.level4LC;
  const { x: lng, y: lat } = r.result.point;
  if (!/^\d{19}$/.test(pnu) || !inKorea(lat, lng)) return null;
  return { status: pnuMatchesLot(pnu, lotCode) ? 'ok' : 'mismatch', pnu, lat, lng, district: r.refined.structure.level2 ?? '' };
}

const LandUseRow = z.object({ prposAreaDstrcCode: z.string(), prposAreaDstrcCodeNm: z.string(), cnflcAt: z.coerce.string() });
const LandUseResponse = z.union([
  z.object({ landUses: z.object({
    field: z.array(LandUseRow).optional(),
    totalCount: NumberLike.optional(),
    resultCode: z.string().optional(),
    resultMsg: z.string().optional(),
  }) }),
  // 대장에 없는 필지는 landUses 없이 totalCount 0 만 온다.
  z.object({ response: z.object({ totalCount: NumberLike.optional(), resultCode: z.string().optional(), resultMsg: z.string().optional() }) }),
]);

export type LandUseLookup = { status: 'ok'; zones: ParcelZone[] } | { status: 'no_data' };

/**
 * 토지이용계획 응답 → 정비사업 관련 지정. 대장에 없는 필지는 no_data("해당 없음"과 다르다).
 * 형식이 다르거나 한 번에 다 오지 않았으면 null(일시 오류). 인증키·한도 오류는 VworldStopError.
 */
export function parseVworldLandUse(json: unknown): LandUseLookup | null {
  const parsed = LandUseResponse.safeParse(json);
  if (!parsed.success) return null;
  const head = 'response' in parsed.data ? parsed.data.response : parsed.data.landUses;
  // 정상 응답의 resultCode 는 없거나 빈 문자열이다. 값이 있으면 오류다(봉투가 어느 쪽이든).
  if (head.resultCode) {
    if (FATAL_CODE.test(head.resultCode)) throw new VworldStopError(head.resultCode, head.resultMsg ?? '');
    return null;
  }
  if ('response' in parsed.data) return parsed.data.response.totalCount === 0 ? { status: 'no_data' } : null;
  const u = parsed.data.landUses;
  if (!u.field) return null;
  if (u.field.length === 0) return { status: 'no_data' };
  if (u.totalCount != null && u.totalCount > u.field.length) return null;
  return {
    status: 'ok',
    zones: pickZones(u.field.map((f) => ({ code: f.prposAreaDstrcCode, name: f.prposAreaDstrcCodeNm, conflictCode: f.cnflcAt }))),
  };
}

export interface ZoneTarget { listingId: number; address: string }

/** ok = 토지이용계획을 읽었다(zones 가 비면 해당 없음). 나머지는 확인하지 못한 까닭. */
export type ZoneStatus = 'ok' | 'no_jibun' | 'not_found' | 'mismatch' | 'no_data';

export interface ZoneResult { status: ZoneStatus; jibun: string | null; pnu: string | null; zones: ParcelZone[] }

export interface ZoneIo {
  parcel(query: string): Promise<unknown>;
  landUse(pnu: string): Promise<unknown>;
  pause(): Promise<void>;
}

/** 형식 오류·네트워크 오류가 이만큼 이어지면 멈춘다(장애 중에 한도를 태우지 않는다). */
export const ZONE_MAX_CONSECUTIVE_ERRORS = 10;

export interface ZoneRunSummary { saved: number; calls: number; errors: number; stopped: string | null }

/**
 * 매물마다 지번 → 필지 → 토지이용계획을 조회해 save 로 넘긴다. 같은 지번은 한 번만 조회한다(같은 건물의 여러 호).
 * 일시 오류가 난 매물은 저장하지 않아 다음 실행에서 다시 본다. callLimit 은 VWorld 호출 수 상한이다.
 * 이름이 바뀐 자치구(renamedQuery)는 찾지 못했을 때 자치구를 빼고 한 번 더 찾는다.
 */
export async function runZoneLookup(
  targets: ZoneTarget[],
  callLimit: number,
  io: ZoneIo,
  save: (target: ZoneTarget, result: ZoneResult) => Promise<void>,
): Promise<ZoneRunSummary> {
  const cache: Record<string, ZoneResult> = {};
  const summary: ZoneRunSummary = { saved: 0, calls: 0, errors: 0, stopped: null };
  let streak = 0;
  for (const target of targets) {
    const q = jibunQuery(target.address);
    if (!q) {
      await save(target, { status: 'no_jibun', jibun: null, pnu: null, zones: [] });
      summary.saved += 1;
      continue;
    }
    let result = cache[q.query] ?? null;
    if (!result) {
      if (summary.calls + 2 > callLimit) { summary.stopped = '호출 상한'; break; }
      try {
        summary.calls += 1;
        let parcel = parseVworldParcel(await io.parcel(q.query), q.lotCode);
        await io.pause();
        if (!parcel) throw new Error('주소 검색 응답 형식이 다름');
        const renamed = parcel.status === 'not_found' ? renamedQuery(q.query) : null;
        if (renamed) {
          if (summary.calls + 2 > callLimit) { summary.stopped = '호출 상한'; break; }
          summary.calls += 1;
          const again = parseVworldParcel(await io.parcel(renamed.query), q.lotCode);
          await io.pause();
          if (!again) throw new Error('주소 검색 응답 형식이 다름');
          // 자치구를 빼고 찾았으므로 다른 구의 같은 이름 동이면 받지 않는다.
          if (again.status !== 'not_found' && renamed.districts.includes(again.district)) parcel = again;
        }
        if (parcel.status === 'not_found') result = { status: 'not_found', jibun: q.query, pnu: null, zones: [] };
        else if (parcel.status === 'mismatch') result = { status: 'mismatch', jibun: q.query, pnu: null, zones: [] };
        else {
          summary.calls += 1;
          const use = parseVworldLandUse(await io.landUse(parcel.pnu));
          await io.pause();
          if (!use) throw new Error('토지이용계획 응답 형식이 다름');
          result = use.status === 'ok'
            ? { status: 'ok', jibun: q.query, pnu: parcel.pnu, zones: use.zones }
            : { status: 'no_data', jibun: q.query, pnu: parcel.pnu, zones: [] };
        }
      } catch (e) {
        if (e instanceof VworldStopError) { summary.stopped = e.message; break; }
        summary.errors += 1;
        streak += 1;
        if (streak >= ZONE_MAX_CONSECUTIVE_ERRORS) {
          summary.stopped = `연속 ${streak}건 오류: ${e instanceof Error ? e.message : String(e)}`;
          break;
        }
        continue;
      }
      streak = 0;
      cache[q.query] = result;
    }
    await save(target, result);
    summary.saved += 1;
  }
  return summary;
}

const VWORLD_TIMEOUT_MS = 10_000;

async function vworldJson(url: URL): Promise<unknown> {
  const res = await fetch(url, { signal: AbortSignal.timeout(VWORLD_TIMEOUT_MS) });
  if (!res.ok) throw new Error(`VWorld HTTP ${res.status}`);
  return res.json();
}

export function vworldParcelRequest(key: string, query: string): Promise<unknown> {
  const url = new URL('https://api.vworld.kr/req/address');
  for (const [k, v] of Object.entries({
    service: 'address', request: 'getcoord', version: '2.0', crs: 'epsg:4326', format: 'json', type: 'parcel', key, address: query,
  })) url.searchParams.set(k, v);
  return vworldJson(url);
}

export function vworldLandUseRequest(key: string, pnu: string): Promise<unknown> {
  const url = new URL('https://api.vworld.kr/ned/data/getLandUseAttr');
  for (const [k, v] of Object.entries({ key, pnu, format: 'json', numOfRows: '100', pageNo: '1' })) url.searchParams.set(k, v);
  return vworldJson(url);
}
