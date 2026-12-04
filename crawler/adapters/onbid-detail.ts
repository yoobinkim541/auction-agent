/**
 * 온비드 물건 상세(15157247 OnbidRlstDtlSrvc2/getRlstDtlInf2)·입찰정보(15157251 OnbidCltrBidDtlSrvc2/getCltrBidInf2) 어댑터.
 * 물건 1건 = API 별 1회. 응답을 shared/onbid-detail.ts 모양으로 줄이고 사람 이름을 가린다 — 원본은 저장하지 않는다.
 * 적재는 scripts/collect-onbid-details.ts.
 */
import { z } from 'zod';
import type { OnbidBidInfo, OnbidDetail } from '../../shared/onbid-detail.ts';
import { fetchOnbidPage, OnbidApiError, parseOnbidAmount } from './onbid.ts';

export const ONBID_DETAIL_URL = 'https://apis.data.go.kr/B010003/OnbidRlstDtlSrvc2/getRlstDtlInf2';
export const ONBID_BID_INFO_URL = 'https://apis.data.go.kr/B010003/OnbidCltrBidDtlSrvc2/getCltrBidInf2';

const TEXT_LIMIT = 4000;

/** 글 칸: 문자열·숫자·없음. 숫자로 오는 번호·금액 칸도 글로 읽을 수 있게 한다. */
const Raw = z.union([z.string(), z.number()]).nullish();
type RawValue = z.infer<typeof Raw>;

/**
 * 객체 하나를 읽는다. 칸이 모두 선택이라 이름이 통째로 다른 응답도 "빈 값"으로 통과할 수 있으므로,
 * 다른 칸은 있는데(ignore 제외) 아는 칸이 하나도 없으면 형식 오류로 본다.
 */
const shaped = <S extends z.ZodRawShape>(shape: S, ignore: readonly string[] = []) => {
  const known = Object.keys(shape).filter((k) => !ignore.includes(k));
  return z.record(z.string(), z.unknown())
    .refine((o) => {
      const others = Object.keys(o).filter((k) => !ignore.includes(k));
      return others.length === 0 || others.some((k) => known.includes(k));
    }, '아는 칸이 하나도 없음')
    .pipe(z.object(shape));
};

const isEmptyObject = (v: unknown): boolean => typeof v === 'object' && v !== null && !Array.isArray(v) && Object.keys(v).length === 0;

/**
 * data.go.kr 는 목록을 `{ item: … }` 로 싸거나, 한 건이면 객체 하나로, 0건이면 빈 문자열·null·빈 객체로 주기도 한다.
 * 칸이 하나도 없는 원소(`{}`)는 자료가 아니므로 뺀다 — 그대로 두면 모든 칸이 빈 "1건"으로 보인다.
 */
function toArray(v: unknown): unknown[] {
  if (v == null || v === '') return [];
  if (Array.isArray(v)) return v.filter((row) => !isEmptyObject(row));
  if (typeof v === 'object' && 'item' in v && Object.keys(v).length === 1) return toArray(v.item);
  return isEmptyObject(v) ? [] : [v];
}
const list = <S extends z.ZodRawShape>(shape: S) => z.preprocess(toArray, z.array(shaped(shape)));

/** 공백 정리(줄바꿈은 살림). 비었으면 null, 길면 자르고 … 을 붙인다. */
export function cleanText(v: RawValue): string | null {
  if (v == null) return null;
  const s = String(v).replace(/\r\n?/g, '\n').replace(/[ \t\u00a0]+/g, ' ').replace(/ ?\n ?/g, '\n').replace(/\n{3,}/g, '\n\n').trim();
  if (!s) return null;
  return s.length > TEXT_LIMIT ? `${s.slice(0, TEXT_LIMIT)}…` : s;
}

/** 'yyyyMMdd' → 'YYYY-MM-DD'. 달력에 없는 날·다른 형식은 null. */
export function onbidDate(v: RawValue): string | null {
  const m = /^(\d{4})(\d{2})(\d{2})$/.exec(v == null ? '' : String(v).trim());
  if (!m) return null;
  const iso = `${m[1]}-${m[2]}-${m[3]}`;
  const d = new Date(`${iso}T00:00:00Z`);
  return Number.isNaN(d.getTime()) || d.toISOString().slice(0, 10) !== iso ? null : iso;
}

