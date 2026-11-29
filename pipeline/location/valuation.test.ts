import { describe, it, expect } from 'vitest';
import type { Comparable } from '../../shared/types.ts';
import {
  parseUnitFloor, floorAdjustmentPct, weightedMedian, timeWeightedMarketEstimate,
  computeIncomeFloorValue, computeLandResidualFloor, computeLiquidityProfile, buildValuationBreakdown,
} from './valuation.ts';

describe('parseUnitFloor & floorAdjustmentPct', () => {
  it('지층·반지하를 감지해 -18% 할인한다', () => {
    const f = parseUnitFloor('서울 관악구 신림동 123 지하층 비01호');
    expect(f.isBasement).toBe(true);
    expect(floorAdjustmentPct(f, 'villa')).toBe(-0.18);
  });

  it('호수(101호, 1502호)에서 층수와 탑층을 추론한다', () => {
    const first = parseUnitFloor('서울 강남구 역삼동 101호', { floorsAbove: 15 });
    expect(first.floor).toBe(1);
    expect(floorAdjustmentPct(first, 'apartment')).toBe(-0.06);
    expect(floorAdjustmentPct(first, 'commercial')).toBe(0.08);

    const top = parseUnitFloor('서울 강남구 역삼동 1502호', { floorsAbove: 15 });
    expect(top.isTopFloor).toBe(true);
    expect(floorAdjustmentPct(top, 'apartment')).toBe(-0.03);
  });
});

describe('weightedMedian & timeWeightedMarketEstimate', () => {
  it('최근 거래에 더 큰 가중치를 부여해 시간 감쇠 시세를 산출한다', () => {
    const comps: Comparable[] = [
      { areaM2: 84, dealAmount: 500_000_000, dealDate: '2025-01-10' },
      { areaM2: 84, dealAmount: 500_000_000, dealDate: '2025-02-10' },
      { areaM2: 84, dealAmount: 650_000_000, dealDate: '2025-11-20' },
    ];
    const tw = timeWeightedMarketEstimate(comps, 84, '2025-11-29', 90);
    expect(tw).toBe(650_000_000);
  });

  it('빈 입력은 null', () => {
    expect(weightedMedian([])).toBeNull();
    expect(timeWeightedMarketEstimate([], 84)).toBeNull();
  });
});

describe('수익·토지 바닥가치 및 환금성', () => {
  it('실거래 월세 기반 수익환원 바닥가치를 계산한다', () => {
    const v = computeIncomeFloorValue('officetel', {
      jeonseDeposit: null, monthlyDeposit: 10_000_000, monthlyRent: 800_000, n: 5, nJeonse: 0, nMonthly: 5, basis: '실거래',
    });
    expect(v).not.toBeNull();
    expect(v!).toBeGreaterThan(150_000_000);
  });

  it('추정 임대시세(estimated=true)에서는 바닥가치를 내지 않는다', () => {
    expect(computeIncomeFloorValue('villa', {
      jeonseDeposit: 200_000_000, monthlyDeposit: null, monthlyRent: null, n: 0, nJeonse: 0, nMonthly: 0, basis: '추정', estimated: true,
    })).toBeNull();
  });

  it('개별공시지가 × 추정 대지지분으로 토지 바닥가치를 계산한다', () => {
    const land = computeLandResidualFloor(5_000_000, 60, 'villa');
    expect(land).toBe(148_500_000);
  });

  it('거래 빈도 기반 환금성 등급과 급매 할인율을 차등 부여한다', () => {
    expect(computeLiquidityProfile('apartment', 12, { households: 800 })).toEqual({ grade: 'high', haircutPct: 0.02 });
    expect(computeLiquidityProfile('villa', 2)).toEqual({ grade: 'low', haircutPct: 0.095 });
  });
});

describe('buildValuationBreakdown (듀얼 앵커)', () => {
  it('AVM 하한·급매 호가캡·층수보정 규칙가 중 최솟값을 보수적 듀얼 앵커로 채택한다', () => {
    const res = buildValuationBreakdown({
      propertyType: 'apartment',
      address: '서울 송파구 잠실동 101호',
      areaM2: 84,
      ruleMarketPrice: 1_000_000_000,
      comps: [
        { areaM2: 84, dealAmount: 1_000_000_000, dealDate: '2026-10-01' },
        { areaM2: 84, dealAmount: 980_000_000, dealDate: '2026-11-01' },
      ],
      avm: { value: 950_000_000, valueLow: 870_000_000, valueHigh: 1_030_000_000, basis: 'building_area' },
      askingPriceCap: 920_000_000,
      refDateIso: '2026-11-29',
    });
    // 1층 -6% -> 940M / timeWeighted ~921M / askingCap*0.97 = 892.4M / avmLow = 870M -> min = 870M
    expect(res.dualAnchorConservativeValue).toBe(870_000_000);
    expect(res.floorAdjustmentPct).toBe(-0.06);
  });
});
