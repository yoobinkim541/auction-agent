import { describe, expect, it } from 'vitest';
import { evaluatePrecision, type PrecisionInput } from './evaluate.js';

const precisionInput = (overrides: Partial<PrecisionInput> = {}): PrecisionInput => ({
  trustStatus: 'trusted',
  appraisalValue: 200_000_000,
  minBidPrice: 100_000_000,
  marketPrice: 200_000_000,
  marketConfidence: 'high',
  comparablePrices: [190_000_000, 200_000_000, 210_000_000, 220_000_000],
  expectedBidPrice: 120_000_000,
  maxSafeBid: 150_000_000,
  assumedAmount: 0,
  riskGrade: 'clean',
  dangerFlagCount: 0,
  occupantLabel: '소유자 점유',
  trueSafetyMargin: 0.25,
  fixedCosts: 10_000_000,
  ...overrides,
});

describe('evaluatePrecision', () => {
  it.each([
    ['safe', {}, 'recommended'],
    ['trust hold', { trustStatus: 'hold' }, 'hold'],
    ['trust quarantine', { trustStatus: 'quarantined' }, 'hold'],
    ['assumed amount', { assumedAmount: 10_000_000 }, 'rejected'],
    ['danger flags', { dangerFlagCount: 1 }, 'rejected'],
    ['risky grade', { riskGrade: 'risky' }, 'rejected'],
    ['below target margin', { trueSafetyMargin: 0.1 }, 'rejected'],
    ['min bid above cap', { minBidPrice: 150_000_001 }, 'rejected'],
    ['review required grade', { riskGrade: 'review_required' }, 'hold'],
    ['unknown occupancy', { occupantLabel: '점유관계 미상' }, 'conditional'],
    ['caution grade', { riskGrade: 'caution' }, 'conditional'],
    ['no comparables', { comparablePrices: [] }, 'hold'],
    // EMPTY_REGISTRY 전용 AI 1차 소견(pipeline/legal/registry-opinion.ts) — hold를 conditional로만 완화.
    ['trust hold, no registry opinion', { trustStatus: 'hold', registryOpinion: null }, 'hold'],
    ['trust hold, registry opinion without clue', { trustStatus: 'hold', registryOpinion: { hasClue: false, requiredChecks: [] } }, 'hold'],
    ['trust hold, registry opinion has clue', { trustStatus: 'hold', registryOpinion: { hasClue: true, requiredChecks: ['등기부 직접 열람 필요'] } }, 'conditional'],
  ] as const)('%s has status %s', (_, overrides, status) => {
    expect(evaluatePrecision(precisionInput(overrides)).status).toBe(status);
  });

  it('quarantined(데이터 무결성 문제)는 등기 AI 소견이 있어도 완화하지 않는다', () => {
    // EMPTY_REGISTRY 단독일 때 persist.ts가 채우는 값은 trustStatus='hold'뿐이라 실제로 겹치지
    // 않지만, 평가함수 자체도 quarantined는 hold로만 한정된 완화 경로를 타지 않게 방어적으로 확인.
    const result = evaluatePrecision(precisionInput({
      trustStatus: 'quarantined', registryOpinion: { hasClue: true, requiredChecks: ['등기부 직접 열람 필요'] },
    }));
    expect(result.status).toBe('hold');
  });

  it('등기 AI 소견은 recommended로 절대 승격시키지 않는다(다른 조건이 전부 완벽해도 conditional 상한)', () => {
    const result = evaluatePrecision(precisionInput({
      trustStatus: 'hold', registryOpinion: { hasClue: true, requiredChecks: ['등기부 직접 열람 필요'] },
    }));
    expect(result.status).toBe('conditional');
    expect(result.status).not.toBe('recommended');
    expect(result.reasonCodes).toContain('REGISTRY_AI_OPINION_UNCONFIRMED');
    expect(result.requiredChecks).toContain('등기부 직접 열람 필요');
  });

  it('uses nearest-rank p25 and the conservative price basis', () => {
    const result = evaluatePrecision(precisionInput({
      marketPrice: 250_000_000,
      comparablePrices: [300_000_000, 100_000_000, 200_000_000, 400_000_000],
    }));

    expect(result.conservativeValue).toBe(100_000_000);
  });

  it.each([
    [240_000_000, 'recommended'],
    [240_000_001, 'hold'],
  ] as const)('holds only when price basis divergence exceeds 20%% (%d)', (marketPrice, status) => {
    expect(evaluatePrecision(precisionInput({ marketPrice, comparablePrices: [200_000_000, 200_000_000] })).status).toBe(status);
  });

  it('caps bids by the cost cap and never recommends below the minimum bid', () => {
    const capped = evaluatePrecision(precisionInput({
      marketPrice: 200_000_000,
      comparablePrices: [200_000_000, 200_000_000, 200_000_000],
      maxSafeBid: 180_000_000,
      fixedCosts: 20_000_000,
      expectedBidPrice: 170_000_000,
    }));
    expect(capped.hardCapBid).toBe(150_000_000);
    expect(capped.recommendedBid).toBe(150_000_000);

    const minimum = evaluatePrecision(precisionInput({ expectedBidPrice: 80_000_000 }));
    expect(minimum.recommendedBid).toBe(100_000_000);
  });

  it.each([
    ['appraisalValue', { appraisalValue: null }],
    ['marketPrice', { marketPrice: 0 }],
    ['expectedBidPrice', { expectedBidPrice: null }],
    ['maxSafeBid', { maxSafeBid: null }],
    ['comparable price', { comparablePrices: [0, -1] }],
    ['one low-confidence comparable', { comparablePrices: [200_000_000], marketConfidence: 'low' }],
  ] as const)('holds for missing or non-positive %s evidence', (_, overrides) => {
    expect(evaluatePrecision(precisionInput(overrides)).status).toBe('hold');
  });

  it('holds when the market price itself is low-confidence, even with plenty of comparables', () => {
    const evaluation = evaluatePrecision(precisionInput({ marketConfidence: 'low' }));
    expect(evaluation.status).toBe('hold');
    expect(evaluation.reasonCodes).toContain('LOW_MARKET_CONFIDENCE');
    expect(evaluatePrecision(precisionInput({ marketConfidence: 'medium' })).status).toBe('recommended');
  });

  it.each([
    ['mixed comparable prices', [200_000_000, 0]],
    ['infinite comparable price', [200_000_000, Infinity]],
    ['NaN comparable price', [200_000_000, NaN]],
  ] as const)('never recommends with %s', (_, comparablePrices) => {
    const evaluation = evaluatePrecision(precisionInput({ comparablePrices }));
    expect(evaluation.status).toBe('hold');
    expect(evaluation.reasonCodes).toContain('INVALID_COMPARABLE_PRICE');
    expect(evaluation.recommendedBid).toBeNull();
    expect(`${evaluation.risks.join(' ')} ${evaluation.requiredChecks.join(' ')}`).toMatch(/[가-힣]/);
  });

  it.each([
    ['market', { marketPrice: null }],
    ['minimum bid', { minBidPrice: 0 }],
    ['expected bid', { expectedBidPrice: NaN }],
    ['maximum safe bid', { maxSafeBid: Infinity }],
    ['comparable', { comparablePrices: [200_000_000, -1] }],
  ] as const)('explains %s price holds in Korean', (_, overrides) => {
    const evaluation = evaluatePrecision(precisionInput(overrides));
    expect(evaluation.status).toBe('hold');
    expect(`${evaluation.risks.join(' ')} ${evaluation.requiredChecks.join(' ')}`).toMatch(/[가-힣]/);
    expect(evaluation.status).not.toBe('recommended');
  });

  it('keeps a single comparable conditional — usable evidence, never an outright recommendation', () => {
    const evaluation = evaluatePrecision(precisionInput({ comparablePrices: [200_000_000], marketConfidence: 'medium' }));
    expect(evaluation.status).toBe('conditional');
    expect(evaluation.reasonCodes).toContain('SINGLE_COMPARABLE');
    expect(evaluatePrecision(precisionInput({ comparablePrices: [200_000_000, 200_000_000], marketConfidence: 'medium' })).status).toBe('recommended');
  });

  it('종합 보고서가 신중·회피(avoid)이면 다른 조건이 완벽해도 rejected로 추천하지 않는다', () => {
    const evaluation = evaluatePrecision(precisionInput({ reportRecommendation: 'avoid' }));
    expect(evaluation.status).toBe('rejected');
    expect(evaluation.reasonCodes).toContain('REPORT_RECOMMENDATION_AVOID');
    expect(evaluation.risks.some((risk) => risk.includes('종합 보고서'))).toBe(true);
  });

  it.each(['consider', 'caution', null, undefined] as const)(
    '종합 보고서 권고가 %s이면 추천 판정에 영향을 주지 않는다',
    (reportRecommendation) => {
      const evaluation = evaluatePrecision(precisionInput({ reportRecommendation }));
      expect(evaluation.status).toBe('recommended');
      expect(evaluation.reasonCodes).not.toContain('REPORT_RECOMMENDATION_AVOID');
    },
  );

  it('reports deterministic output metadata and confidence', () => {
    const result = evaluatePrecision(precisionInput());
    expect(result).toMatchObject({
      confidence: 'high',
      evaluatorVersion: 'precision-v3',
      strengths: expect.any(Array),
      risks: expect.any(Array),
      requiredChecks: expect.any(Array),
    });
    expect(result.reasonCodes).toEqual([]);
    expect(evaluatePrecision(precisionInput())).toEqual(result);
  });

  it('Dual-Anchor: AVM Conformal 하한과 급매 호가 캡을 보수적 가치에 이중 방어 적용한다', () => {
    const withAvm = evaluatePrecision(precisionInput({
      marketPrice: 200_000_000,
      comparablePrices: [200_000_000, 200_000_000, 200_000_000],
      avmValue: 195_000_000,
      avmValueLow: 170_000_000,
    }));
    expect(withAvm.conservativeValue).toBe(170_000_000);
    expect(withAvm.status).toBe('recommended');

    const withAsking = evaluatePrecision(precisionInput({
      marketPrice: 200_000_000,
      comparablePrices: [200_000_000, 200_000_000, 200_000_000],
      askingPriceCap: 160_000_000, // * 0.97 = 155,200,000
    }));
    expect(withAsking.conservativeValue).toBe(155_200_000);
  });

  it('규칙 시세와 AVM 추정가 괴리가 20%를 초과하면 AVM_VALUE_DIVERGENCE로 hold 처리한다', () => {
    const diverged = evaluatePrecision(precisionInput({
      marketPrice: 200_000_000,
      avmValue: 150_000_000, // 25% 괴리
      avmValueLow: 140_000_000,
    }));
    expect(diverged.status).toBe('hold');
    expect(diverged.reasonCodes).toContain('AVM_VALUE_DIVERGENCE');
  });
});
