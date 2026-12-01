import { describe, it, expect } from 'vitest';
import { scoreListing, maxSafeBid, DEFAULT_SCORE_CONFIG, type ScoredListing } from './score.ts';
import type { RightsAnalysisResult, LocationAnalysis, ValuationBreakdown } from '../../shared/types.ts';

const 억 = 100_000_000;

function rights(over: Partial<RightsAnalysisResult> = {}): RightsAnalysisResult {
  return {
    caseNo: 'x', malsoBasis: { entry: null, date: null, note: '' }, classified: [], tenants: [],
    distribution: [], assumedAmount: 0, assumedBreakdown: [], maxSafeBid: null, redFlags: [],
    riskGrade: 'clean', isClean: true, warnings: [], engineVersion: '0.1.0', ...over,
  };
}

function listing(over: Partial<ScoredListing> = {}): ScoredListing {
  return { caseNo: 'x', propertyType: 'apartment', address: '서울특별시 강남구', minBidPrice: 5 * 억, appraisalValue: 10 * 억, ...over };
}

/** 기본: 시세 10억, AVM 하한 9억, 취득세 1% → 최저가 5억이면 최저가 순마진 약 44%(곡선 정점 부근). */
function loc(over: { avmLow?: number | null; marketPrice?: number | null; trueSafetyMargin?: number | null; conservativeValue?: number | null } = {}): LocationAnalysis {
  const { avmLow = 9 * 억, marketPrice = 10 * 억, trueSafetyMargin = 0.3, conservativeValue = null } = over;
  return {
    caseNo: 'x', marketPrice, comps: [], safetyMargin: marketPrice === null ? null : 0.5,
    valuation: { avmLow, dualAnchorConservativeValue: conservativeValue } as ValuationBreakdown,
    ...(marketPrice === null ? {} : {
      acquisitionCost: {
        bidPrice: 7 * 억, bidBasis: '', acqTax: 0, acqTaxRatePct: 1, moveOutCost: 0,
        bondCost: 0, assumedAmount: 0, etcCost: 0, totalCost: 7 * 억, trueSafetyMargin, notes: [],
      },
    }),
  };
}

describe('scoreListing 점수(실익 낙찰 곡선)', () => {
  it('깨끗 + 최저가 순마진이 곡선 정점 부근 → 통과·고득점, 사유에 순마진·실익 낙찰 표기', () => {
    const s = scoreListing(listing(), rights(), loc());
    expect(s.passedFilter).toBe(true);
    expect(s.totalScore).toBeGreaterThanOrEqual(90);
    expect(s.reason).toMatch(/최저가 순마진 44% → 실익 낙찰 5\d%/);
  });

  it('깊은 할인(유찰 누적, 순마진 80%+)은 정점 구간보다 낮다 — 종전엔 둘 다 100점', () => {
    const deep = scoreListing(listing({ minBidPrice: 1 * 억 }), rights(), loc());
    const sweet = scoreListing(listing(), rights(), loc());
    expect(deep.totalScore).toBeLessThan(20);
    expect(sweet.totalScore - deep.totalScore).toBeGreaterThan(60);
  });

  it('순마진 10% 미만이면 점수 0', () => {
    const s = scoreListing(listing({ minBidPrice: 8.5 * 억 }), rights(), loc());
    expect(s.safetyMarginScore).toBe(0);
    expect(s.totalScore).toBe(0);
  });

  it('보수가치는 AVM 하한을 감정가로 자른다', () => {
    const capped = scoreListing(listing(), rights(), loc({ avmLow: 12 * 억 }));
    const atAppraisal = scoreListing(listing(), rights(), loc({ avmLow: 10 * 억 }));
    const uncapped = scoreListing(listing({ appraisalValue: 20 * 억 }), rights(), loc({ avmLow: 12 * 억 }));
    expect(capped.totalScore).toBe(atAppraisal.totalScore);
    expect(uncapped.totalScore).not.toBe(capped.totalScore);
  });

  it('AVM이 없으면 듀얼앵커 보수가치, 그것도 없으면 시세로 순마진을 잰다', () => {
    const viaConservative = scoreListing(listing(), rights(), loc({ avmLow: null, conservativeValue: 9 * 억 }));
    const viaMarket = scoreListing(listing(), rights(), loc({ avmLow: null, marketPrice: 9 * 억 }));
    const reference = scoreListing(listing(), rights(), loc());
    expect(viaConservative.totalScore).toBe(reference.totalScore);
    expect(viaMarket.totalScore).toBe(reference.totalScore);
  });

  it('취득비용 산정이 없으면 순마진 산정 불가 → 점수 0', () => {
    const s = scoreListing(listing(), rights(), loc({ marketPrice: null }));
    expect(s.totalScore).toBe(0);
  });

  it('권리 배수: 주의 < 깨끗, 인수금액 있으면 절반 이하', () => {
    const clean = scoreListing(listing(), rights(), loc());
    const caution = scoreListing(listing(), rights({ riskGrade: 'caution', isClean: false }), loc());
    const assumed = scoreListing(listing(), rights({ assumedAmount: 0.1 * 억 }), loc());
    expect(caution.totalScore).toBeLessThan(clean.totalScore);
    expect(caution.cleanRightsScore).toBe(85);
    expect(assumed.cleanRightsScore).toBeLessThanOrEqual(50);
    expect(assumed.totalScore).toBeLessThan(clean.totalScore * 0.6);
  });

  it('경쟁도는 기본 반영 안 함, 켜면 저경쟁이 고경쟁보다 높다', () => {
    const base = scoreListing(listing(), rights(), loc());
    const busy = scoreListing(listing({ inquiryCount: 80, interestCount: 10 }), rights(), loc());
    expect(busy.totalScore).toBe(base.totalScore);
    const cfg = { ...DEFAULT_SCORE_CONFIG, wCompetition: 0.2 };
    const low = scoreListing(listing({ inquiryCount: 0, interestCount: 0 }), rights(), loc(), cfg);
    const high = scoreListing(listing({ inquiryCount: 80, interestCount: 10 }), rights(), loc(), cfg);
    expect(low.totalScore).toBeGreaterThan(high.totalScore);
  });
});

