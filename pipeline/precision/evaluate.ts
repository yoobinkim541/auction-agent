export type PrecisionStatus = 'recommended' | 'conditional' | 'hold' | 'rejected';
export type PrecisionConfidence = 'high' | 'medium' | 'low';
export type PrecisionTrustStatus = 'trusted' | 'hold' | 'quarantined';
export type PrecisionMarketConfidence = 'high' | 'medium' | 'low';
export type PrecisionRiskGrade = 'clean' | 'caution' | 'risky' | 'review_required';

export interface PrecisionInput {
  trustStatus: PrecisionTrustStatus;
  appraisalValue: number | null;
  minBidPrice: number | null;
  marketPrice: number | null;
  marketConfidence: PrecisionMarketConfidence;
  comparablePrices: readonly number[];
  expectedBidPrice: number | null;
  maxSafeBid: number | null;
  assumedAmount: number;
  riskGrade: PrecisionRiskGrade;
  dangerFlagCount: number;
  occupantLabel: string;
  trueSafetyMargin: number | null;
  fixedCosts: number;
  targetMarginPct?: number;
  /**
   * EMPTY_REGISTRY(등기 미확보)로만 trustStatus가 hold인 물건에 한해 채워짐(pipeline/precision/persist.ts).
   * AI 1차 소견 — hasClue=true여도 hold를 conditional로만 완화할 뿐 recommended 승격은 절대 불가
   * (registryGapCoverable 참고). 다른 사유까지 겹친 hold에는 null로 전달돼 영향 없음.
   */
  registryOpinion?: { hasClue: boolean; requiredChecks: readonly string[] } | null;
  /**
   * 종합 보고서(decideRecommendation) 권고. 'avoid'(인수금액·위험 체크항목·검토필요·음수 진짜마진)는
   * 정밀 추천과 모순되므로 recommended 불가(rejected). null/undefined는 보고서 없음 — 판정 영향 없음.
   */
  reportRecommendation?: 'consider' | 'caution' | 'avoid' | null;
  /** AVM(avm-v3) 점 추정값 — 규칙 시세와 20% 초과 괴리 시 AVM_VALUE_DIVERGENCE 보류 게이트 */
  avmValue?: number | null;
  /** AVM(avm-v3) Conformal 10% 하한 — Dual-Anchor 보수적 가치 이중 방어 */
  avmValueLow?: number | null;
  /** 현재 급매 최저 호가 상한(있을 시 ×0.97 상한 캡) */
  askingPriceCap?: number | null;
}

export interface PrecisionEvaluation {
  status: PrecisionStatus;
  confidence: PrecisionConfidence;
  conservativeValue: number | null;
  recommendedBid: number | null;
  hardCapBid: number | null;
  reasonCodes: string[];
  strengths: string[];
  risks: string[];
  requiredChecks: string[];
  evaluatorVersion: 'precision-v3';
}

/** Live evaluation uses this when the caller does not pass a margin. There is no env override. */
export const EVALUATOR_DEFAULT_TARGET_MARGIN_PCT = 0.15;

const isPositive = (value: number | null): value is number => (
  value !== null && Number.isFinite(value) && value > 0
);

const isNonNegative = (value: number): boolean => Number.isFinite(value) && value >= 0;

const p25NearestRank = (prices: number[]): number => {
  const sorted = [...prices].sort((left, right) => left - right);
  return sorted[Math.ceil(sorted.length * 0.25) - 1] as number;
};

const result = (
  status: PrecisionStatus,
  confidence: PrecisionConfidence,
  conservativeValue: number | null,
  recommendedBid: number | null,
  hardCapBid: number | null,
  reasonCodes: string[],
  strengths: string[],
  risks: string[],
  requiredChecks: string[],
): PrecisionEvaluation => ({
  status,
  confidence,
  conservativeValue,
  recommendedBid,
  hardCapBid,
  reasonCodes,
  strengths,
  risks,
  requiredChecks,
  evaluatorVersion: 'precision-v3',
});

