/**
 * 매물 점수 산식 — 서버(pipeline/select/score.ts)와 웹(web/src/scoring.ts)이 함께 쓴다.
 *
 * 점수는 "이 물건이 실제로 낙찰되고, 낙찰자에게 보수 시세 대비 세후 순마진 10% 이상이 남는가"
 * (`npm run ml:eval`의 net-margin-v1 라벨)를 가르도록 맞췄다. 핵심 입력은 최저가에 샀을 때의 순마진:
 *
 *   floorMargin = (보수가치 − 최저가 − 취득세 − 명도비 − 채권 − 인수금액) / 보수가치
 *   보수가치    = min(AVM 80% 구간 하한, 감정가)   ← 라벨과 같은 값. AVM이 없으면 듀얼앵커 보수가치, 그다음 시세.
 *
 * 순마진이 클수록 좋지만 끝없이 좋지는 않다. 최저가가 감정가의 30% 밑으로 떨어진 물건(유찰 누적)은
 * 숨은 하자가 있는 경우가 많아 낙찰 자체가 드물어, 순마진 70%를 넘으면 실익 낙찰 비율이 급히 떨어진다.
 */

/**
 * floorMargin 구간별 실익 낙찰 비율(낙찰 + 순마진 10% 이상). 2026-12-01 ml:eval 데이터의 시간순 학습구간
 * 14,003건에서 잰 값이다. 검증구간 7,050건(2026-10-20~11-30)에서 이 곡선만으로 AUC 0.930
 * (종전 점수 0.729), 상위 10% 정밀도 44%(종전 22%). 구간 사이는 선형 보간, 양끝 밖은 끝값.
 */
const GOOD_SALE_CURVE: ReadonlyArray<readonly [floorMargin: number, rate: number]> = [
  [0.1, 0], [0.125, 0.09], [0.175, 0.16], [0.225, 0.22], [0.275, 0.29], [0.325, 0.44], [0.375, 0.55],
  [0.425, 0.51], [0.475, 0.53], [0.525, 0.37], [0.575, 0.38], [0.625, 0.33], [0.675, 0.25], [0.75, 0.1], [0.85, 0.02],
];
const PEAK_RATE = 0.55; // 곡선 최대값 → 점수 100

/**
 * 권리 배수. 라벨은 낙찰가만 보고 숨은 권리 손실은 못 보므로 데이터보다 보수적으로 둔다.
 * 권리자료가 없으면 검토필요와 같게, 인수금액이 있으면(학습구간 실익 낙찰 비율이 절반 이하) 0.5 이하.
 */
const RIGHTS_FACTOR: Record<string, number> = { clean: 1, caution: 0.85, risky: 0.5, review_required: 0.3 };
const UNKNOWN_RIGHTS_FACTOR = 0.3;
const ASSUMED_RIGHTS_CAP = 0.5;

export interface ListingScoreInput {
  minBidPrice: number | null;
  appraisalValue: number | null;
  /** AVM 80% 구간 하한 */
  avmLow: number | null;
  /** 듀얼앵커 보수가치(AVM 없을 때 대체) */
  conservativeValue: number | null;
  marketPrice: number | null;
  /** 총취득비용 산정치 — 세율·명도비·채권만 쓴다. 없으면 순마진을 계산하지 않는다. */
  cost: { acqTaxRatePct: number; moveOutCost: number; bondCost: number } | null;
  assumedAmount: number;
  riskGrade: string | null;
  inquiryCount: number | null;
  interestCount: number | null;
  /** 실거래 기반 무피 후보(+5) */
  zeroPiCandidate: boolean;
  /** 보고서 위험항목 수(−8/건, 최대 −30) */
  dangerCount: number;
  /**
   * 좋은 매물 모델의 매각 전 저장 확률(0~1). 자동 반영(gm_ml_rollout)이 켜진 뒤에만 들어오며,
   * 있으면 곡선 대신 실익 낙찰 비율로 쓴다. 통과 조건·입찰가·추천 판정에는 쓰지 않는다.
   */
  mlGoodProbability?: number | null;
}

