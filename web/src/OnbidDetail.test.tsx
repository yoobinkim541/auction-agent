import { describe, expect, it } from 'vitest';
import { renderToStaticMarkup } from 'react-dom/server';
import type { OnbidBidInfo, OnbidDetail } from '../../shared/onbid-detail.ts';
import type { OnbidDetailResponse, OnbidItem, TrustNotices } from './api.ts';
import { OnbidDetailBody } from './OnbidDetail.tsx';
import { TrustNoticesBody } from './TrustNotices.tsx';

const item: OnbidItem = {
  cltr_mng_no: '2026-08141-001', pbct_cdtn_no: 6240724, onbid_cltr_no: 1, pbanc_no: 2, pbct_no: 3,
  prpt_div_cd: '0007', prpt_div: '압류재산', name: '서울 구로구 고척동 1 아파트', sido: '서울특별시', sgg: '구로구',
  usage_mid: null, usage_small: null, property_type: 'apartment', appraisal_value: 500_000_000, min_bid_price: 400_000_000,
  min_ratio: 0.8, fail_count: 1, bid_round: '001', bid_begin_at: null, bid_end_at: null, status: '입찰준비중',
  private_contract: false, share_sale: false, bundle_sale: false, eviction_by: '매수인', land_m2: null, building_m2: 59,
  org_name: '구로세무서', seller: 'seizure', has_detail: true, detail_empty: false,
};
const detail: OnbidDetail = {
  jibunAddress: '서울특별시 구로구 고척동 1', roadAddress: null, pnu: '1153010600100010000',
  areas: [{ category: '대', area: '32.1', share: '1/2', note: null }],
  appraisals: [
    { org: '가나감정평가법인', appraiser: null, date: '2026-10-01', amount: 500_000_000, url: 'https://www.onbid.co.kr/op/a.pdf' },
    { org: '다라감정', appraiser: null, date: null, amount: null, url: 'http://www.onbid.co.kr/op/b.pdf' },
  ],
  leases: [{ kind: '임차인', name: '홍○○', deposit: 150_000_000, monthlyRent: null, convertedDeposit: 150_000_000, fixedDate: '2023-03-02', moveInDate: '2023-03-01' }],
  registry: [{ kind: '근저당권', holder: '가나은행', date: '2021-05-06', amount: 240_000_000 }],
  claims: [{ kind: '압류', holder: '구로세무서', setDate: '2025-01-02', setAmount: null, requested: true, requestDate: '2026-11-01', requestAmount: 12_345_000, erasable: '말소', note: null }],
  occupants: [],
  statements: [{ agency: '구로세무서', announcedOn: '2026-11-05', claimDeadline: '2026-12-20', keptRights: '해당 없음', statutorySuperficies: null, cautions: '임차인 대항력 여부 확인 필요', surveyedOn: null, summary: null }],
  location: '고척역 북측 인근', usage: '아파트로 이용 중', extraTerms: null, etc: null,
  survivingRights: null, buyerQualification: null, cautions: '첫째 줄\n둘째 줄 <b>', evictionBy: '매수인', claimDeadlineText: '2026-12-20',
  competition: '일반경쟁', bidMethod: '최고가방식', bidChannel: '인터넷',
  corrections: [{ date: '2026-11-20', item: '면적', before: '32', after: '32.1' }],
  photos: [...Array.from({ length: 8 }, (_, i) => `https://www.onbid.co.kr/photo/${i}.jpg`), 'javascript:alert(1)'],
  modifiedAt: '2026-12-02 15:30',
};
const bid: OnbidBidInfo = {
  noticeName: '2026년 압류재산 48차 공매', deposit: '입찰금액의 10%', balanceMethod: null, balanceTerm: '매각결정일부터 30일',
  jointBid: true, proxyBid: false, eGuarantee: null, nextRank: true, multiBid: false, validity: '1인 이상 유효',
  qualificationLimit: null, regionLimit: null, otherLimit: null, previousResult: '유찰',
  previous: [
    { round: '001', openedAt: '2026-11-27 11:00', result: '유찰', minPrice: 500_000_000, minPriceText: null, price: null, appraisalRatio: null },
    { round: '000', openedAt: null, result: '낙찰', minPrice: null, minPriceText: '비공개', price: 410_000_000, appraisalRatio: 82 },
  ],
  rounds: [{ round: '002', channel: '인터넷', beginAt: '2026-12-07 10:00', endAt: '2026-12-09 17:00', openAt: '2026-12-10 11:00', place: null, minPrice: 400_000_000, minPriceText: null, decisionAt: '2026-12-14 10:00' }],
};
const full: OnbidDetailResponse = { detail, bid, detailFetchedAt: '2026-12-04 06:10', bidFetchedAt: '2026-12-04 06:10' };
const html = (data: OnbidDetailResponse, it: OnbidItem = item) => renderToStaticMarkup(<OnbidDetailBody it={it} data={data} />);