/** 'yyyyMMddHHmm'(또는 초까지 14자리) KST → 'YYYY-MM-DD HH:mm'. 달력·시계에 없는 값, 2900년 이후(기한 없음 표시)는 null. */
export function onbidMinute(v: RawValue): string | null {
  const m = /^(\d{8})(\d{2})(\d{2})(\d{2})?$/.exec(v == null ? '' : String(v).trim());
  if (!m) return null;
  const day = onbidDate(m[1]);
  if (!day || Number(day.slice(0, 4)) >= 2900 || Number(m[2]) > 23 || Number(m[3]) > 59 || Number(m[4] ?? 0) > 59) return null;
  return `${day} ${m[2]}:${m[3]}`;
}

const amount = (v: RawValue): number | null => parseOnbidAmount(typeof v === 'number' ? Math.round(v) : v);
const ratio = (v: RawValue): number | null => {
  const n = typeof v === 'number' ? v : /^\d+(\.\d+)?$/.test(v?.trim() ?? '') ? Number(v) : NaN;
  return Number.isFinite(n) && n > 0 ? n : null;
};
const yn = (v: RawValue): boolean | null => (v === 'Y' ? true : v === 'N' ? false : null);

/** 최저입찰가 표시 칸 — 숫자면 금액, '비공개' 같은 글이면 글로. */
function priceLabel(v: RawValue): { minPrice: number | null; minPriceText: string | null } {
  const minPrice = amount(v);
  return { minPrice, minPriceText: minPrice == null ? cleanText(v) : null };
}

/** 법인·기관으로 볼 낱말. 이 낱말이 없으면 사람 이름으로 보고 가린다. */
const ORGANIZATION = /은행|금고|조합|공사|공단|세무서|시청|군청|구청|특별시|광역시|[가-힣](?:시|군|구)$|주식회사|㈜|\(주\)|\(유\)|\(사\)|\(재\)|보험|캐피탈|저축|신탁|대부|유한|재단|법인|농협|수협|신협|새마을|증권|카드|공제|기금|국세|지방세|보증|자산관리|대한민국|국토|회사|센터|관리단|교회|학교/;

/** 사람 이름은 첫 글자만 남긴다("홍길동" → "홍○○"). 법인·기관 이름은 그대로. */
export function maskName(v: RawValue): string | null {
  const s = cleanText(v);
  if (!s) return null;
  if (ORGANIZATION.test(s)) return s;
  return `${[...s][0] ?? ''}○○`;
}

/** https 이고 온비드 호스트인 주소만 받는다. */
export function onbidUrl(v: RawValue): string | null {
  if (typeof v !== 'string') return null;
  try {
    const u = new URL(v.trim());
    return u.protocol === 'https:' && (u.hostname === 'onbid.co.kr' || u.hostname.endsWith('.onbid.co.kr')) ? u.toString() : null;
  } catch {
    return null;
  }
}

const IDENT = ['cltrMngNo', 'pbctCdtnNo'] as const;

const RawDetail = shaped({
  cltrMngNo: z.string().min(1),
  pbctCdtnNo: z.union([z.number(), z.string().regex(/^\d+$/)]),
  zadrNm: Raw, cltrRadr: Raw, ltnoPnu: Raw,
  sqmsList: list({ clandCont: Raw, sqmsCont: Raw, pursAlcCont: Raw, dtlCltrNm: Raw }),
  apslEvlClgList: list({ apslEvlOrgNm: Raw, apslApprNm: Raw, apslEvlYmd: Raw, apslEvlAmt: Raw, urlAdr: Raw }),
  leasInfList: list({
    irstDivNm: Raw, cltrInprNm: Raw, bidGrteeAmt: Raw, mthrAmt: Raw, convGrteeAmt: Raw, cfmtnYmd: Raw, mvinYmd: Raw,
  }),
  rgstPrmrInfList: list({ inprStngAmt: Raw, irstDivNm: Raw, cltrInprNm: Raw, rgstYmd: Raw }),
  dtbtRqrMtrsList: list({
    rgtRelCdNm: Raw, acpmPrptBondDclFlnm: Raw, stngYmd: Raw, bondDclrStngAmt: Raw, dtbtRqrYn: Raw, dtbtRqrYmd: Raw,
    dtbtRqrAmt: Raw, ersrPsblYn: Raw, etcCont: Raw,
  }),
  ocpyRelList: list({
    ocpyRelCdNm: Raw, acpmPrptOcpyIrpsFlnm: Raw, ctrtYmd: Raw, mvinYmd: Raw, cfmtnYmd: Raw, acpmGrteeAmt: Raw, rntAmt: Raw,
    lsdPartCont: Raw,
  }),
  papsInf: list({
    dlgtOrgNm: Raw, pbancYmd: Raw, dtbtRqrEdtmYmd: Raw, ersrExclRgtCont: Raw, sttyEbrVldCont: Raw, pytnMtrsCont: Raw,
    prcvYmd: Raw, etcSmryCont: Raw,
  }),
  locVntyPscdCont: Raw, utlzPscdCont: Raw, icdlCdtnCont: Raw, cltrEtcCont: Raw, dsplVldCont: Raw, purrQlfcCont: Raw,
  pytnMtrsCont: Raw, evcRsbyTrgtCont: Raw, dtbtRqrEdtmCont: Raw, cptnMthodNm: Raw, bidMthodNm: Raw, bidDivNm: Raw,
  crtnLstClgList: list({ crtnYmd: Raw, crtnItemCont: Raw, bfmdfLstCont: Raw, afmdfLstCont: Raw }),
  potoUrlList: list({ urlAdr: Raw }),
  mdfcnDt: Raw,
}, IDENT);

