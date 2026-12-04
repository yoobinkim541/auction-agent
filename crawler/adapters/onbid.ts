/**
 * 온비드 공매 OpenAPI(data.go.kr, 한국자산관리공사 차세대 온비드) 어댑터 — 호출과 응답 정규화만 한다.
 *   물건목록   15157207  OnbidRlstListSrvc2/getRlstCltrList2      (입찰 중·예정 부동산)
 *   입찰결과   15157252  OnbidCltrBidRsltListSrvc2/getCltrBidRsltList2 (개찰된 공매조건)
 * 키는 data.go.kr 계정 단위라 국토부 실거래와 같은 MOLIT_SERVICE_KEY(디코딩 키)를 쓴다. 개발계정은 API별 하루 1,000회.
 * 적재는 scripts/crawl-onbid.ts.
 */
import type { PropertyType } from '../../shared/types.ts';

export const ONBID_ITEMS_URL = 'https://apis.data.go.kr/B010003/OnbidRlstListSrvc2/getRlstCltrList2';
export const ONBID_RESULTS_URL = 'https://apis.data.go.kr/B010003/OnbidCltrBidRsltListSrvc2/getCltrBidRsltList2';
/** 불용품(0004)을 뺀 재산유형 전부: 압류·국유·기타일반·공유·금융권담보·유입·수탁·공공개발. */
export const ONBID_PROPERTY_DIVISIONS = '0007,0010,0005,0002,0003,0006,0008,0011';
export const ONBID_PAGE_ROWS = 1000;
/** 크롤러 지역 키워드 → API 시도명(lctnSdnm). */
export const ONBID_SIDO: Readonly<Record<string, string>> = { 서울: '서울특별시', 경기: '경기도', 인천: '인천광역시' };

type Amount = number | string | null | undefined;

/** 물건목록 응답 item 중 쓰는 칸. */
export interface OnbidRawItem {
  onbidCltrno: number;
  cltrMngNo: string;
  pbctCdtnNo: number;
  onbidPbancNo: number;
  pbctNo: number;
  pbctNsq: string | null;
  prptDivCd: string;
  prptDivNm: string;
  cltrUsgMclsCtgrNm: string | null;
  cltrUsgSclsCtgrNm: string | null;
  onbidCltrNm: string;
  usbdNft: number | null;
  pvctTrgtYn: string | null;
  batcBidYn: string | null;
  cltrBidBgngDt: string | null;
  cltrBidEndDt: string | null;
  apslEvlAmt: Amount;
  lowstBidPrcIndctCont: Amount;
  lctnSdnm: string | null;
  lctnSggnm: string | null;
  lctnEmdNm: string | null;
  rqstOrgNm: string | null;
  orgNm: string | null;
  evcRsbyTrgtCont: string | null;
  landSqms: number | null;
  bldSqms: number | null;
  alcYn: string | null;
  pbctStatNm: string | null;
}

/** 입찰결과 응답 item 중 쓰는 칸. */
export interface OnbidRawResult {
  cltrMngNo: string;
  pbctCdtnNo: number;
  prptDivNm: string;
  cltrUsgMclsCtgrNm: string | null;
  cltrUsgSclsCtgrNm: string | null;
  onbidCltrNm: string;
  apslEvlAmt: Amount;
  lowstBidPrcIndctCont: Amount;
  cltrOpbdDt: string | null;
  pbctStatNm: string | null;
  scfbAmt: Amount;
  vldBddrNope: number | null;
}

export interface OnbidItem {
  cltrMngNo: string;
  pbctCdtnNo: number;
  onbidCltrNo: number;
  pbancNo: number;
  pbctNo: number;
  prptDivCd: string;
  prptDiv: string;
  name: string;
  sido: string;
  sgg: string | null;
  emd: string | null;
  usageMid: string | null;
  usageSmall: string | null;
  propertyType: PropertyType;
  appraisalValue: number | null;
  minBidPrice: number | null;
  failCount: number;
  bidRound: string | null;
  bidBeginAt: string | null;
  bidEndAt: string | null;
  status: string | null;
  privateContract: boolean;
  shareSale: boolean;
  bundleSale: boolean;
  evictionBy: string | null;
  landM2: number | null;
  buildingM2: number | null;
  orgName: string | null;
  raw: OnbidRawItem;
}

export interface OnbidResult {
  cltrMngNo: string;
  pbctCdtnNo: number;
  name: string;
  sido: string;
  usageMid: string | null;
  usageSmall: string | null;
  propertyType: PropertyType;
  prptDiv: string;
  appraisalValue: number | null;
  minBidPrice: number | null;
  openedAt: string;
  status: string;
  winningBid: number | null;
  validBidders: number | null;
  raw: OnbidRawResult;
}

