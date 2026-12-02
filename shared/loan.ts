/**
 * 경락잔금대출 한도 추정 — 규제(LTV·수도권 총액 한도)·은행 관행·소액임차보증금 공제(방공제) 중 가장 낮은 값.
 *
 * 기준(2026-11 확인, 금융위 10·15 대책 FAQ·6·27 대책·국토부 공고 제2026-882/883호):
 * - 규제지역(조정대상지역=투기과열지구): 서울 25개구 + 경기 15곳. 주택 LTV 무주택 40%·생애최초 70%·추가 주택 0%.
 * - 수도권 비규제: 70%, 추가 주택 0%. 지방 비규제: 70%·생애최초 80%·추가 주택 60%.
 * - 수도권·규제지역 주택 구입 주담대 총액 한도: 시가 15억 이하 6억, 25억 이하 4억, 초과 2억.
 * - 비주택(오피스텔·상가·토지): 비주택담보 LTV 70%, 총액 한도 없음.
 * - 방공제: 주택임대차보호법 시행령(2023-02-21) 최우선변제액 × 방 수. MCI·MCG 가입 시 생략.
 * - 은행 관행: 낙찰가 80%와 감정가 70% 중 낮은 금액(금융회사마다 다름).
 * DSR(소득)·신용·금융회사 총량관리는 반영하지 않는다 — 결과는 상한 추정치다.
 */

const EOK = 100_000_000;
const MAN = 10_000;

/** 조정대상지역·투기과열지구(2026-07-01 공고 기준 40곳). 서울은 전역. */
const REGULATED_GYEONGGI = [
  '과천시', '광명시', '성남시 분당구', '성남시 수정구', '성남시 중원구', '수원시 영통구', '수원시 장안구', '수원시 팔달구',
  '안양시 동안구', '용인시 수지구', '용인시 기흥구', '의왕시', '하남시', '화성시 동탄구', '구리시',
];

const norm = (address: string) => address.replace(/\s+/g, ' ');

export function isRegulatedArea(address: string): boolean {
  const a = norm(address);
  if (/^서울/.test(a)) return true;
  return REGULATED_GYEONGGI.some((r) => a.includes(r));
}

export function isCapitalArea(address: string): boolean {
  return /^(서울|경기|인천)/.test(norm(address));
}

// 최우선변제액 지역 구분. 과밀억제권역은 일부만 걸치는 시(남양주·시흥·인천 일부)도 높은 쪽으로 본다 — 공제가 클수록 한도가 작아 보수적.
const OVERCROWDED_OR_SPECIAL = [
  '인천', '의정부시', '구리시', '남양주시', '하남시', '고양시', '수원시', '성남시', '안양시', '부천시', '광명시', '과천시',
  '의왕시', '군포시', '시흥시', '세종', '용인시', '화성시', '김포시',
];
const METRO_OR_LISTED = ['부산', '대구', '광주광역시', '대전', '울산', '안산시', '광주시', '파주시', '이천시', '평택시'];

/** 방 1개당 공제액(원) — 최우선변제 소액임차보증금. */
export function smallDepositDeduction(address: string): number {
  const a = norm(address);
  if (/^서울/.test(a)) return 5_500 * MAN;
  if (OVERCROWDED_OR_SPECIAL.some((r) => a.includes(r))) return 4_800 * MAN;
  if (METRO_OR_LISTED.some((r) => a.includes(r))) return 2_800 * MAN;
  return 2_500 * MAN;
}

const HOUSE_TYPES: readonly string[] = ['apartment', 'villa', 'house'];

export interface AuctionLoanInput {
  bid: number;
  appraisal: number;
  /** 시가(총액 한도 구간 판정용). 없으면 감정가 */
  marketPrice: number | null;
  /** PropertyType 값(웹 행은 string) */
  propertyType: string;
  address: string;
  /** 낙찰 후 보유 주택 수(이 물건 포함) */
  homesAfter: number;
  regulated: boolean;
  firstTime: boolean;
  /** MCI·MCG 가입 — 방공제 생략 */
  mci: boolean;
  /** 방공제 방 수(아파트·빌라·오피스텔 보통 1) */
  rooms: number;
}

export type LoanBinding = 'ltv' | 'bank' | 'price_cap';

export interface AuctionLoanResult {
  ltvPct: number;
  /** LTV 적용 기준가 = min(낙찰가, 감정가) */
  ltvBase: number;
  /** 기준가 × LTV − 방공제 */
  ltvLimit: number;
  roomDeduction: number;
  bankCap: number;
  priceCap: number | null;
  /** 최종 한도(100만원 단위 내림, 0 이상) */
  loan: number;
  binding: LoanBinding;
  notes: string[];
}

function housingLtvPct(i: AuctionLoanInput): number {
  const extra = i.homesAfter >= 2;
  if (i.regulated) return extra ? 0 : i.firstTime ? 70 : 40;
  if (isCapitalArea(i.address)) return extra ? 0 : 70;
  return extra ? 60 : i.firstTime ? 80 : 70;
}

export function estimateAuctionLoan(i: AuctionLoanInput): AuctionLoanResult {
  const notes: string[] = [];
  const isHouse = HOUSE_TYPES.includes(i.propertyType);
  const ltvPct = isHouse ? housingLtvPct(i) : 70;
  const ltvBase = Math.min(i.bid, i.appraisal > 0 ? i.appraisal : i.bid);
  const residential = isHouse || i.propertyType === 'officetel';
  const roomDeduction = residential && !i.mci ? smallDepositDeduction(i.address) * Math.max(0, i.rooms) : 0;
  const ltvLimit = Math.max(0, Math.round(ltvBase * ltvPct / 100) - roomDeduction);
  const bankCap = Math.round(Math.min(i.bid * 0.8, (i.appraisal > 0 ? i.appraisal : i.bid) * 0.7));

  let priceCap: number | null = null;
  if (isHouse && (i.regulated || isCapitalArea(i.address))) {
    const price = i.marketPrice ?? i.appraisal;
    priceCap = price <= 15 * EOK ? 6 * EOK : price <= 25 * EOK ? 4 * EOK : 2 * EOK;
  }

  const candidates: [LoanBinding, number][] = [['ltv', ltvLimit], ['bank', bankCap]];
  if (priceCap !== null) candidates.push(['price_cap', priceCap]);
  const [binding, raw] = candidates.reduce((m, c) => (c[1] < m[1] ? c : m));
  const loan = Math.max(0, Math.floor(raw / (100 * MAN)) * 100 * MAN);

  if (isHouse && ltvPct === 0) notes.push('수도권·규제지역 추가 주택 구입은 LTV 0% — 기존 주택 6개월 내 처분 약정 시 무주택 기준 적용');
  if (roomDeduction > 0) notes.push(`방공제 ${Math.round(roomDeduction / MAN).toLocaleString('ko-KR')}만원(최우선변제액 × 방 ${i.rooms}) — MCI·MCG 가입 시 생략 가능`);
  if (!isHouse) notes.push(i.propertyType === 'officetel' ? '오피스텔은 비주택담보 LTV 70% 기준(주거용 판정·은행별 상이)' : '비주택담보 LTV 70% 기준 — 상가·토지는 은행별 편차가 큼');
  notes.push('DSR(소득)·신용·금융회사 총량관리 미반영 — 입찰 전 은행 가심사 필수');
  return { ltvPct, ltvBase, ltvLimit, roomDeduction, bankCap, priceCap, loan, binding, notes };
}
