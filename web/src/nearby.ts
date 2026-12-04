/** 주변 낙찰 사례 요약 — 낙찰가율(낙찰가/감정가) 사분위와 기준 매물 감정가에 적용한 환산가. */
import { LIST_KIND_LABEL } from '../../shared/upcoming.ts';

export interface NearbyRatioInput { appraisal_value: number | null; sold_amount: number | null }

export interface NearbySummary {
  count: number; // 낙찰가율을 낼 수 있는 사례 수
  /** 사례 MIN_QUARTILE_CASES 건 미만이면 null — 한두 건으로 범위를 말하지 않는다. */
  quartiles: { p25: number; median: number; p75: number } | null;
  /** 기준 매물 감정가 × 사분위. 감정가를 모르거나 quartiles 가 없으면 null. */
  implied: { low: number; mid: number; high: number } | null;
}

export const MIN_QUARTILE_CASES = 4;
/** 지오코딩이 같은 건물·번지로 떨어진 것으로 보는 거리(m). */
export const SAME_SITE_M = 30;

/** 정렬된 배열의 선형 보간 분위수(Postgres percentile_cont 와 같은 정의). */
function quantile(sorted: number[], p: number): number {
  const pos = (sorted.length - 1) * p;
  const lo = Math.floor(pos);
  const hi = Math.ceil(pos);
  return sorted[lo]! + (sorted[hi]! - sorted[lo]!) * (pos - lo);
}

export function summarizeNearby(rows: NearbyRatioInput[], appraisal: number | null | undefined): NearbySummary {
  const ratios: number[] = [];
  for (const r of rows) {
    if (r.appraisal_value != null && r.appraisal_value > 0 && r.sold_amount != null && r.sold_amount > 0) {
      ratios.push(r.sold_amount / r.appraisal_value);
    }
  }
  ratios.sort((a, b) => a - b);
  if (ratios.length < MIN_QUARTILE_CASES) return { count: ratios.length, quartiles: null, implied: null };
  const quartiles = { p25: quantile(ratios, 0.25), median: quantile(ratios, 0.5), p75: quantile(ratios, 0.75) };
  const implied = appraisal != null && appraisal > 0
    ? { low: Math.round(appraisal * quartiles.p25), mid: Math.round(appraisal * quartiles.median), high: Math.round(appraisal * quartiles.p75) }
    : null;
  return { count: ratios.length, quartiles, implied };
}

export function distanceLabel(m: number): string {
  return m < 1000 ? `${m}m` : `${(m / 1000).toFixed(1)}km`;
}

/** 예정 사건 소재지 뒤에 붙이는 말 — " · 집합건물 · 목적물 3건". 모르는 목록 구분 코드는 적지 않는다. */
export function upcomingExtra(u: { list_kind: string; object_count: number }): string {
  const parts = [LIST_KIND_LABEL[u.list_kind] ?? '', u.object_count > 1 ? `목적물 ${u.object_count}건` : ''].filter(Boolean);
  return parts.length ? ` · ${parts.join(' · ')}` : '';
}