describe('scoreListing 통과 기준', () => {
  it('인수금액 있으면 탈락(requireCleanRights)', () => {
    const s = scoreListing(listing(), rights({ assumedAmount: 2 * 억, riskGrade: 'risky', isClean: false }), loc());
    expect(s.passedFilter).toBe(false);
    expect(s.reason).toContain('인수금액');
  });

  it('관심 지역 외 → 탈락', () => {
    expect(scoreListing(listing({ address: '부산광역시 해운대구' }), rights(), loc()).passedFilter).toBe(false);
  });

  it('review_required → 탈락', () => {
    expect(scoreListing(listing(), rights({ riskGrade: 'review_required', isClean: false }), loc()).passedFilter).toBe(false);
  });

  it('허용 안 된 물건종류(토지) → 탈락', () => {
    expect(scoreListing(listing({ propertyType: 'land' }), rights(), loc()).passedFilter).toBe(false);
  });

  it('시세 미확보 → 탈락', () => {
    const s = scoreListing(listing(), rights(), loc({ marketPrice: null }));
    expect(s.passedFilter).toBe(false);
    expect(s.reason).toContain('시세 미확보');
  });

  it('진짜안전마진이 최소 미만이면 탈락(raw 안전마진이 높아도)', () => {
    const s = scoreListing(listing(), rights(), loc({ trueSafetyMargin: -0.12 }));
    expect(s.passedFilter).toBe(false);
    expect(s.reason).toContain('진짜안전마진');
  });

  it('특수권리(위험 red_flag) → excludeSpecialRights 기본 탈락', () => {
    const danger = rights({ riskGrade: 'caution', isClean: false, redFlags: [{ kind: 'yuchikwon', severity: 'danger', message: '유치권', needsHumanReview: true } as never] });
    const s = scoreListing(listing(), danger, loc());
    expect(s.passedFilter).toBe(false);
    expect(s.reason).toContain('특수권리');
    const s2 = scoreListing(listing(), danger, loc(), { ...DEFAULT_SCORE_CONFIG, excludeSpecialRights: false });
    expect(s2.reason ?? '').not.toContain('특수권리');
  });
});

describe('maxSafeBid', () => {
  it('시세 10억, 인수 0, 여유 10% → 9억', () => {
    expect(maxSafeBid(10 * 억, 0, 0.1)).toBe(9 * 억);
  });
  it('인수금액 차감', () => {
    expect(maxSafeBid(10 * 억, 2 * 억, 0.1)).toBe(7 * 억);
  });
  it('시세 없으면 null', () => {
    expect(maxSafeBid(null, 0)).toBeNull();
  });
  it('취득비용 반영 시 상한이 낮아짐(과다응찰 방지)', () => {
    // 목표 9억 = B×(1+0.046) + 고정비 500만 → B = (9억-500만)/1.046 ≈ 8.55억 < 9억
    const withCost = maxSafeBid(10 * 억, 0, 0.1, { taxRatePct: 4.6, fixedCosts: 5_000_000 })!;
    expect(withCost).toBeLessThan(9 * 억);
    expect(withCost).toBe(Math.round((9 * 억 - 5_000_000) / 1.046));
  });
  it('취득비용 반영 + 인수금액 동시 차감', () => {
    const v = maxSafeBid(10 * 억, 2 * 억, 0.1, { taxRatePct: 4.6, fixedCosts: 5_000_000 })!;
    expect(v).toBe(Math.round((9 * 억 - 2 * 억 - 5_000_000) / 1.046));
  });
});

it('기본 설정 sanity', () => {
  expect(DEFAULT_SCORE_CONFIG.allowedTypes).toContain('apartment');
});
