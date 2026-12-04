/** 신탁사 자체 공매 게시판 — 수집하는 4곳과, 수집하지 않고 링크만 거는 곳(2026-12-04 확인). */
export type TrustSource = 'woori' | 'ktrust' | 'koramco' | 'hana';

export const TRUST_SOURCE_META: Record<TrustSource, { name: string; listUrl: string }> = {
  woori: { name: '우리자산신탁', listUrl: 'https://www.wooriat.com/item/vendue/list' },
  ktrust: { name: '코리아신탁', listUrl: 'https://www.ktrust.co.kr/?pages=thing&subs=thing02' },
  koramco: { name: '코람코자산신탁', listUrl: 'https://www.koramco.com/ko/pubsaleList' },
  hana: { name: '하나자산신탁', listUrl: 'https://www.hanatrust.com/ko/publicSale/goodsForPublicSale' },
};

/** 게시판 주소는 확인했지만 수집하지 않는 곳. 한국자산신탁은 robots.txt 가 수집기를 막고, 신한자산신탁은 스크립트로 그린다. */
export const TRUST_LINK_ONLY: { name: string; url: string }[] = [
  { name: '한국자산신탁', url: 'https://www.kait.com/sale-info/' },
  { name: '신한자산신탁', url: 'https://www.shinhantrust.kr/biz-information/auction-properties' },
];
