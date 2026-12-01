import { describe, it, expect } from 'vitest';
import { scoreClient, scoreBreakdown, DEFAULT_CONFIG } from './scoring.ts';
import { scoreListing } from '../../pipeline/select/score.ts';
import type { ListingItem } from './api.ts';
import type { LocationAnalysis, RightsAnalysisResult, ValuationBreakdown } from '../../shared/types.ts';

const 억 = 100_000_000;
// 감정가 3억·최저가 1.5억·AVM 하한 2.7억·취득세 1% → 최저가 순마진 약 44%(곡선 정점 부근)
const baseLocation = {
  market_price: 3 * 억, safety_margin: 0.5,
  acquisition_cost: { trueSafetyMargin: 0.2, acqTaxRatePct: 1, moveOutCost: 0, bondCost: 0 },
  report: { dangerCount: 0, headline: '', valuation: { avmLow: 2.7 * 억, dualAnchorConservativeValue: null } },
};
const mk = (over: Record<string, unknown> = {}): ListingItem => ({
  case_no: 'x', property_type: 'apartment', address: '서울시 강남구', min_bid_price: 1.5 * 억, appraisal_value: 3 * 억,
  inq_cnt: null, interest_cnt: null,
  rights: { risk_grade: 'clean', assumed_amount: 0 },
  location: baseLocation,
  ...over,
} as unknown as ListingItem);
const loc = (o: Record<string, unknown>) => ({ location: { ...baseLocation, ...o } });
const report = (o: Record<string, unknown>) => loc({ report: { ...baseLocation.report, ...o } });

