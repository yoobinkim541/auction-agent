/**
 * 클라이언트 측 점수/통과 재계산 — 슬라이더로 기준을 바꾸면 서버 재실행 없이 즉시 재정렬.
 * 점수 산식은 서버와 같은 shared/listing-score.ts. 통과 조건은 웹 전용 필터(가격대·위험항목 수 등)가 더 있다.
 */
import type { ListingItem } from './api.ts';
import { computeListingScore } from '../../shared/listing-score.ts';

export interface ScoreConfig {
  minSafetyMargin: number; // 통과 최소 안전마진 (예 0.1)
  requireCleanRights: boolean; // 인수금액 0만 통과
  includeReviewRequired: boolean; // 검토필요도 통과에 포함
  allowedTypes: string[];
  regionKeywords: string[];
  priceMinEok: number; // 최저매각가 하한(억), 0=무제한
  priceMaxEok: number; // 최저매각가 상한(억), 0=무제한
  apprMinEok: number; // 감정가 하한(억), 0=무제한
  apprMaxEok: number; // 감정가 상한(억), 0=무제한
  minTrueSafetyMarginPct: number; // 진짜마진 하한(%), -99=무제한
  maxDangerCount: number; // 허용 위험항목 최대수, -1=무제한
  requireMarketPrice: boolean; // 시세 미확보 매물 제외
  wCompetition: number;        // 경쟁도 반영 비율(0~1). 조회·관심 낮을수록 가점. 신호 없으면 중립
  competitionMaxAt: number;    // 경쟁압력 만점기준(이 값 이상이면 경쟁점수 0). 압력=조회+관심×3
  excludeSpecialRights: boolean; // 특수권리(위험 red_flag) 하드 제외
}

export const DEFAULT_CONFIG: ScoreConfig = {
  minSafetyMargin: 0.1,
  requireCleanRights: true,
  includeReviewRequired: false,
  allowedTypes: ['apartment', 'villa', 'officetel'],
  regionKeywords: ['서울', '경기', '인천'],
  priceMinEok: 0,
  priceMaxEok: 0,
  apprMinEok: 0,
  apprMaxEok: 0,
  minTrueSafetyMarginPct: -99,
  maxDangerCount: -1,
  requireMarketPrice: true,
  wCompetition: 0,
  competitionMaxAt: 50,
  excludeSpecialRights: true,
};

export interface ClientScore {
  totalScore: number;
  /** 최저가에 샀을 때 보수가치 대비 순마진(산정 불가면 null) */
  floorMargin: number | null;
  /** 실익 낙찰 비율(0~1): 모델 자동 반영이 켜졌으면 모델 확률, 아니면 과거 같은 순마진 구간의 비율 */
  goodSaleRate: number;
  rateSource: 'model' | 'curve';
  marginScore: number;
  rightsFactor: number;
  competitionScore: number | null; // 경쟁도 점수(신호 없으면 null=중립)
  passed: boolean;
  reasons: string[];
}

/** 점수 구성 한 줄 설명(툴팁용) — 순마진·실익 낙찰(곡선 또는 모델)·권리·경쟁 분해. */
export function scoreBreakdown(sc: ClientScore): string {
  const margin = sc.floorMargin == null ? '최저가 순마진 –' : `최저가 순마진 ${(sc.floorMargin * 100).toFixed(0)}%`;
  const rate = `${(sc.goodSaleRate * 100).toFixed(0)}%`;
  const basis = sc.rateSource === 'model' ? `${margin} · 모델 실익 낙찰 확률 ${rate}` : sc.floorMargin == null ? margin : `${margin} → 실익 낙찰 ${rate}`;
  const comp = sc.competitionScore == null ? '경쟁 –' : `경쟁 ${sc.competitionScore}`;
  return `${basis} · 권리 ×${sc.rightsFactor} · ${comp} → 총점 ${sc.totalScore}`;
}