const PHOTO_LIMIT = 12;

/** 상세 응답 item → 정규화. 필수 칸이 없거나, 목록 칸의 모양이 다르거나, 아는 칸이 하나도 없으면 null. */
export function normalizeOnbidDetail(item: unknown): OnbidDetail | null {
  const parsed = RawDetail.safeParse(item);
  if (!parsed.success) return null;
  const r = parsed.data;
  return {
    jibunAddress: cleanText(r.zadrNm), roadAddress: cleanText(r.cltrRadr),
    pnu: /^\d{19}$/.test(String(r.ltnoPnu ?? '').trim()) ? String(r.ltnoPnu).trim() : null,
    areas: r.sqmsList.map((a) => ({
      category: cleanText(a.clandCont), area: cleanText(a.sqmsCont), share: cleanText(a.pursAlcCont), note: cleanText(a.dtlCltrNm),
    })),
    appraisals: r.apslEvlClgList.map((a) => ({
      org: cleanText(a.apslEvlOrgNm), appraiser: maskName(a.apslApprNm), date: onbidDate(a.apslEvlYmd),
      amount: amount(a.apslEvlAmt), url: onbidUrl(a.urlAdr),
    })),
    leases: r.leasInfList.map((l) => ({
      kind: cleanText(l.irstDivNm), name: maskName(l.cltrInprNm), deposit: amount(l.bidGrteeAmt), monthlyRent: amount(l.mthrAmt),
      convertedDeposit: amount(l.convGrteeAmt), fixedDate: onbidDate(l.cfmtnYmd), moveInDate: onbidDate(l.mvinYmd),
    })),
    registry: r.rgstPrmrInfList.map((g) => ({
      kind: cleanText(g.irstDivNm), holder: maskName(g.cltrInprNm), date: onbidDate(g.rgstYmd), amount: amount(g.inprStngAmt),
    })),
    claims: r.dtbtRqrMtrsList.map((c) => ({
      kind: cleanText(c.rgtRelCdNm), holder: maskName(c.acpmPrptBondDclFlnm), setDate: onbidDate(c.stngYmd),
      setAmount: amount(c.bondDclrStngAmt), requested: yn(c.dtbtRqrYn), requestDate: onbidDate(c.dtbtRqrYmd),
      requestAmount: amount(c.dtbtRqrAmt), erasable: cleanText(c.ersrPsblYn), note: cleanText(c.etcCont),
    })),
    occupants: r.ocpyRelList.map((o) => ({
      relation: cleanText(o.ocpyRelCdNm), name: maskName(o.acpmPrptOcpyIrpsFlnm), contractDate: onbidDate(o.ctrtYmd),
      moveInDate: onbidDate(o.mvinYmd), fixedDate: onbidDate(o.cfmtnYmd), deposit: amount(o.acpmGrteeAmt), rent: amount(o.rntAmt),
      part: cleanText(o.lsdPartCont),
    })),
    statements: r.papsInf.map((p) => ({
      agency: cleanText(p.dlgtOrgNm), announcedOn: onbidDate(p.pbancYmd), claimDeadline: onbidDate(p.dtbtRqrEdtmYmd),
      keptRights: cleanText(p.ersrExclRgtCont), statutorySuperficies: cleanText(p.sttyEbrVldCont), cautions: cleanText(p.pytnMtrsCont),
      surveyedOn: onbidDate(p.prcvYmd), summary: cleanText(p.etcSmryCont),
    })),
    location: cleanText(r.locVntyPscdCont), usage: cleanText(r.utlzPscdCont), extraTerms: cleanText(r.icdlCdtnCont),
    etc: cleanText(r.cltrEtcCont), survivingRights: cleanText(r.dsplVldCont), buyerQualification: cleanText(r.purrQlfcCont),
    cautions: cleanText(r.pytnMtrsCont), evictionBy: cleanText(r.evcRsbyTrgtCont), claimDeadlineText: cleanText(r.dtbtRqrEdtmCont),
    competition: cleanText(r.cptnMthodNm), bidMethod: cleanText(r.bidMthodNm), bidChannel: cleanText(r.bidDivNm),
    corrections: r.crtnLstClgList.map((c) => ({
      date: onbidDate(c.crtnYmd), item: cleanText(c.crtnItemCont), before: cleanText(c.bfmdfLstCont), after: cleanText(c.afmdfLstCont),
    })),
    photos: [...new Set(r.potoUrlList.flatMap((p) => onbidUrl(p.urlAdr) ?? []))].slice(0, PHOTO_LIMIT),
    modifiedAt: onbidMinute(r.mdfcnDt),
  };
}