/** [from, to] (yyyyMMdd) 를 달력 월 단위 구간으로 자른다 — 구간마다 totalCount 가 작아 페이지가 짧다. */
export function monthWindows(from: string, to: string): [string, string][] {
  const out: [string, string][] = [];
  let y = Number(from.slice(0, 4)), m = Number(from.slice(4, 6));
  let start = from;
  while (start <= to) {
    const last = new Date(Date.UTC(y, m, 0)).getUTCDate();
    const monthEnd = `${y}${String(m).padStart(2, '0')}${String(last).padStart(2, '0')}`;
    out.push([start, monthEnd < to ? monthEnd : to]);
    m += 1;
    if (m > 12) { m = 1; y += 1; }
    start = `${y}${String(m).padStart(2, '0')}01`;
  }
  return out;
}

export class OnbidApiError extends Error {
  constructor(readonly code: string, message: string) {
    super(`온비드 API ${code}: ${message}`);
    this.name = 'OnbidApiError';
  }
}

const TYPE_BY_USAGE_SMALL: Readonly<Record<string, PropertyType>> = {
  아파트: 'apartment', 다세대주택: 'villa', 연립주택: 'villa', 도시형생활주택: 'villa',
  오피스텔: 'officetel', 단독주택: 'house', 다가구주택: 'house',
};
const TYPE_BY_USAGE_MID: Readonly<Record<string, PropertyType>> = { 토지: 'land', 상가용및업무용건물: 'commercial' };

/** 온비드 용도 중·소분류 → 앱 물건종류. 기타주거용건물·공장 등 모호한 것은 other. */
export function onbidPropertyType(usageMid: string | null, usageSmall: string | null): PropertyType {
  return TYPE_BY_USAGE_SMALL[usageSmall?.trim() ?? ''] ?? TYPE_BY_USAGE_MID[usageMid?.trim() ?? ''] ?? 'other';
}

/** 'yyyyMMddHHmm' (KST) → ISO. 비었거나 형식이 틀리거나 2999년 같은 자리표시 날짜면 null. */
export function parseOnbidDateTime(v: string | null | undefined): string | null {
  const m = /^(\d{4})(\d{2})(\d{2})(\d{2})(\d{2})$/.exec(v?.trim() ?? '');
  if (!m) return null;
  const [, y, mo, d, h, mi] = m;
  if (Number(y) >= 2900) return null;
  const iso = `${y}-${mo}-${d}T${h}:${mi}:00+09:00`;
  return Number.isNaN(Date.parse(iso)) ? null : iso;
}

/** 금액 칸(숫자 또는 '49585000' 같은 문자열). '비공개' 등 숫자가 아니거나 0 이하면 null. */
export function parseOnbidAmount(v: Amount): number | null {
  if (typeof v === 'number') return Number.isFinite(v) && v > 0 ? v : null;
  const s = v?.trim() ?? '';
  if (!/^\d+$/.test(s)) return null;
  const n = Number(s);
  return n > 0 ? n : null;
}

const positiveOrNull = (v: number | null | undefined): number | null => (typeof v === 'number' && v > 0 ? v : null);
const textOrNull = (v: string | null | undefined): string | null => {
  const s = v?.trim();
  return s ? s : null;
};

export function normalizeOnbidItem(raw: OnbidRawItem, sido: string): OnbidItem {
  return {
    cltrMngNo: raw.cltrMngNo,
    pbctCdtnNo: raw.pbctCdtnNo,
    onbidCltrNo: raw.onbidCltrno,
    pbancNo: raw.onbidPbancNo,
    pbctNo: raw.pbctNo,
    prptDivCd: raw.prptDivCd,
    prptDiv: raw.prptDivNm,
    name: raw.onbidCltrNm.replace(/\s+/g, ' ').trim(),
    sido: textOrNull(raw.lctnSdnm) ?? sido,
    sgg: textOrNull(raw.lctnSggnm),
    emd: textOrNull(raw.lctnEmdNm),
    usageMid: textOrNull(raw.cltrUsgMclsCtgrNm),
    usageSmall: textOrNull(raw.cltrUsgSclsCtgrNm),
    propertyType: onbidPropertyType(raw.cltrUsgMclsCtgrNm, raw.cltrUsgSclsCtgrNm),
    appraisalValue: parseOnbidAmount(raw.apslEvlAmt),
    minBidPrice: parseOnbidAmount(raw.lowstBidPrcIndctCont),
    failCount: raw.usbdNft ?? 0,
    bidRound: textOrNull(raw.pbctNsq),
    bidBeginAt: parseOnbidDateTime(raw.cltrBidBgngDt),
    bidEndAt: parseOnbidDateTime(raw.cltrBidEndDt),
    status: textOrNull(raw.pbctStatNm),
    privateContract: raw.pvctTrgtYn === 'Y',
    shareSale: raw.alcYn === 'Y',
    bundleSale: raw.batcBidYn === 'Y',
    evictionBy: textOrNull(raw.evcRsbyTrgtCont),
    landM2: positiveOrNull(raw.landSqms),
    buildingM2: positiveOrNull(raw.bldSqms),
    orgName: textOrNull(raw.rqstOrgNm) ?? textOrNull(raw.orgNm),
    raw,
  };
}