export function scoreClient(item: ListingItem, cfg: ScoreConfig): ClientScore {
  // 통과 기준: 진짜 안전마진(총취득비용 반영)이 있으면 우선 사용, 없으면 raw 안전마진 폴백
  const margin = item.location?.acquisition_cost?.trueSafetyMargin ?? item.location?.safety_margin ?? null;
  const grade = item.rights?.risk_grade ?? '';
  const assumed = item.rights?.assumed_amount ?? 0;
  const dangerCnt = item.location?.report?.dangerCount ?? 0;
  const valuation = item.location?.report?.valuation;
  const parts = computeListingScore({
    minBidPrice: item.min_bid_price,
    appraisalValue: item.appraisal_value,
    avmLow: valuation?.avmLow ?? null,
    conservativeValue: valuation?.dualAnchorConservativeValue ?? null,
    marketPrice: item.location?.market_price ?? null,
    cost: item.location?.acquisition_cost ?? null,
    assumedAmount: assumed,
    riskGrade: grade || null,
    inquiryCount: item.inq_cnt,
    interestCount: item.interest_cnt,
    zeroPiCandidate: Boolean(item.location?.income?.zeroPiCandidate && !item.location?.income?.estimated),
    dangerCount: dangerCnt,
    mlGoodProbability: item.ml_good_probability ?? null,
  }, cfg);

  const reasons: string[] = [];
  let passed = true;
  if (item.location?.report?.headline?.startsWith('[데이터 불완전]')) { passed = false; reasons.push('권리자료 없음'); }
  if (cfg.allowedTypes.length > 0 && !cfg.allowedTypes.includes(item.property_type)) { passed = false; reasons.push('물건종류 제외'); }
  if (cfg.regionKeywords.length && !cfg.regionKeywords.some((k) => item.address.includes(k))) { passed = false; reasons.push('관심지역 외'); }
  const minBid = item.min_bid_price ?? 0;
  if (cfg.priceMinEok > 0 && minBid < cfg.priceMinEok * 1e8) { passed = false; reasons.push(`최저가 ${(minBid / 1e8).toFixed(1)}억<${cfg.priceMinEok}억`); }
  if (cfg.priceMaxEok > 0 && minBid > cfg.priceMaxEok * 1e8) { passed = false; reasons.push(`최저가 ${(minBid / 1e8).toFixed(1)}억>${cfg.priceMaxEok}억`); }
  const appr = item.appraisal_value ?? 0;
  if (cfg.apprMinEok > 0 && appr < cfg.apprMinEok * 1e8) { passed = false; reasons.push(`감정가<${cfg.apprMinEok}억`); }
  if (cfg.apprMaxEok > 0 && appr > cfg.apprMaxEok * 1e8) { passed = false; reasons.push(`감정가>${cfg.apprMaxEok}억`); }
  if (cfg.requireCleanRights && assumed > 0) { passed = false; reasons.push(`인수금액 ${(assumed / 1e8).toFixed(1)}억`); }
  if (grade === 'review_required' && !cfg.includeReviewRequired) { passed = false; reasons.push('검토필요(특수권리)'); }
  if (cfg.excludeSpecialRights && (item.rights?.red_flags ?? []).some((f) => f.severity === 'danger')) { passed = false; reasons.push('특수권리(위험)'); }
  if (margin != null && margin < cfg.minSafetyMargin) {
    passed = false;
    const marginLabel = item.location?.acquisition_cost?.trueSafetyMargin != null ? '진짜마진' : '안전마진';
    reasons.push(`${marginLabel} ${(margin * 100).toFixed(0)}%<${(cfg.minSafetyMargin * 100).toFixed(0)}%`);
  }
  if (margin == null) {
    if (cfg.requireMarketPrice) { passed = false; reasons.push('시세 미확보'); }
    else reasons.push('시세 미확보(참고)');
  }
  const trueMgn = item.location?.acquisition_cost?.trueSafetyMargin ?? null;
  if (cfg.minTrueSafetyMarginPct > -99 && trueMgn != null && trueMgn * 100 < cfg.minTrueSafetyMarginPct) {
    passed = false; reasons.push(`진짜마진 ${(trueMgn * 100).toFixed(0)}%<${cfg.minTrueSafetyMarginPct}%`);
  }
  if (cfg.maxDangerCount >= 0 && dangerCnt > cfg.maxDangerCount) {
    passed = false; reasons.push(`위험항목 ${dangerCnt}건>${cfg.maxDangerCount}건`);
  }

  return {
    totalScore: parts.total, floorMargin: parts.floorMargin, goodSaleRate: parts.goodSaleRate, rateSource: parts.rateSource,
    marginScore: parts.marginScore, rightsFactor: parts.rightsFactor, competitionScore: parts.competitionScore,
    passed, reasons,
  };
}