describe('OnbidDetailBody', () => {
  it('압류재산은 권리 기초 목록·입찰 조건·회차를 옮기고 권리분석이 아니라고 적는다', () => {
    const out = html(full);
    expect(out).toContain('임대차 1건');
    expect(out).toContain('홍○○');
    expect(out).toContain('150,000,000원');
    expect(out).toContain('점유관계 0건');
    expect(out).toContain('온비드에 올라온 점유관계 정보가 없습니다');
    expect(out).toContain('목록이 비었다고 해당 권리나 점유자가 없다는 뜻이 아닙니다');
    expect(out).toContain('등기 주요정보 1건');
    expect(out).toContain('240,000,000원');
    expect(out).toContain('배분요구 1건');
    expect(out).toContain('요구함');
    expect(out).toContain('공매재산명세');
    expect(out).toContain('임차인 대항력 여부 확인 필요');
    expect(out).toContain('일반경쟁 · 최고가방식 · 인터넷');
    expect(out).toContain('입찰금액의 10%');
    expect(out).toContain('<dd>가능 · 불가</dd>');
    expect(out).toContain('<dd>- · 가능</dd>');
    expect(out).toContain('2026-12-09 17:00');
    expect(out).toContain('비공개');
    expect(out).toContain('82%');
    expect(out).toContain('정정내역 1건');
    expect(out).toContain('온비드가 준 내용을 그대로 옮긴 것이며 권리분석이 아닙니다');
    expect(out).toContain('받은 때 2026-12-04 06:10');
    expect(out).not.toContain('신탁원부');
  });

  it('모든 줄이 빈 열은 빼고, 전부 빈 표는 열을 그대로 둔다', () => {
    const out = html(full);
    expect(out).toContain('<th>보증금</th>');
    expect(out).not.toContain('<th>월세</th>');
    expect(out).not.toContain('<th>기타</th>');
    const blank = html({ ...full, detail: { ...detail, registry: [{ kind: null, holder: null, date: null, amount: null }] } });
    expect(blank).toContain('<th>권리자</th>');
    expect(blank).toContain('<td>-</td><td>-</td><td>-</td><td>-</td>');
  });

  it('이전 회차 결과는 개찰 순이고 개찰 일시가 없는 회차는 끝에 둔다', () => {
    const row = (round: string, openedAt: string | null) => ({ round, openedAt, result: '유찰', minPrice: 1, minPriceText: null, price: null, appraisalRatio: null });
    const out = html({ ...full, bid: { ...bid, previous: [row('R1', '2026-12-03 09:30'), row('R2', null), row('R3', '2026-04-28 10:00')] } });
    const at = ['R3', 'R1', 'R2'].map((r) => out.indexOf(`<td>${r}</td>`));
    expect(at[0]).toBeGreaterThan(-1);
    expect(at[0]).toBeLessThan(at[1]);
    expect(at[1]).toBeLessThan(at[2]);
  });

  it('글은 이스케이프하고, https 가 아닌 주소는 링크·사진으로 쓰지 않으며 사진은 6장까지만 그린다', () => {
    const out = html(full);
    expect(out).toContain('둘째 줄 &lt;b&gt;');
    expect(out).toContain('href="https://www.onbid.co.kr/op/a.pdf"');
    expect(out).not.toContain('http://www.onbid.co.kr/op/b.pdf');
    expect(out).not.toContain('javascript:');
    expect(out.match(/<img /g)).toHaveLength(6);
  });

  it('신탁 물건은 경고를 먼저 보이고 압류재산 전용 목록을 그리지 않는다', () => {
    const out = html(full, { ...item, seller: 'trust', prpt_div: '기타일반재산' });
    expect(out).toContain('신탁 공매는 신탁원부와 공고문이 기준입니다');
    expect(out).toContain('압류재산에만 제공합니다');
    expect(out).not.toContain('임대차 1건');
    expect(out).not.toContain('홍○○');
    expect(out).toContain('신탁사 · 받은 때');
  });

  it('아직 받지 않은 것과 온비드가 주지 않은 것을 구분한다', () => {
    const none = html({ detail: null, bid: null, detailFetchedAt: null, bidFetchedAt: null });
    expect(none).toContain('아직 상세를 받지 않았습니다');
    expect(none).toContain('온비드에서 보기');
    expect(none).not.toContain('권리분석이 아닙니다');

    const empty = html({ detail: null, bid: null, detailFetchedAt: '2026-12-04 06:11', bidFetchedAt: '2026-12-04 06:11' });
    expect(empty).toContain('온비드가 이 물건의 상세 자료를 주지 않았습니다(2026-12-04 06:11 조회)');

    const bidOnly = html({ detail: null, bid, detailFetchedAt: null, bidFetchedAt: '2026-12-04 06:12' });
    expect(bidOnly).toContain('입찰 조건');
    expect(bidOnly).not.toContain('임대차');
    expect(bidOnly).toContain('받은 때 2026-12-04 06:12 · 물건 상세는 아직 받지 못했습니다');

    const detailOnly = html({ detail, bid: null, detailFetchedAt: '2026-12-04 06:12', bidFetchedAt: '2026-12-04 06:13' });
    expect(detailOnly).toContain('받은 때 2026-12-04 06:12 · 입찰정보는 온비드가 주지 않았습니다(2026-12-04 06:13 조회)');

    // 한쪽만 물어본 상태는 "자료를 주지 않았습니다"로 단정하지 않는다.
    const half = html({ detail: null, bid: null, detailFetchedAt: null, bidFetchedAt: '2026-12-04 06:14' });
    expect(half).toContain('물건 상세는 아직 받지 못했습니다. 입찰정보는 온비드가 주지 않았습니다(2026-12-04 06:14 조회)');
    expect(half).not.toContain('상세 자료를 주지 않았습니다');

    // 두 자료를 받은 때가 다르면 따로 적는다.
    expect(html({ ...full, bidFetchedAt: '2026-12-10 06:05' })).toContain('받은 때 물건 상세 2026-12-04 06:10 · 입찰정보 2026-12-10 06:05');
    expect(detailOnly).not.toContain('입찰 조건');
  });
});