const RawBidInfo = shaped({
  cltrMngNo: z.string().min(1),
  pbctCdtnNo: z.union([z.number(), z.string().regex(/^\d+$/)]),
  onbidPbancNm: Raw, pbctTdpsCont: Raw, pcmtPayMtdCont: Raw, pcmtPayTermCont: Raw,
  collbBidPsblYn: Raw, subtBidPsblYn: Raw, eltrGrprUseYn: Raw, nrnkAplyPsblYn: Raw, twtmGthrBidPsblYn: Raw,
  bidVldCrtrCont: Raw, qlfcLmtCdtnCont: Raw, rgnLmtCdtnCont: Raw, etcLmtCdtnCont: Raw, prcnNsqBidRsltNm: Raw,
  prcnBidClgList: list({
    pbctNsq: Raw, cltrOpbdDt: Raw, pbctStatNm: Raw, lowstBidPrcIndctCont: Raw, scfbAmt: Raw, apslPrcCtrsLowstBidRto: Raw,
  }),
  cseqBidInfClgList: list({
    pbctNsq: Raw, bidDivNm: Raw, cltrBidBgngDt: Raw, cltrBidEndDt: Raw, cltrOpbdDt: Raw, pbctOpbdPlcCont: Raw,
    lowstBidPrcIndctCont: Raw, cltrDodispDt: Raw,
  }),
}, IDENT);

/** 입찰정보 응답 item → 정규화. 필수 칸이 없거나, 목록 칸의 모양이 다르거나, 아는 칸이 하나도 없으면 null. */
export function normalizeOnbidBidInfo(item: unknown): OnbidBidInfo | null {
  const parsed = RawBidInfo.safeParse(item);
  if (!parsed.success) return null;
  const r = parsed.data;
  return {
    noticeName: cleanText(r.onbidPbancNm),
    deposit: cleanText(r.pbctTdpsCont), balanceMethod: cleanText(r.pcmtPayMtdCont), balanceTerm: cleanText(r.pcmtPayTermCont),
    jointBid: yn(r.collbBidPsblYn), proxyBid: yn(r.subtBidPsblYn), eGuarantee: yn(r.eltrGrprUseYn), nextRank: yn(r.nrnkAplyPsblYn),
    multiBid: yn(r.twtmGthrBidPsblYn), validity: cleanText(r.bidVldCrtrCont),
    qualificationLimit: cleanText(r.qlfcLmtCdtnCont), regionLimit: cleanText(r.rgnLmtCdtnCont), otherLimit: cleanText(r.etcLmtCdtnCont),
    previousResult: cleanText(r.prcnNsqBidRsltNm),
    previous: r.prcnBidClgList.map((p) => ({
      round: cleanText(p.pbctNsq), openedAt: onbidMinute(p.cltrOpbdDt), result: cleanText(p.pbctStatNm),
      ...priceLabel(p.lowstBidPrcIndctCont), price: amount(p.scfbAmt), appraisalRatio: ratio(p.apslPrcCtrsLowstBidRto),
    })),
    rounds: r.cseqBidInfClgList.map((c) => ({
      round: cleanText(c.pbctNsq), channel: cleanText(c.bidDivNm), beginAt: onbidMinute(c.cltrBidBgngDt), endAt: onbidMinute(c.cltrBidEndDt),
      openAt: onbidMinute(c.cltrOpbdDt), place: cleanText(c.pbctOpbdPlcCont), ...priceLabel(c.lowstBidPrcIndctCont),
      decisionAt: onbidMinute(c.cltrDodispDt),
    })),
  };
}

