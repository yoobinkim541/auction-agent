import { describe, it, expect } from 'vitest';
import { estimateAuctionLoan, isRegulatedArea, smallDepositDeduction, type AuctionLoanInput } from './loan.ts';

const EOK = 100_000_000;
const base: AuctionLoanInput = {
  bid: 5 * EOK, appraisal: 6 * EOK, marketPrice: 6 * EOK, propertyType: 'apartment',
  address: '서울특별시 강서구 화곡동 1', homesAfter: 1, regulated: true, firstTime: false, mci: false, rooms: 1,
};

describe('estimateAuctionLoan', () => {
  it('규제지역 무주택: min(낙찰가·감정가) × 40% − 서울 방공제 5,500만', () => {
    const r = estimateAuctionLoan(base);
    expect(r.ltvPct).toBe(40);
    expect(r.ltvLimit).toBe(2 * EOK - 55_000_000);
    expect(r.loan).toBe(145_000_000);
    expect(r.binding).toBe('ltv');
  });

  it('MCI 가입이면 방공제를 빼지 않는다', () => {
    expect(estimateAuctionLoan({ ...base, mci: true }).loan).toBe(2 * EOK);
  });

  it('수도권 비규제 70%는 은행 관행(낙찰가 80%·감정가 70%)과 시가 15억 이하 6억 한도에 걸린다', () => {
    const r = estimateAuctionLoan({ ...base, bid: 10 * EOK, appraisal: 10 * EOK, marketPrice: 12 * EOK, address: '경기도 남양주시 다산동 1', regulated: false });
    expect(r.ltvPct).toBe(70);
    expect(r.priceCap).toBe(6 * EOK);
    expect(r.loan).toBe(6 * EOK);
    expect(r.binding).toBe('price_cap');
  });

  it('수도권 추가 주택은 LTV 0% → 한도 0', () => {
    const r = estimateAuctionLoan({ ...base, homesAfter: 2 });
    expect(r.loan).toBe(0);
    expect(r.notes[0]).toContain('LTV 0%');
  });

  it('지방 추가 주택은 60%, 총액 한도 없음', () => {
    const r = estimateAuctionLoan({ ...base, address: '충청남도 천안시 서북구 1', regulated: false, homesAfter: 2, mci: true });
    expect(r.ltvPct).toBe(60);
    expect(r.priceCap).toBeNull();
    expect(r.loan).toBe(3 * EOK);
  });
});

describe('지역 판정', () => {
  it('규제지역: 서울 전역과 지정된 경기 구만', () => {
    expect(isRegulatedArea('서울특별시 도봉구 창동 1')).toBe(true);
    expect(isRegulatedArea('경기도 성남시  분당구 정자동 1')).toBe(true);
    expect(isRegulatedArea('경기도 성남시 수정구 1')).toBe(true);
    expect(isRegulatedArea('경기도 수원시 권선구 1')).toBe(false);
    expect(isRegulatedArea('인천광역시 연수구 1')).toBe(false);
  });

  it('방공제: 서울 5,500만 · 과밀억제권역 4,800만 · 광역시 등 2,800만 · 그 밖 2,500만', () => {
    expect(smallDepositDeduction('서울특별시 강남구 1')).toBe(55_000_000);
    expect(smallDepositDeduction('경기도 고양시 덕양구 1')).toBe(48_000_000);
    expect(smallDepositDeduction('경기도 광주시 오포읍 1')).toBe(28_000_000);
    expect(smallDepositDeduction('대전광역시 서구 1')).toBe(28_000_000);
    expect(smallDepositDeduction('강원특별자치도 춘천시 1')).toBe(25_000_000);
  });
});