/** 개찰일시가 없는 결과는 통계에 쓸 수 없어 null. */
export function normalizeOnbidResult(raw: OnbidRawResult, sido: string): OnbidResult | null {
  const openedAt = parseOnbidDateTime(raw.cltrOpbdDt);
  const status = textOrNull(raw.pbctStatNm);
  if (!openedAt || !status) return null;
  return {
    cltrMngNo: raw.cltrMngNo,
    pbctCdtnNo: raw.pbctCdtnNo,
    name: raw.onbidCltrNm.replace(/\s+/g, ' ').trim(),
    sido,
    usageMid: textOrNull(raw.cltrUsgMclsCtgrNm),
    usageSmall: textOrNull(raw.cltrUsgSclsCtgrNm),
    propertyType: onbidPropertyType(raw.cltrUsgMclsCtgrNm, raw.cltrUsgSclsCtgrNm),
    prptDiv: raw.prptDivNm,
    appraisalValue: parseOnbidAmount(raw.apslEvlAmt),
    minBidPrice: parseOnbidAmount(raw.lowstBidPrcIndctCont),
    openedAt,
    status,
    winningBid: parseOnbidAmount(raw.scfbAmt),
    validBidders: typeof raw.vldBddrNope === 'number' ? raw.vldBddrNope : null,
    raw,
  };
}

interface Envelope<T> {
  header?: { resultCode: string; resultMsg: string };
  result?: { resultCode: string; resultMsg: string };
  body?: { totalCount?: number; items?: { item?: T[] | T } | '' };
}

export interface OnbidPage<T> { items: T[]; totalCount: number }

const gatewayField = (body: string, name: string): string | null =>
  (new RegExp(`"${name}"\\s*:\\s*"([^"]*)"`).exec(body)?.[1] ?? new RegExp(`<${name}>([^<]*)</${name}>`).exec(body)?.[1] ?? '').trim() || null;

/**
 * data.go.kr 게이트웨이 오류(활용신청 안 됨·한도 초과 등) 본문 → OnbidApiError. 게이트웨이 오류가 아니면 null.
 * JSON(`{"OpenAPI_ServiceResponse":{"cmmMsgHeader":{…}}}`)과 XML(`<cmmMsgHeader>…`) 둘 다 오고, HTTP 200 으로 오기도 한다.
 * code 는 사유코드(returnReasonCode: 22·30 …)를 먼저 쓴다 — errMsg 는 'SERVICE ERROR' 같은 일반 문구일 때가 있다.
 */
export function parseOnbidGatewayError(body: string, fallbackCode: string): OnbidApiError | null {
  const errMsg = gatewayField(body, 'errMsg');
  const auth = gatewayField(body, 'returnAuthMsg');
  const reason = gatewayField(body, 'returnReasonCode');
  if (!errMsg && !auth && !reason) return null;
  const named = [auth, errMsg].find((v) => v != null && /^[A-Z][A-Z_]+_ERROR$/.test(v));
  return new OnbidApiError(reason ?? named ?? fallbackCode, [errMsg, auth].filter(Boolean).join(' · '));
}

/** 한 페이지 호출. 정상(00)이 아니면 OnbidApiError. 결과가 0건이면 items 가 빈 문자열로 오기도 한다. */
export async function fetchOnbidPage<T>(
  url: string, key: string, params: Record<string, string>, fetchImpl: typeof fetch = fetch,
): Promise<OnbidPage<T>> {
  const qs = new URLSearchParams({ resultType: 'json', ...params }).toString();
  const res = await fetchImpl(`${url}?serviceKey=${encodeURIComponent(key)}&${qs}`, { signal: AbortSignal.timeout(60_000) });
  const text = await res.text().catch(() => '');
  if (!res.ok) throw parseOnbidGatewayError(text, `HTTP ${res.status}`) ?? new OnbidApiError(`HTTP ${res.status}`, res.statusText);
  let json: Envelope<T>;
  try {
    json = JSON.parse(text) as Envelope<T>;
  } catch {
    // resultType=json 을 줘도 게이트웨이 오류는 XML 로 온다.
    throw parseOnbidGatewayError(text, 'GATEWAY') ?? new OnbidApiError('FORMAT', 'JSON 이 아닌 응답');
  }
  const head = json?.header ?? json?.result;
  if (!head) throw parseOnbidGatewayError(text, 'GATEWAY') ?? new OnbidApiError('?', '응답 형식 오류');
  if (head.resultCode !== '00') throw new OnbidApiError(head.resultCode, head.resultMsg);
  const box = json.body?.items;
  const raw = box && typeof box === 'object' ? box.item : undefined;
  const items = raw === undefined ? [] : Array.isArray(raw) ? raw : [raw];
  return { items, totalCount: json.body?.totalCount ?? items.length };
}