export interface ListingScoreWeights {
  /** 경쟁도 반영 비율(0~1). 조회·관심 신호가 없으면 반영하지 않는다. */
  wCompetition: number;
  /** 경쟁압력 만점기준(이 값 이상이면 경쟁점수 0). 압력=조회+관심×3 */
  competitionMaxAt: number;
}

export interface ListingScoreParts {
  floorMargin: number | null;
  /** 실익 낙찰 비율(0~1): 모델 확률이 있으면 그것, 없으면 과거 같은 floorMargin 구간의 비율 */
  goodSaleRate: number;
  rateSource: 'model' | 'curve';
  /** goodSaleRate를 곡선 최대값 대비 0~100으로(넘으면 100) */
  marginScore: number;
  rightsFactor: number;
  /** 신호 없으면 null */
  competitionScore: number | null;
  zeroPiBonus: number;
  dangerPenalty: number;
  total: number;
}

const clamp = (n: number, lo: number, hi: number) => Math.max(lo, Math.min(hi, n));

function goodSaleRate(floorMargin: number): number {
  let prev: readonly [number, number] | null = null;
  for (const point of GOOD_SALE_CURVE) {
    const [x1, y1] = point;
    if (floorMargin <= x1) {
      if (prev === null) return floorMargin < x1 ? 0 : y1; // 첫 점(순마진 10%) 미만은 실익 낙찰 불가
      const [x0, y0] = prev;
      return y0 + ((floorMargin - x0) / (x1 - x0)) * (y1 - y0);
    }
    prev = point;
  }
  return prev?.[1] ?? 0;
}

export function computeListingScore(input: ListingScoreInput, weights: ListingScoreWeights): ListingScoreParts {
  const appraisalCap = input.appraisalValue && input.appraisalValue > 0 ? input.appraisalValue : Infinity;
  const baseValue = input.avmLow && input.avmLow > 0 ? input.avmLow : (input.conservativeValue ?? input.marketPrice);
  const value = baseValue && baseValue > 0 ? Math.min(baseValue, appraisalCap) : null;
  const minBid = input.minBidPrice && input.minBidPrice > 0 ? input.minBidPrice : null;
  const floorMargin = value !== null && minBid !== null && input.cost
    ? (value - minBid * (1 + input.cost.acqTaxRatePct / 100) - input.cost.moveOutCost - input.cost.bondCost - input.assumedAmount) / value
    : null;
  const ml = input.mlGoodProbability;
  const modelRate = ml != null && Number.isFinite(ml) ? clamp(ml, 0, 1) : null;
  const rateSource = modelRate === null ? 'curve' : 'model';
  const rate = modelRate ?? (floorMargin === null ? 0 : goodSaleRate(floorMargin));
  const marginScore = Math.min(100, Math.round((rate / PEAK_RATE) * 100));

  const gradeFactor = (input.riskGrade ? RIGHTS_FACTOR[input.riskGrade] : undefined) ?? UNKNOWN_RIGHTS_FACTOR;
  const rightsFactor = input.assumedAmount > 0 ? Math.min(gradeFactor, ASSUMED_RIGHTS_CAP) : gradeFactor;

  const hasComp = input.inquiryCount != null || input.interestCount != null;
  const pressure = (input.inquiryCount ?? 0) + (input.interestCount ?? 0) * 3; // 관심등록은 조회보다 강한 경쟁 신호
  const competitionScore = hasComp ? Math.round(clamp(1 - pressure / (weights.competitionMaxAt || 50), 0, 1) * 100) : null;
  const wComp = competitionScore === null ? 0 : clamp(weights.wCompetition, 0, 1);

  const zeroPiBonus = input.zeroPiCandidate ? 5 : 0;
  const dangerPenalty = Math.min(30, input.dangerCount * 8);
  const blended = marginScore * rightsFactor * (1 - wComp) + (competitionScore ?? 0) * wComp;
  const total = clamp(Math.round(blended) + zeroPiBonus - dangerPenalty, 0, 100);
  return { floorMargin, goodSaleRate: rate, rateSource, marginScore, rightsFactor, competitionScore, zeroPiBonus, dangerPenalty, total };
}
