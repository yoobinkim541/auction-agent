/**
 * 매물 선별/점수화.
 * 통과 여부는 사용자 조건(지역·종류·인수금액·특수권리·최소 마진)으로, 점수는 shared/listing-score.ts의
 * 실익 낙찰 곡선(최저가 순마진 → 과거 실익 낙찰 비율)으로 매긴다. 좋은 매물 모델 자동 반영이 켜지면
 * 곡선 자리에 모델 확률이 들어간다(통과 여부는 그대로).
 */
import type { RightsAnalysisResult, LocationAnalysis, Score, Listing } from '../../shared/types.ts';
import { computeListingScore } from '../../shared/listing-score.ts';

export interface ScoreConfig {
  /** 통과 최소 안전마진 */
  minSafetyMargin: number;
  /** 허용 물건종류 */
  allowedTypes: string[];
  /** 관심 지역 키워드(주소 포함 매칭) */
  regionKeywords: string[];
  /** 인수금액 0만 통과시킬지 */
  requireCleanRights: boolean;
  /** 경쟁도 반영 비율(조회·관심 낮을수록 가점). 신호 없으면 중립. 실익 낙찰 라벨에선 이득이 없어 기본 0 */
  wCompetition: number;
  /** 경쟁압력 만점기준(이 값 이상이면 경쟁점수 0). 압력=조회+관심×3 */
  competitionMaxAt: number;
  /** 특수권리(위험 red_flag) 하드 제외 */
  excludeSpecialRights: boolean;
}

export const DEFAULT_SCORE_CONFIG: ScoreConfig = {
  minSafetyMargin: 0.1,
  allowedTypes: ['apartment', 'villa', 'officetel'],
  regionKeywords: ['서울', '경기', '인천'],
  requireCleanRights: true,
  wCompetition: 0,
  competitionMaxAt: 50,
  excludeSpecialRights: true,
};

export type ScoredListing = Pick<
  Listing,
  'caseNo' | 'propertyType' | 'address' | 'minBidPrice' | 'appraisalValue' | 'inquiryCount' | 'interestCount'
>;

export function scoreListing(
  listing: ScoredListing,
  rights: RightsAnalysisResult,
  loc: LocationAnalysis,
  cfg: ScoreConfig = DEFAULT_SCORE_CONFIG,
  /** gm_ml_good_listing_probability — 자동 반영이 꺼져 있거나 확률이 없으면 null */
  mlGoodProbability: number | null = null,
): Score {
  // 통과 기준은 trueSafetyMargin(취득비용·예상낙찰가 반영)을 우선, 없으면 raw safetyMargin
  const trueSM = loc.acquisitionCost?.trueSafetyMargin ?? null;
  const effectiveMargin = trueSM !== null ? trueSM : loc.safetyMargin;

  const parts = computeListingScore({
    minBidPrice: listing.minBidPrice,
    appraisalValue: listing.appraisalValue,
    avmLow: loc.valuation?.avmLow ?? null,
    conservativeValue: loc.valuation?.dualAnchorConservativeValue ?? null,
    marketPrice: loc.marketPrice,
    cost: loc.acquisitionCost ?? null,
    assumedAmount: rights.assumedAmount,
    riskGrade: rights.riskGrade,
    inquiryCount: listing.inquiryCount ?? null,
    interestCount: listing.interestCount ?? null,
    zeroPiCandidate: Boolean(loc.income?.zeroPiCandidate && !loc.income?.estimated),
    dangerCount: loc.report?.dangerCount ?? 0,
    mlGoodProbability,
  }, cfg);

  const reasons: string[] = [];
  let passed = true;

  if (cfg.allowedTypes.length > 0 && !cfg.allowedTypes.includes(listing.propertyType)) {
    passed = false;
    reasons.push(`물건종류(${listing.propertyType}) 제외`);
  }
  if (cfg.regionKeywords.length && !cfg.regionKeywords.some((k) => listing.address.includes(k))) {
    passed = false;
    reasons.push('관심 지역 외');
  }
  if (cfg.requireCleanRights && rights.assumedAmount > 0) {
    passed = false;
    reasons.push(`인수금액 ${rights.assumedAmount.toLocaleString('ko-KR')}원`);
  }
  if (rights.riskGrade === 'review_required') {
    passed = false;
    reasons.push('사람 검토 필요(특수권리)');
  }
  if (cfg.excludeSpecialRights && rights.redFlags.some((f) => f.severity === 'danger')) {
    passed = false;
    reasons.push('특수권리(위험) 제외');
  }
  if (effectiveMargin !== null && effectiveMargin < cfg.minSafetyMargin) {
    passed = false;
    const label = trueSM !== null ? '진짜안전마진' : '안전마진';
    reasons.push(`${label} ${(effectiveMargin * 100).toFixed(1)}% < 최소 ${(cfg.minSafetyMargin * 100).toFixed(0)}%`);
  }
  if (effectiveMargin === null) {
    passed = false;
    reasons.push('시세 미확보 — 안전마진 산정 불가');
  }

  const marginText = parts.floorMargin === null ? null : `최저가 순마진 ${(parts.floorMargin * 100).toFixed(0)}%`;
  const rateText = `${(parts.goodSaleRate * 100).toFixed(0)}%`;
  const basis = parts.rateSource === 'model'
    ? `${marginText ? `${marginText} · ` : ''}모델 실익 낙찰 확률 ${rateText}`
    : marginText ? `${marginText} → 실익 낙찰 ${rateText}` : '최저가 순마진 산정 불가';
  return {
    caseNo: listing.caseNo,
    safetyMarginScore: parts.marginScore,
    cleanRightsScore: Math.round(parts.rightsFactor * 100),
    totalScore: parts.total,
    passedFilter: passed,
    reason: passed
      ? `통과 (${basis}, 권리 ×${parts.rightsFactor}${parts.zeroPiBonus ? ', 무피+5' : ''}${parts.dangerPenalty ? `, 위험 −${parts.dangerPenalty}` : ''})`
      : reasons.join('; '),
  };
}

/**
 * 최대 안전 입찰가 — 이 값 이하로 낙찰하면 취득비용까지 포함해도 목표 마진(marginPct)이 남는 상한.
 *   총취득비용 = 입찰가 + 취득세(입찰가×세율) + 명도비 + 채권 + 인수금액 이므로,
 *   시세×(1−마진) = B×(1+세율) + 고정비 + 인수금액 을 B에 대해 푼다.
 *   costs 미제공 시(이전 호출부 호환) 취득세·부대비 무시한 종전 근사식.
 */
export function maxSafeBid(
  marketPrice: number | null, assumedAmount: number, marginPct = 0.1,
  costs?: { taxRatePct: number; fixedCosts: number },
): number | null {
  if (marketPrice === null) return null;
  const target = marketPrice * (1 - marginPct) - assumedAmount;
  if (!costs) return Math.max(0, Math.round(target));
  const bid = (target - costs.fixedCosts) / (1 + costs.taxRatePct / 100);
  return Math.max(0, Math.round(bid));
}
