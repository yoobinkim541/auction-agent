/**
 * 온비드 공매 물건 상세·입찰정보를 정규화한 모양 — gm_onbid_details 의 detail·bid 칸에 그대로 들어가고 화면이 그대로 읽는다.
 * 날짜는 'YYYY-MM-DD', 일시는 KST 'YYYY-MM-DD HH:mm'. 사람 이름은 가린 뒤의 값이다(crawler/adapters/onbid-detail.ts).
 */
export interface OnbidArea { category: string | null; area: string | null; share: string | null; note: string | null }
export interface OnbidAppraisal { org: string | null; appraiser: string | null; date: string | null; amount: number | null; url: string | null }
export interface OnbidLease {
  kind: string | null; name: string | null; deposit: number | null; monthlyRent: number | null; convertedDeposit: number | null;
  fixedDate: string | null; moveInDate: string | null;
}
export interface OnbidRegistryRight { kind: string | null; holder: string | null; date: string | null; amount: number | null }
export interface OnbidClaim {
  kind: string | null; holder: string | null; setDate: string | null; setAmount: number | null;
  /** 배분요구 여부. 칸이 비었으면 null. */
  requested: boolean | null; requestDate: string | null; requestAmount: number | null;
  /** 말소가능여부 — 온비드 표기 그대로. */
  erasable: string | null; note: string | null;
}
export interface OnbidOccupant {
  relation: string | null; name: string | null; contractDate: string | null; moveInDate: string | null; fixedDate: string | null;
  deposit: number | null; rent: number | null; part: string | null;
}
/** 공매재산명세서 — 압류재산만 온다. */
export interface OnbidStatement {
  agency: string | null; announcedOn: string | null; claimDeadline: string | null;
  keptRights: string | null; statutorySuperficies: string | null; cautions: string | null;
  surveyedOn: string | null; summary: string | null;
}
export interface OnbidCorrection { date: string | null; item: string | null; before: string | null; after: string | null }

export interface OnbidDetail {
  jibunAddress: string | null; roadAddress: string | null; pnu: string | null;
  areas: OnbidArea[];
  appraisals: OnbidAppraisal[];
  leases: OnbidLease[];
  registry: OnbidRegistryRight[];
  claims: OnbidClaim[];
  occupants: OnbidOccupant[];
  statements: OnbidStatement[];
  location: string | null; usage: string | null; extraTerms: string | null; etc: string | null;
  /** 매각으로 효력을 잃지 않는 권리·가처분. */
  survivingRights: string | null;
  buyerQualification: string | null; cautions: string | null; evictionBy: string | null; claimDeadlineText: string | null;
  competition: string | null; bidMethod: string | null; bidChannel: string | null;
  corrections: OnbidCorrection[];
  photos: string[];
  /** 온비드 최종수정일시 'YYYY-MM-DD HH:mm'. */
  modifiedAt: string | null;
}

export interface OnbidPreviousRound {
  round: string | null; openedAt: string | null; result: string | null;
  /** 최저입찰가 표시 — 금액이면 minPrice, '비공개' 같은 글이면 minPriceText. */
  minPrice: number | null; minPriceText: string | null;
  /** 낙찰가 또는 유찰가. */
  price: number | null;
  /** 감정가 대비 낙찰가 비율(%) — 명세의 apslPrcCtrsLowstBidRto("감정가격대비낙찰가격비율"), 온비드 값 그대로. 유찰 회차는 대개 0 → null. */
  appraisalRatio: number | null;
}
export interface OnbidRoundSchedule {
  round: string | null; channel: string | null; beginAt: string | null; endAt: string | null; openAt: string | null;
  place: string | null; minPrice: number | null; minPriceText: string | null; decisionAt: string | null;
}
export interface OnbidBidInfo {
  noticeName: string | null;
  deposit: string | null; balanceMethod: string | null; balanceTerm: string | null;
  jointBid: boolean | null; proxyBid: boolean | null; eGuarantee: boolean | null; nextRank: boolean | null; multiBid: boolean | null;
  validity: string | null;
  qualificationLimit: string | null; regionLimit: string | null; otherLimit: string | null;
  previousResult: string | null;
  previous: OnbidPreviousRound[];
  rounds: OnbidRoundSchedule[];
}

/** 매각 주체 — 서버(OnbidService)가 같은 규칙으로 붙인다. */
export type OnbidSeller = 'trust' | 'seizure' | 'public';
export const ONBID_SELLER_LABEL: Record<OnbidSeller, string> = { trust: '신탁사', seizure: '압류재산', public: '국공유·기타' };