describe('web scoreClient', () => {
  it('정점 부근 순마진·clean → 고득점·통과, 툴팁에 순마진→실익 낙찰', () => {
    const r = scoreClient(mk(), DEFAULT_CONFIG);
    expect(r.passed).toBe(true);
    expect(r.totalScore).toBeGreaterThanOrEqual(90);
    expect(r.floorMargin).toBeCloseTo(0.439, 3);
    expect(scoreBreakdown(r)).toMatch(/^최저가 순마진 44% → 실익 낙찰 5\d% · 권리 ×1 · 경쟁 – → 총점 \d+$/);
  });

  it('서버 scoreListing과 같은 입력이면 같은 총점', () => {
    const rights = { caseNo: 'x', riskGrade: 'caution', assumedAmount: 0, redFlags: [] } as unknown as RightsAnalysisResult;
    const location = {
      caseNo: 'x', marketPrice: 3 * 억, comps: [], safetyMargin: 0.5,
      valuation: { avmLow: 2.7 * 억, dualAnchorConservativeValue: null } as ValuationBreakdown,
      acquisitionCost: { bidPrice: 0, bidBasis: '', acqTax: 0, acqTaxRatePct: 1, moveOutCost: 0, bondCost: 0, assumedAmount: 0, etcCost: 0, totalCost: 0, trueSafetyMargin: 0.2, notes: [] },
      report: { dangerCount: 1 },
    } as unknown as LocationAnalysis;
    for (const minBid of [1 * 억, 1.5 * 억, 2.2 * 억]) {
      const server = scoreListing({ caseNo: 'x', propertyType: 'apartment', address: '서울', minBidPrice: minBid, appraisalValue: 3 * 억 }, rights, location);
      const client = scoreClient(mk({ min_bid_price: minBid, rights: { risk_grade: 'caution', assumed_amount: 0 }, ...report({ dangerCount: 1 }) }), DEFAULT_CONFIG);
      expect(client.totalScore).toBe(server.totalScore);
    }
  });

  it('모델 자동 반영: 확률이 곡선 자리에 들어가고(정점 0.55=100, 넘으면 100) 통과 여부는 그대로, 서버와 같은 총점', () => {
    const low = scoreClient(mk({ ml_good_probability: 0.11 }), DEFAULT_CONFIG);
    expect(low.rateSource).toBe('model');
    expect(low.marginScore).toBe(20);
    expect(low.totalScore).toBe(20);
    expect(low.passed).toBe(true);
    expect(scoreBreakdown(low)).toMatch(/^최저가 순마진 44% · 모델 실익 낙찰 확률 11% · /);
    expect(scoreClient(mk({ ml_good_probability: 0.8 }), DEFAULT_CONFIG).marginScore).toBe(100);
    expect(scoreClient(mk({ ml_good_probability: null }), DEFAULT_CONFIG).rateSource).toBe('curve');

    const rights = { caseNo: 'x', riskGrade: 'clean', assumedAmount: 0, redFlags: [] } as unknown as RightsAnalysisResult;
    const location = {
      caseNo: 'x', marketPrice: 3 * 억, comps: [], safetyMargin: 0.5,
      valuation: { avmLow: 2.7 * 억, dualAnchorConservativeValue: null } as ValuationBreakdown,
      acquisitionCost: { bidPrice: 0, bidBasis: '', acqTax: 0, acqTaxRatePct: 1, moveOutCost: 0, bondCost: 0, assumedAmount: 0, etcCost: 0, totalCost: 0, trueSafetyMargin: 0.2, notes: [] },
      report: { dangerCount: 0 },
    } as unknown as LocationAnalysis;
    const server = scoreListing({ caseNo: 'x', propertyType: 'apartment', address: '서울', minBidPrice: 1 * 억, appraisalValue: 3 * 억 }, rights, location, undefined, 0.33);
    const client = scoreClient(mk({ min_bid_price: 1 * 억, ml_good_probability: 0.33 }), DEFAULT_CONFIG);
    expect(server.totalScore).toBe(60);
    expect(client.totalScore).toBe(server.totalScore);
    expect(server.reason).toContain('모델 실익 낙찰 확률 33%');
  });

  it('위험항목 감점 −8/건, 최대 −30', () => {
    const base = scoreClient(mk(), DEFAULT_CONFIG).totalScore;
    expect(scoreClient(mk(report({ dangerCount: 2 })), DEFAULT_CONFIG).totalScore).toBe(base - 16);
    expect(scoreClient(mk(report({ dangerCount: 10 })), DEFAULT_CONFIG).totalScore).toBe(base - 30);
  });

  it('인수금액>0 → 권리 배수 0.5 이하 + requireCleanRights 탈락', () => {
    const r = scoreClient(mk({ rights: { risk_grade: 'clean', assumed_amount: 50_000_000 } }), DEFAULT_CONFIG);
    expect(r.rightsFactor).toBeLessThanOrEqual(0.5);
    expect(r.passed).toBe(false);
    expect(r.reasons.some((x) => x.includes('인수금액'))).toBe(true);
  });

  it('시세 미확보 + requireMarketPrice → 탈락', () => {
    const r = scoreClient(mk(loc({ safety_margin: null, acquisition_cost: null })), DEFAULT_CONFIG);
    expect(r.passed).toBe(false);
    expect(r.reasons).toContain('시세 미확보');
  });

  it('데이터 불완전 헤드라인 → 탈락', () => {
    const r = scoreClient(mk(report({ headline: '[데이터 불완전] 명세서 공개 전 수집' })), DEFAULT_CONFIG);
    expect(r.passed).toBe(false);
  });

  it('진짜마진 부족 → 사유에 "진짜마진" 표기(서버 label과 일치)', () => {
    const r = scoreClient(mk(loc({ safety_margin: 0.3, acquisition_cost: { ...baseLocation.acquisition_cost, trueSafetyMargin: 0.05 } })), DEFAULT_CONFIG);
    expect(r.passed).toBe(false);
    expect(r.reasons.some((x) => x.startsWith('진짜마진'))).toBe(true);
    expect(r.reasons.every((x) => !x.startsWith('안전마진'))).toBe(true);
  });

  it('진짜마진 없을 때 raw 안전마진 부족 → 사유에 "안전마진" 표기', () => {
    const r = scoreClient(mk(loc({ safety_margin: 0.05, acquisition_cost: null })), DEFAULT_CONFIG);
    expect(r.passed).toBe(false);
    expect(r.reasons.some((x) => x.startsWith('안전마진'))).toBe(true);
  });

  it('경쟁도: 신호 없으면 null, 기본 설정에선 총점 불변, 켜면 저경쟁이 높다', () => {
    expect(scoreClient(mk(), DEFAULT_CONFIG).competitionScore).toBeNull();
    const base = scoreClient(mk(), DEFAULT_CONFIG).totalScore;
    expect(scoreClient(mk({ inq_cnt: 80, interest_cnt: 10 }), DEFAULT_CONFIG).totalScore).toBe(base);
    const cfg = { ...DEFAULT_CONFIG, wCompetition: 0.2 };
    const low = scoreClient(mk({ inq_cnt: 0, interest_cnt: 0 }), cfg);
    const high = scoreClient(mk({ inq_cnt: 80, interest_cnt: 10 }), cfg);
    expect(low.competitionScore).toBe(100);
    expect(low.totalScore).toBeGreaterThan(high.totalScore);
  });

  it('특수권리(위험 red_flag) → excludeSpecialRights 기본 탈락', () => {
    const flagged = { rights: { risk_grade: 'caution', assumed_amount: 0, red_flags: [{ kind: 'yuchikwon', severity: 'danger', message: '유치권' }] } };
    expect(scoreClient(mk(flagged), DEFAULT_CONFIG).reasons).toContain('특수권리(위험)');
    expect(scoreClient(mk(flagged), { ...DEFAULT_CONFIG, excludeSpecialRights: false }).reasons).not.toContain('특수권리(위험)');
  });
});
