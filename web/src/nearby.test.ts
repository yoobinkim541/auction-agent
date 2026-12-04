import { describe, it, expect } from 'vitest';
import { distanceLabel, summarizeNearby, upcomingExtra } from './nearby.ts';

const sale = (ratio: number, appraisal = 100_000_000) => ({ appraisal_value: appraisal, sold_amount: appraisal * ratio });

describe('summarizeNearby', () => {
  it('사분위는 선형 보간 — 0.6·0.7·0.8·0.9 → 67.5% / 75% / 82.5%', () => {
    const s = summarizeNearby([sale(0.9), sale(0.6), sale(0.8), sale(0.7)], 200_000_000);
    expect(s.count).toBe(4);
    expect(s.quartiles!.p25).toBeCloseTo(0.675, 10);
    expect(s.quartiles!.median).toBeCloseTo(0.75, 10);
    expect(s.quartiles!.p75).toBeCloseTo(0.825, 10);
    expect(s.implied).toEqual({ low: 135_000_000, mid: 150_000_000, high: 165_000_000 });
  });

  it('4건 미만이면 건수만 내고 범위·환산가는 내지 않는다', () => {
    const s = summarizeNearby([sale(0.7), sale(0.8), sale(0.9)], 200_000_000);
    expect(s).toEqual({ count: 3, quartiles: null, implied: null });
  });

  it('감정가·낙찰가가 없거나 0인 행은 표본에서 뺀다', () => {
    const rows = [sale(0.7), sale(0.8), sale(0.9), { appraisal_value: 0, sold_amount: 1 }, { appraisal_value: null, sold_amount: 1 }, { appraisal_value: 1, sold_amount: null }];
    expect(summarizeNearby(rows, 1).count).toBe(3);
  });

  it('기준 매물 감정가를 모르면 낙찰가율만 낸다', () => {
    const s = summarizeNearby([sale(0.6), sale(0.7), sale(0.8), sale(0.9)], null);
    expect(s.quartiles).not.toBeNull();
    expect(s.implied).toBeNull();
  });
});

describe('distanceLabel', () => {
  it('1km 미만은 m, 이상은 km 소수 1자리', () => {
    expect(distanceLabel(0)).toBe('0m');
    expect(distanceLabel(999)).toBe('999m');
    expect(distanceLabel(1000)).toBe('1.0km');
    expect(distanceLabel(2540)).toBe('2.5km');
  });
});

describe('web/src/nearby — 예정 사건 덧말', () => {
  it('목록 구분과 목적물 수를 붙이고, 모르는 코드·1건은 적지 않는다', () => {
    expect(upcomingExtra({ list_kind: '03', object_count: 1 })).toBe(' · 집합건물');
    expect(upcomingExtra({ list_kind: '01', object_count: 3 })).toBe(' · 토지 · 목적물 3건');
    expect(upcomingExtra({ list_kind: '02', object_count: 1 })).toBe(' · 건물');
    expect(upcomingExtra({ list_kind: '77', object_count: 2 })).toBe(' · 목적물 2건');
    expect(upcomingExtra({ list_kind: '', object_count: 1 })).toBe('');
  });
});