describe('TrustNoticesBody', () => {
  const data: TrustNotices = {
    notices: [
      { source: 'woori', title: '서울 강서구 화곡동 다세대 <공매>', status: '진행', posted_on: '2026-12-03', url: 'https://www.wooriat.com/item/vendue/detail/1', region: '서울' },
      { source: 'hana', title: '인천 남동구 논현동', status: '', posted_on: null, url: 'http://www.hanatrust.com/x', region: '인천' },
    ],
    sources: [{ source: 'woori', last_seen_at: '2026-12-04 06:20', count: 12 }],
  };
  const render = (d: TrustNotices) => renderToStaticMarkup(<TrustNoticesBody data={d} />);

  it('공고 표와 신탁사별 마지막 수집 시각, 수집하지 않는 곳의 링크를 그린다', () => {
    const out = render(data);
    expect(out).toContain('우리자산신탁');
    expect(out).toContain('href="https://www.wooriat.com/item/vendue/detail/1"');
    expect(out).toContain('서울 강서구 화곡동 다세대 &lt;공매&gt;');
    expect(out).not.toContain('href="http://www.hanatrust.com/x"');
    expect(out).toContain('우리자산신탁 2026-12-04 06:20');
    expect(out).toContain('하나자산신탁 아직 없음');
    expect(out).toContain('한국자산신탁(수집 안 함)');
    expect(out).toContain('href="https://www.kait.com/sale-info/"');
  });

  it('공고가 없으면 수집 전인지 구분해 적는다', () => {
    expect(render({ notices: [], sources: [] })).toContain('아직 수집 전입니다');
    const out = render({ notices: [], sources: data.sources });
    expect(out).toContain('최근 90일 안에 올라온 수도권 공고가 없습니다.');
    expect(out).not.toContain('아직 수집 전');
  });
});