export const evaluatePrecision = (input: PrecisionInput): PrecisionEvaluation => {
  const targetMarginPct = input.targetMarginPct ?? EVALUATOR_DEFAULT_TARGET_MARGIN_PCT;
  const validAppraisalValue = isPositive(input.appraisalValue);
  const validMinBidPrice = isPositive(input.minBidPrice);
  const validMarketPrice = isPositive(input.marketPrice);
  const validExpectedBidPrice = isPositive(input.expectedBidPrice);
  const validMaxSafeBid = isPositive(input.maxSafeBid);
  const positivePriceEvidence = validAppraisalValue && validMinBidPrice && validMarketPrice;
  const validCosts = isNonNegative(input.fixedCosts) && isNonNegative(input.assumedAmount);
  const validControls = validExpectedBidPrice
    && validMaxSafeBid
    && Number.isFinite(targetMarginPct)
    && targetMarginPct >= 0
    && targetMarginPct < 1
    && isNonNegative(input.dangerFlagCount)
    && input.trueSafetyMargin !== null
    && Number.isFinite(input.trueSafetyMargin);
  const comparablePricesValid = input.comparablePrices.length > 0
    && input.comparablePrices.every(isPositive);
  const positiveComparables = comparablePricesValid ? [...input.comparablePrices] : [];
  // 비교사례 1건은 시세 신뢰도가 low 가 아닐 때(같은 건물 실거래)만 근거로 받고, 추천이 아니라 조건부로 둔다.
  const enoughComparables = positiveComparables.length >= 2
    || (positiveComparables.length === 1 && input.marketConfidence !== 'low');
  const validEvidence = positivePriceEvidence && validCosts && validControls && enoughComparables;
  const singleComparable = validEvidence && positiveComparables.length === 1;
  const sparseEvidence = positiveComparables.length < 3;
  const reasonCodes: string[] = [];
  const risks: string[] = [];
  const requiredChecks: string[] = [];
  const strengths: string[] = [];

  let conservativeValue: number | null = null;
  let hardCapBid: number | null = null;
  let recommendedBid: number | null = null;

  if (!positivePriceEvidence) reasonCodes.push('MISSING_OR_NON_POSITIVE_PRICE_EVIDENCE');
  if (!validAppraisalValue) {
    reasonCodes.push('MISSING_OR_NON_POSITIVE_APPRAISAL_VALUE');
    requiredChecks.push('감정가가 없거나 0 이하 또는 유효하지 않습니다. 감정가를 확인하세요.');
  }
  if (!validMarketPrice) {
    reasonCodes.push('MISSING_OR_NON_POSITIVE_MARKET_PRICE');
    requiredChecks.push('시장가격이 없거나 0 이하 또는 유효하지 않습니다. 시장가격을 확인하세요.');
  }
  if (!validMinBidPrice) {
    reasonCodes.push('MISSING_OR_NON_POSITIVE_MIN_BID_PRICE');
    requiredChecks.push('최저입찰가가 없거나 0 이하 또는 유효하지 않습니다. 최저입찰가를 확인하세요.');
  }
  if (!validCosts) reasonCodes.push('INVALID_COST_INPUT');
  if (!validExpectedBidPrice) {
    reasonCodes.push('MISSING_OR_NON_POSITIVE_EXPECTED_BID');
    requiredChecks.push('예상입찰가가 없거나 0 이하 또는 유효하지 않습니다. 예상입찰가를 확인하세요.');
  }
  if (!validMaxSafeBid) {
    reasonCodes.push('MISSING_OR_NON_POSITIVE_MAX_SAFE_BID');
    requiredChecks.push('안전최대입찰가가 없거나 0 이하 또는 유효하지 않습니다. 안전최대입찰가를 확인하세요.');
  }
  if (!Number.isFinite(targetMarginPct) || targetMarginPct < 0 || targetMarginPct >= 1) {
    reasonCodes.push('INVALID_TARGET_MARGIN');
  }
  if (!comparablePricesValid && input.comparablePrices.length > 0) {
    reasonCodes.push('INVALID_COMPARABLE_PRICE');
    requiredChecks.push('비교사례 가격에 0 이하 또는 유효하지 않은 값이 있습니다. 모든 비교사례 가격을 확인하세요.');
  } else if (positiveComparables.length === 0) reasonCodes.push('NO_VALID_COMPARABLE_PRICES');
  else if (!enoughComparables) reasonCodes.push('INSUFFICIENT_COMPARABLE_PRICES');

  if (positivePriceEvidence && positiveComparables.length > 0) {
    const comparableP25 = p25NearestRank(positiveComparables);
    conservativeValue = Math.min(input.marketPrice as number, comparableP25);
    // Dual-Anchor: AVM Conformal 하한 및 급매 최저 호가 캡이 있으면 보수적으로 더 낮은 쪽 채택
    if (isPositive(input.avmValueLow ?? null)) {
      conservativeValue = Math.min(conservativeValue, Math.round(input.avmValueLow as number));
    }
    if (isPositive(input.askingPriceCap ?? null)) {
      conservativeValue = Math.min(conservativeValue, Math.round((input.askingPriceCap as number) * 0.97));
    }
    const divergence = (Math.max(input.marketPrice as number, comparableP25)
      - Math.min(input.marketPrice as number, comparableP25)) / Math.min(input.marketPrice as number, comparableP25);
    if (divergence > 0.2) {
      reasonCodes.push('PRICE_BASIS_DIVERGENCE');
      risks.push('시장가와 비교사례 하위 25% 가격의 차이가 20%를 초과합니다.');
    }
    if (isPositive(input.avmValue ?? null)) {
      const avmDiv = Math.abs((input.avmValue as number) - (input.marketPrice as number)) / (input.marketPrice as number);
      if (avmDiv > 0.2) {
        reasonCodes.push('AVM_VALUE_DIVERGENCE');
        risks.push('규칙 시세와 AVM 추정가 괴리가 20%를 초과합니다.');
        requiredChecks.push('규칙 시세와 AVM 시세의 괴리 원인(비교군 오매칭·층수·연식)을 확인하세요.');
      }
    }
  }

  // 저신뢰 시세(동 전체·구 단위 비교군, 감정가와 크게 어긋나 낮춘 값)는 추천 근거로 쓰지 않는다.
  //   같은 건물 실거래와 견준 중앙 오차율이 동 전체 34~79%, 구 단위 55%였다(2026-11 백테스트).
  const lowConfidenceMarket = validMarketPrice && input.marketConfidence === 'low';
  if (lowConfidenceMarket) {
    reasonCodes.push('LOW_MARKET_CONFIDENCE');
    requiredChecks.push('시세 비교군이 동·구 단위이거나 감정가와 크게 어긋납니다. 같은 건물·같은 면적 실거래를 확인하세요.');
  }

  if (conservativeValue !== null && validMaxSafeBid && validCosts && Number.isFinite(targetMarginPct)) {
    const costCap = conservativeValue * (1 - targetMarginPct) - input.fixedCosts - input.assumedAmount;
    hardCapBid = Math.max(0, Math.floor(Math.min(input.maxSafeBid as number, costCap)));
    if (isPositive(input.minBidPrice)) {
      if ((input.minBidPrice as number) > hardCapBid) {
        reasonCodes.push('MIN_BID_ABOVE_HARD_CAP');
        risks.push('최저입찰가가 산출된 하드캡을 초과합니다.');
      }
      else if (validExpectedBidPrice) {
        recommendedBid = Math.min(hardCapBid, Math.max(input.minBidPrice as number, input.expectedBidPrice as number));
      }
    }
  }

  if (conservativeValue === null) {
    requiredChecks.push('보수적 가치 산출에 필요한 감정가·시장가격·비교사례 근거를 확인하세요.');
  }
  if (hardCapBid === null) {
    requiredChecks.push('비용 상한 산출에 필요한 보수적 가치·안전최대입찰가·비용을 확인하세요.');
  }

  if (input.assumedAmount > 0) {
    reasonCodes.push('ASSUMED_AMOUNT_PRESENT');
    risks.push('인수금액이 있어 경제적 하드 게이트를 통과하지 못합니다.');
  }
  if (input.dangerFlagCount > 0) {
    reasonCodes.push('DANGER_FLAGS_PRESENT');
    risks.push('위험 플래그가 존재합니다.');
  }
  if (input.riskGrade === 'risky') {
    reasonCodes.push('RISK_GRADE_RISKY');
    risks.push('권리 위험등급이 위험입니다.');
  }
  if (input.trueSafetyMargin !== null && Number.isFinite(input.trueSafetyMargin)
    && input.trueSafetyMargin < targetMarginPct) {
    reasonCodes.push('MARGIN_BELOW_TARGET');
    risks.push('안전마진이 목표 마진보다 낮습니다.');
  }

  const reportAvoid = input.reportRecommendation === 'avoid';
  if (reportAvoid) {
    reasonCodes.push('REPORT_RECOMMENDATION_AVOID');
    risks.push('종합 보고서가 신중·회피로 판정했습니다.');
  }

  const hardReject = input.assumedAmount > 0
    || input.dangerFlagCount > 0
    || reportAvoid
    || input.riskGrade === 'risky'
    || (Number.isFinite(input.trueSafetyMargin) && input.trueSafetyMargin !== null && input.trueSafetyMargin < targetMarginPct)
    || (hardCapBid !== null && isPositive(input.minBidPrice) && input.minBidPrice > hardCapBid);
  const unresolvedTrust = input.trustStatus !== 'trusted';
  const reviewRequired = input.riskGrade === 'review_required';
  const unresolvedEvidence = !validEvidence
    || reasonCodes.includes('PRICE_BASIS_DIVERGENCE')
    || reasonCodes.includes('AVM_VALUE_DIVERGENCE')
    || lowConfidenceMarket;
  const unknownOccupancy = input.occupantLabel.includes('미상');
  const caution = input.riskGrade === 'caution';
  // 등기 미확보(EMPTY_REGISTRY)가 유일한 신뢰 실패 사유이고 AI 1차 소견이 단서를 찾았을 때만
  // trust hold를 conditional로 완화한다. trustStatus==='hold'로만 한정(quarantined는 데이터
  // 무결성 문제라 성격이 다름 — persist.ts 게이팅상 실제로 겹치지 않지만 방어적으로 명시).
  // 다른 사유가 섞여있으면 registryOpinion이 null로 전달돼 여기 영향 없음(정상 hold 유지)
  // — recommended 승격 경로는 아예 없음(위 status enum 참고).
  const registryGapCoverable = input.trustStatus === 'hold' && input.registryOpinion?.hasClue === true;

  let status: PrecisionStatus;
  if (hardReject) status = 'rejected';
  else if ((unresolvedTrust && !registryGapCoverable) || reviewRequired || unresolvedEvidence) status = 'hold';
  else if (unknownOccupancy || caution || registryGapCoverable || singleComparable) status = 'conditional';
  else status = 'recommended';

  if (status === 'recommended') {
    strengths.push('보수적 가치와 가격 근거가 일치합니다.');
    strengths.push('목표 마진과 하드캡을 반영한 입찰가입니다.');
  }
  if (unresolvedTrust) {
    reasonCodes.push('TRUST_STATUS_UNRESOLVED');
    requiredChecks.push('목록 신뢰성 상태와 원천 자료를 재검토하세요.');
  }
  if (registryGapCoverable) {
    reasonCodes.push('REGISTRY_AI_OPINION_UNCONFIRMED');
    requiredChecks.push(...(input.registryOpinion?.requiredChecks ?? []));
  }
  if (reviewRequired) {
    reasonCodes.push('RIGHTS_REVIEW_REQUIRED');
    requiredChecks.push('권리분석 검토 필요 항목을 사람에게 확인받으세요.');
  }
  if (unknownOccupancy) {
    reasonCodes.push('OCCUPANCY_UNKNOWN');
    requiredChecks.push('점유자 실거주 여부와 명도 가능성을 현장 확인하세요.');
  }
  if (caution) {
    reasonCodes.push('RISK_GRADE_CAUTION');
    requiredChecks.push('주의 등급의 권리·현장 리스크를 추가 확인하세요.');
  }
  if (singleComparable) reasonCodes.push('SINGLE_COMPARABLE');
  if (sparseEvidence && validEvidence) {
    risks.push('비교사례가 성긴 가격 근거입니다.');
    requiredChecks.push('독립적인 추가 비교사례를 확인하세요.');
  }
  if (status !== 'recommended' && risks.length === 0 && requiredChecks.length === 0) {
    requiredChecks.push('추천 조건을 충족하지 못한 사유와 원천 자료를 확인하세요.');
  }

  const confidence: PrecisionConfidence = status === 'hold' || status === 'conditional' || status === 'rejected'
    ? 'low'
    : input.marketConfidence === 'high' && positiveComparables.length >= 3 ? 'high' : 'medium';

  return result(status, confidence, conservativeValue, recommendedBid, hardCapBid, reasonCodes, strengths, risks, requiredChecks);
};