/** 온비드가 이 물건의 자료를 주지 않음(0건·NODATA). 다시 물어도 같으므로 받은 것으로 적는다. */
export type OnbidLookup<T> = { status: 'ok'; value: T } | { status: 'missing' };

/** data.go.kr 공통 오류 중 계속 물어도 소용없는 것: 활용신청 안 됨·한도 초과·기간 만료·IP 미등록·접근 거부. */
const STOP_CODE = /^(20|22|30|31|32)$|SERVICE_KEY|SERVICE_ACCESS_DENIED|LIMITED_NUMBER|DEADLINE_HAS_EXPIRED|UNREGISTERED_IP|^HTTP (401|403|429)$/;
const NOT_REGISTERED = /^30$|SERVICE_KEY_IS_NOT_REGISTERED/;

export const isOnbidStopError = (e: unknown): e is OnbidApiError => e instanceof OnbidApiError && STOP_CODE.test(e.code);
/** 활용신청이 안 됐거나 아직 반영되지 않은 키. */
export const isOnbidKeyNotRegistered = (e: unknown): boolean => e instanceof OnbidApiError && NOT_REGISTERED.test(e.code);

const Ident = z.object({ cltrMngNo: z.string(), pbctCdtnNo: z.union([z.number(), z.string()]) });

async function lookup<T>(
  url: string, key: string, cltrMngNo: string, pbctCdtnNo: number, normalize: (item: unknown) => T | null, fetchImpl: typeof fetch,
): Promise<OnbidLookup<T>> {
  let items: unknown[];
  try {
    ({ items } = await fetchOnbidPage<unknown>(url, key, { pageNo: '1', numOfRows: '10', cltrMngNo, pbctCdtnNo: String(pbctCdtnNo) }, fetchImpl));
  } catch (e) {
    // 03 = NODATA_ERROR
    if (e instanceof OnbidApiError && e.code === '03') return { status: 'missing' };
    throw e;
  }
  if (items.length === 0) return { status: 'missing' };
  // 다른 회차·다른 물건이 함께 오더라도 물은 것만 받는다. 물은 것이 없으면 인자 이름·응답 모양이 달라진 것.
  const asked = items.find((item) => {
    const id = Ident.safeParse(item);
    return id.success && id.data.cltrMngNo.trim() === cltrMngNo && String(id.data.pbctCdtnNo).trim() === String(pbctCdtnNo);
  });
  if (asked === undefined) throw new OnbidApiError('FORMAT', `${cltrMngNo}/${pbctCdtnNo} 응답에 물은 물건이 없음(${items.length}건)`);
  const value = normalize(asked);
  if (value == null) throw new OnbidApiError('FORMAT', `${cltrMngNo}/${pbctCdtnNo} 응답 형식이 다름`);
  return { status: 'ok', value };
}

export function fetchOnbidDetail(key: string, cltrMngNo: string, pbctCdtnNo: number, fetchImpl: typeof fetch = fetch): Promise<OnbidLookup<OnbidDetail>> {
  return lookup(ONBID_DETAIL_URL, key, cltrMngNo, pbctCdtnNo, normalizeOnbidDetail, fetchImpl);
}

export function fetchOnbidBidInfo(key: string, cltrMngNo: string, pbctCdtnNo: number, fetchImpl: typeof fetch = fetch): Promise<OnbidLookup<OnbidBidInfo>> {
  return lookup(ONBID_BID_INFO_URL, key, cltrMngNo, pbctCdtnNo, normalizeOnbidBidInfo, fetchImpl);
}
