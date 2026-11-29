import { describe, it, expect } from 'vitest';
import {
  estimateCapEx, estimateUnpaidMgmtFee, estimateWinProbability,
  computeNetProfitAtBid, analyzeProfitAndBids, DEFAULT_INVESTOR_PROFILE,
} from './profit-engine.ts';

describe('estimateCapEx & estimateUnpaidMgmtFee', () => {
  it('구축이 신축보다 높은 수리비를 산출하고 토지는 0원이다', () => {
    const newer = estimateCapEx('apartment', 84, 2023, undefined, 2026);
    const older = estimateCapEx('apartment', 84, 1995, undefined, 2026);
    expect(older).toBeGreaterThan(newer * 3);
    expect(estimateCapEx('land', 300, undefined)).toBe(0);
  });

  it('비고의 체납 관리비 금액에서 공용부분 60%를 보수 추정한다', () => {
    expect(estimateUnpaidMgmtFee(['미납 관리비 5,000,000원 확인'], 'apartment')).toBe(3_000_000);
    expect(estimateUnpaidMgmtFee(['체납 관리비 있음'], 'villa')).toBe(1_500_000);
    expect(estimateUnpaidMgmtFee(['특이사항 없음'], 'apartment')).toBe(0);
  });
});

describe('estimateWinProbability', () => {
  it('입찰가가 높을수록 낙찰 확률이 단조 증가한다', () => {
    const dist = { p25: 220_000_000, p50: 250_000_000, p75: 280_000_000, p90: 300_000_000 };
    const pLow = estimateWinProbability(210_000_000, 200_000_000, dist, 250_000_000);
    const pMid = estimateWinProbability(250_000_000, 200_000_000, dist, 250_000_000);
    const pHigh = estimateWinProbability(290_000_000, 200_000_000, dist, 250_000_000);
    expect(pLow).toBeLessThan(pMid);
    expect(pMid).toBeLessThan(pHigh);
    expect(pMid).toBeCloseTo(0.5, 2);
  });
});

describe('computeNetProfitAtBid & analyzeProfitAndBids', () => {
  it('법인·다주택 프로파일이 1주택 기본보다 세후 순익이 작다(취득세·양도세 중과 반영)', () => {
    const baseArgs = {
      bidPrice: 300_000_000,
      exitMarketValue: 450_000_000,
      propertyType: 'apartment' as const,
      address: '서울특별시 성북구 길음동',
      areaM2: 84,
      gongPrice: 280_000_000,
      evictionMonthsHigh: 3,
      capEx: 10_000_000,
      unpaidMgmtFee: 0,
      liquidityHaircutPct: 0.03,
    };
    const home1 = computeNetProfitAtBid({ ...baseArgs, profile: DEFAULT_INVESTOR_PROFILE });
    const corp = computeNetProfitAtBid({
      ...baseArgs,
      profile: { ...DEFAULT_INVESTOR_PROFILE, isCorporation: true },
    });
    expect(corp.acqTax).toBeGreaterThan(home1.acqTax * 5);
    expect(corp.netAfterTaxProfit).toBeLessThan(home1.netAfterTaxProfit);
    expect(home1.carryCost).toBeGreaterThan(0);
  });

  it('3단 입찰 시나리오(보수/균형/공격)를 모두 hardCapBid 이하로 산출한다', () => {
    const res = analyzeProfitAndBids({
      propertyType: 'apartment',
      court: '서울중앙지방법원',
      address: '서울특별시 강서구 화곡동',
      areaM2: 84,
      minBidPrice: 300_000_000,
      expectedBidPrice: 360_000_000,
      hardCapBid: 420_000_000,
      exitMarketValue: 550_000_000,
      worstCaseValue: 500_000_000,
      gongPrice: 350_000_000,
      evictionMonthsHigh: 3,
      approvalYear: 2018,
      liquidityHaircutPct: 0.025,
    });
    expect(res.bidScenarios).toHaveLength(3);
    for (const sc of res.bidScenarios) {
      expect(sc.bidPrice).toBeGreaterThanOrEqual(300_000_000);
      expect(sc.bidPrice).toBeLessThanOrEqual(420_000_000);
    }
  });

  it('이번 회차는 상한 초과이지만 다음 회차 저감 시 수익이 나면 nextRound.eligible=true', () => {
    const res = analyzeProfitAndBids({
      propertyType: 'apartment',
      court: '수원지방법원', // 30% 저감
      address: '경기도 수원시 영통구',
      areaM2: 84,
      minBidPrice: 450_000_000, // hardCap 390M 초과
      expectedBidPrice: 460_000_000,
      hardCapBid: 390_000_000,
      exitMarketValue: 520_000_000,
      worstCaseValue: 480_000_000,
      gongPrice: 320_000_000,
      evictionMonthsHigh: 2,
      approvalYear: 2020,
      liquidityHaircutPct: 0.03,
    });
    // 다음 회차 4.5억 * 0.7 = 3.15억 <= 3.9억
    expect(res.nextRound?.eligible).toBe(true);
    expect(res.nextRound?.nextMinBid).toBe(315_000_000);
  });
});
