/**
 * 대화형 경매 애널리스트용 결정형 도구 모음(Tool Registry — 순수 계산 + DB 조회).
 *
 * 원칙: LLM은 절대로 금액·세금·배당·입찰상한을 암산하지 않는다.
 * 모든 수치 계산·What-If 시뮬레이션·반사실(Counterfactual) 설명·임장 메모 역반영은
 * 이 모듈의 결정형 TypeScript 함수를 호출해 산출한다.
 */
import type {
  InvestorProfile, Listing, LocationAnalysis, RightsAnalysisResult, RightsInput,
} from '../../shared/types.ts';
import type { ListingTrustResult } from '../../shared/data-trust.ts';
import type { PrecisionEvaluation } from '../precision/evaluate.ts';
import { eok, won } from '../../shared/format.ts';
import { parseKoreanMoney } from '../../crawler/normalize.ts';
import {
  analyzeProfitAndBids, computeNetProfitAtBid, courtDiscountRatePct,
  DEFAULT_INVESTOR_PROFILE, estimateCapEx, estimateUnpaidMgmtFee,
  type NetProfitAtBidResult,
} from '../cost/profit-engine.ts';

export interface WhatIfOverrides {
  bidPrice?: number;
  marketPriceOverride?: number;
  askingPriceCap?: number;
  assumedOverride?: number;
  capExOverride?: number;
  unpaidMgmtFeeOverride?: number;
  evictionMonthsOverride?: number;
  profile?: Partial<InvestorProfile>;
}

export interface WhatIfResult {
  bidPrice: number;
  exitMarketValue: number;
  profile: InvestorProfile;
  breakdown: NetProfitAtBidResult;
  hardCapAfterOverrides: number;
  isWithinHardCap: boolean;
  bidScenarios: ReturnType<typeof analyzeProfitAndBids>['bidScenarios'];
  nextRound: ReturnType<typeof analyzeProfitAndBids>['nextRound'];
  summaryLines: string[];
}

/** What-If 시나리오 시뮬레이션 — 세무 프로파일·입찰가·급매가·수리비·체납관리비·대위변제 변동 즉시 계산. */
export function simulateWhatIf(args: {
  listing: Listing;
  rights: RightsAnalysisResult;
  location: LocationAnalysis;
  rightsInput?: RightsInput;
  overrides?: WhatIfOverrides;
}): WhatIfResult {
  const ov = args.overrides ?? {};
  const profile: InvestorProfile = { ...DEFAULT_INVESTOR_PROFILE, ...(ov.profile ?? {}) };
  const rawMarket = ov.marketPriceOverride ?? args.location.valuation?.timeWeightedPrice ?? args.location.marketPrice ?? args.listing.appraisalValue;
  const exitMarketValue = ov.askingPriceCap != null && ov.askingPriceCap > 0
    ? Math.min(rawMarket, Math.round(ov.askingPriceCap * 0.97))
    : rawMarket;
  const worstCaseValue = Math.min(
    exitMarketValue,
    args.location.valuation?.dualAnchorConservativeValue ?? exitMarketValue,
  );
  const approvalYear = Number(args.location.building?.approvalDate?.slice(0, 4)) || undefined;
  const capEx = ov.capExOverride ?? estimateCapEx(
    args.listing.propertyType,
    args.listing.areaM2,
    approvalYear,
    args.location.photoInspection?.estimatedRepairTier,
  );
  const unpaidMgmtFee = ov.unpaidMgmtFeeOverride ?? estimateUnpaidMgmtFee([], args.listing.propertyType);
  const evictionMonthsHigh = ov.evictionMonthsOverride ?? args.location.eviction?.monthsHigh ?? 4;
  const liquidityHaircutPct = args.location.valuation?.liquidityHaircutPct ?? 0.04;
  const bidPrice = ov.bidPrice ?? args.location.expectedBidPrice ?? args.listing.minBidPrice;

  const breakdown = computeNetProfitAtBid({
    bidPrice,
    exitMarketValue,
    propertyType: args.listing.propertyType,
    address: args.listing.address,
    areaM2: args.listing.areaM2,
    moveOutCost: args.location.acquisitionCost?.moveOutCost,
    evictionMonthsHigh,
    capEx,
    unpaidMgmtFee,
    liquidityHaircutPct,
    profile,
    assumedOverride: ov.assumedOverride ?? (args.rightsInput ? undefined : args.rights.assumedAmount),
    rightsInput: ov.assumedOverride == null ? args.rightsInput : undefined,
  });

  // 오버라이드 반영 절대 상한 근사: 보수적 가치 × (1 - 목표마진) - 제비용
  const nonBidCosts = breakdown.acqTax + breakdown.bondCost + breakdown.moveOutCost
    + breakdown.assumedAtBid + capEx + unpaidMgmtFee + breakdown.carryCost;
  const hardCapAfterOverrides = Math.max(
    0,
    Math.floor((worstCaseValue * (1 - profile.targetNetMarginPct) - nonBidCosts) / 10_000) * 10_000,
  );

  const profitAnalysis = analyzeProfitAndBids({
    propertyType: args.listing.propertyType,
    court: args.listing.court,
    address: args.listing.address,
    areaM2: args.listing.areaM2,
    minBidPrice: args.listing.minBidPrice,
    expectedBidPrice: bidPrice,
    hardCapBid: hardCapAfterOverrides,
    exitMarketValue,
    worstCaseValue,
    moveOutCost: breakdown.moveOutCost,
    evictionMonthsHigh,
    approvalYear,
    liquidityHaircutPct,
    profile,
    assumedOverride: breakdown.assumedAtBid,
  });

  const summaryLines = [
    `[What-If] 입찰가 ${eok(bidPrice)} / 출구시세 ${eok(exitMarketValue)} (${profile.isCorporation ? '법인' : `개인 ${profile.homeCountAfter}주택${profile.isRegulatedArea ? '·조정' : ''}`}, 보유 ${profile.targetHoldYears}년)`,
    `취득세 ${won(breakdown.acqTax)} · 채권 ${won(breakdown.bondCost)} · 명도 ${won(breakdown.moveOutCost)} · 인수 ${won(breakdown.assumedAtBid)}`,
    `수리비 ${won(capEx)} · 체납관리비 ${won(unpaidMgmtFee)} · 보유금융비(${breakdown.holdingMonths}개월) ${won(breakdown.carryCost)} · 양도세 ${won(breakdown.exitYangdoTax)}`,
    `올인 총비용 ${eok(breakdown.totalAllInCost)} → 세후 순차익 ${eok(breakdown.netAfterTaxProfit)} (마진 ${(breakdown.netAfterTaxMarginPct * 100).toFixed(1)}% · 연환산 ROI ${breakdown.annualizedRoiPct ?? '-'}%)`,
    `조정 입찰상한 ${eok(hardCapAfterOverrides)} (${bidPrice <= hardCapAfterOverrides ? '상한 이내 ✓' : `상한 ${won(bidPrice - hardCapAfterOverrides)} 초과 ⚠️`})`,
  ];

  return {
    bidPrice,
    exitMarketValue,
    profile,
    breakdown,
    hardCapAfterOverrides,
    isWithinHardCap: bidPrice <= hardCapAfterOverrides,
    bidScenarios: profitAnalysis.bidScenarios,
    nextRound: profitAnalysis.nextRound,
    summaryLines,
  };
}

export interface CounterfactualBlocker {
  code: string;
  severity: 'hard_reject' | 'hold' | 'conditional';
  why: string;
  actionToUnlock: string;
}

export interface CounterfactualExplanation {
  currentStatus: PrecisionEvaluation['status'];
  canReachRecommended: boolean;
  blockers: CounterfactualBlocker[];
  summary: string;
}

/** 반사실(Counterfactual) 설명기 — "왜 recommended가 아닌지 & 무엇이 해소되면 승격되는지" 정확히 계산. */
export function explainCounterfactual(args: {
  listing: Listing;
  rights: RightsAnalysisResult;
  location: LocationAnalysis;
  trust?: ListingTrustResult | null;
  precision?: PrecisionEvaluation | null;
}): CounterfactualExplanation {
  const status = args.precision?.status ?? 'hold';
  const blockers: CounterfactualBlocker[] = [];
  const codes = new Set([
    ...(args.trust?.reasonCodes ?? []),
    ...(args.precision?.reasonCodes ?? []),
  ]);

  if (codes.has('EMPTY_REGISTRY')) {
    blockers.push({
      code: 'EMPTY_REGISTRY',
      severity: 'hold',
      why: '등기부등본(말소기준권리) 항목이 수집되지 않아 권리 소멸 기준을 확정할 수 없습니다.',
      actionToUnlock: '인터넷등기소에서 등기부등본 PDF를 발급해 업로드(또는 재판정)하면 즉시 해소됩니다.',
    });
  }
  if (codes.has('LOW_MARKET_CONFIDENCE') || codes.has('NO_VALID_COMPARABLE_PRICES') || codes.has('INSUFFICIENT_COMPARABLE_PRICES')) {
    blockers.push({
      code: 'LOW_MARKET_CONFIDENCE',
      severity: 'hold',
      why: `현재 시세 비교군 신뢰도가 낮거나(${args.location.marketConfidence ?? '미상'}) 표본이 부족합니다.`,
      actionToUnlock: '인근 중개소 2~3곳의 동일 평형 실제 급매가·최근 거래 사례를 확인해 What-If 급매가 캡으로 검증하세요.',
    });
  }
  if (codes.has('AVM_VALUE_DIVERGENCE') || codes.has('PRICE_BASIS_DIVERGENCE')) {
    blockers.push({
      code: 'PRICE_DIVERGENCE',
      severity: 'hold',
      why: '규칙 시세와 비교사례 하한(또는 AVM) 간 괴리가 20%를 초과합니다.',
      actionToUnlock: '동일 건물·동일 층수군 실거래와 급매 호가를 대조해 오매칭 여부를 확인하세요.',
    });
  }
  if (codes.has('MIN_BID_ABOVE_HARD_CAP') && args.precision?.hardCapBid != null) {
    const gap = args.listing.minBidPrice - args.precision.hardCapBid;
    const disc = courtDiscountRatePct(args.listing.court);
    const nextMin = Math.round(args.listing.minBidPrice * (1 - disc / 100));
    blockers.push({
      code: 'MIN_BID_ABOVE_HARD_CAP',
      severity: 'hard_reject',
      why: `현 최저가(${eok(args.listing.minBidPrice)})가 보수적 입찰상한(${eok(args.precision.hardCapBid)})을 ${won(gap)} 초과합니다.`,
      actionToUnlock: nextMin <= args.precision.hardCapBid
        ? `다음 회차(-${disc}%, 예상 최저가 ${eok(nextMin)})로 유찰되면 상한 이하로 진입 가능합니다(유찰 대기 추적 권장).`
        : `최소 2회 이상 유찰(목표 최저가 ${eok(args.precision.hardCapBid)} 이하) 대기 후 재검토하세요.`,
    });
  }
  if (codes.has('ASSUMED_AMOUNT_PRESENT') || args.rights.assumedAmount > 0) {
    blockers.push({
      code: 'ASSUMED_AMOUNT_PRESENT',
      severity: 'hard_reject',
      why: `낙찰자 추가 인수금액 ${won(args.rights.assumedAmount)}이 존재합니다.`,
      actionToUnlock: '인수 보증금/선순위 권리를 입찰가에서 차감해도 세후 마진이 남는지 What-If로 계산하고, 배당요구 여부를 명세서 원본에서 확인하세요.',
    });
  }
  if (codes.has('DANGER_FLAGS_PRESENT') || codes.has('RIGHTS_REVIEW_REQUIRED')) {
    const flagNames = args.rights.redFlags.map((f) => f.message.split(' — ')[0]).join(', ');
    blockers.push({
      code: 'RIGHTS_REVIEW_REQUIRED',
      severity: 'hold',
      why: `특수권리/검토 필요 항목이 탐지되었습니다${flagNames ? ` (${flagNames})` : ''}.`,
      actionToUnlock: '해당 특수권리의 헤지 가능 여부(소유권 상실 위험 vs 금액 상한 산정 가능)를 원본 공부서류와 전문가로 확인하세요.',
    });
  }
  if (codes.has('OCCUPANCY_UNKNOWN')) {
    blockers.push({
      code: 'OCCUPANCY_UNKNOWN',
      severity: 'conditional',
      why: '점유관계가 미상이라 명도 난이도와 숨은 임차인 위험이 미확정 상태입니다.',
      actionToUnlock: '현황조사서·전입세대열람·현장 방문으로 점유자를 확인하면 conditional → recommended 승격 조건에 근접합니다.',
    });
  }
  if (codes.has('SINGLE_COMPARABLE')) {
    blockers.push({
      code: 'SINGLE_COMPARABLE',
      severity: 'conditional',
      why: '비교 실거래가 1건뿐이라 단일 표본 조건부로 제한되었습니다.',
      actionToUnlock: '인근 중개소 급매가·호가 2건 이상으로 시세를 교차 검증하세요.',
    });
  }

  const hasUnhedgeable = (args.rights.riskTiers?.unhedgeable?.length ?? 0) > 0;
  const canReachRecommended = status === 'recommended' || (!hasUnhedgeable && blockers.every((b) => b.severity !== 'hard_reject' || b.code === 'MIN_BID_ABOVE_HARD_CAP'));
  const summary = status === 'recommended'
    ? `현재 정밀 추천(recommended) 통과 상태입니다. 권장 입찰가 ${eok(args.precision?.recommendedBid)} / 절대상한 ${eok(args.precision?.hardCapBid)}.`
    : blockers.length > 0
      ? `현재 상태는 '${status}'이며 핵심 사유는 ${blockers.map((b) => b.code).join(', ')}입니다. ${blockers[0]!.actionToUnlock}`
      : `현재 상태는 '${status}'입니다. 원천 자료 및 최신 분석 상태를 확인하세요.`;

  return { currentStatus: status, canReachRecommended, blockers, summary };
}

export interface FieldworkScript {
  target: '관리사무소' | '중개소' | '현장·점유자' | '관공서';
  title: string;
  questions: string[];
}

/** 매물 맞춤형 임장·전화 질문 스크립트 생성(순수). */
export function generateFieldworkScript(
  listing: Listing,
  rights: RightsAnalysisResult,
  location: LocationAnalysis,
): FieldworkScript[] {
  const scripts: FieldworkScript[] = [];

  if (listing.isCollectiveBuilding || listing.propertyType === 'apartment' || listing.propertyType === 'officetel' || listing.propertyType === 'villa') {
    scripts.push({
      target: '관리사무소',
      title: '미납 관리비·건물 하자 전화 조회',
      questions: [
        `${listing.address} 해당 호실의 현재 미납 관리비 총액이 얼마인지, 그중 공용부분과 전용부분·연체료가 각각 얼마인지 확인 부탁드립니다(낙찰자는 판례상 공용부분 원금만 승계).`,
        '최근 1년 내 상·하층 누수 민원이나 장기수선충당금 특별 부과 예정 사항이 있는지요?',
        '현재 해당 호실에 실제 거주 중인 점유자가 있는지(우편물·검침 기준) 알 수 있을까요?',
      ],
    });
  }

  scripts.push({
    target: '중개소',
    title: '급매 최저가·전월세 수요·환금성 확인 (인근 2~3곳)',
    questions: [
      `${listing.address} 동일 평형·유사 층수 기준으로 당장 거래 가능한 최저 급매가가 어느 수준인가요? (현재 추정시세 ${eok(location.marketPrice)})`,
      '전세·월세 시세와 전세보증보험(HUG/SGI) 가입 가능 여부(공시가×126% 룰 포함)는 어떤가요?',
      '매도 시 실제 거래까지 평균 몇 개월 정도 걸리고, 구축/층수/주차 때문에 매수자가 꺼리는 포인트가 있나요?',
    ],
  });

  const occQuestions = [
    `점유자 확인(${location.eviction?.occupantLabel ?? '점유 미상'}): 현관 우편함·가스계량기·전기계량기 가동 여부 및 거주자 접촉 가능성 확인.`,
    '내·외부 물리 하자: 외벽 균열, 탑층/반지하 누수·결로, 샷시·보일러 연식, 주차 동선과 경사도 확인.',
  ];
  if (rights.redFlags.some((f) => f.kind === 'yuchigwon')) {
    occQuestions.push('⚠️ 유치권 확인: 현장 유치권 현수막·실제 점유자 상주 여부·공사 흔적 사진 촬영.');
  }
  if (rights.subrogationRisk) {
    occQuestions.push('⚠️ 대위변제 함정: 입찰 직전 등기부 열람으로 선순위 소액 근저당 말소 여부 재확인.');
  }
  scripts.push({ target: '현장·점유자', title: '현장 임장 및 점유 탐문 체크', questions: occQuestions });

  const publicQuestions: string[] = [];
  if (location.report?.checklist.some((c) => c.id.includes('wiban') || c.id.includes('muheoga'))) {
    publicQuestions.push('구청 건축과: 건축물대장 위반 내용, 연간 이행강제금 부과액 및 원상복구(철거) 요건 확인.');
  }
  if (location.landUseFlags?.some((f) => f.label.includes('정비구역') || f.label.includes('재개발'))) {
    publicQuestions.push('구청 정비사업과·조합: 투기과열지구 조합원 지위 승계 가능 여부 및 권리산정기준일 해당 여부 확인.');
  }
  if (publicQuestions.length > 0) {
    scripts.push({ target: '관공서', title: '공법 규제·위반건축물·정비사업 확인', questions: publicQuestions });
  }

  return scripts;
}

export interface ParsedFieldworkMemo {
  askingPriceCap?: number;
  capExOverride?: number;
  unpaidMgmtFeeOverride?: number;
  evictionMonthsOverride?: number;
  occupantNote?: string;
  extractedNotes: string[];
}

/**
 * 사용자 자연어 금액 파서 — 소수 억("4.1억", "3.5억원")과 일반 한국어 금액("4억1천만원", "1500만원")을 모두 원 단위로 변환.
 * (crawler/normalize.ts 의 parseKoreanMoney 는 법원 원문 엄격 파서라 소수 억을 거부하므로 사용자 질의/임장메모 전용으로 분리)
 */
export function parseUserKoreanMoney(input: string | null | undefined): number | null {
  if (!input) return null;
  const s = input.replace(/[\s,원]/g, '');
  if (!s) return null;
  const decEok = s.match(/^(\d+\.\d+)억$/);
  if (decEok) {
    const val = Math.round(parseFloat(decEok[1]!) * 100_000_000);
    return Number.isSafeInteger(val) && val > 0 ? val : null;
  }
  const decMan = s.match(/^(\d+\.\d+)만$/);
  if (decMan) {
    const val = Math.round(parseFloat(decMan[1]!) * 10_000);
    return Number.isSafeInteger(val) && val > 0 ? val : null;
  }
  return parseKoreanMoney(input);
}

/**
 * 사용자의 임장 메모 텍스트에서 정량 변수(급매가·수리비·체납관리비·명도기간·점유상태)를 추출(순수).
 * 예: "중개소 급매가 4.1억, 수리비 1500만원, 관리비 체납 320만원, 점유자 협의 가능"
 */
export function parseFieldworkMemo(memoText: string): ParsedFieldworkMemo {
  const text = memoText.trim();
  const extractedNotes: string[] = [];
  const out: ParsedFieldworkMemo = { extractedNotes };

  const askM = text.match(/(?:급매가?|호가|실시세|매도가)\s*[:：]?\s*([0-9.,]+\s*억(?:\s*[0-9,]+\s*만?원?)?|[0-9,]+\s*만\s*원?)/);
  if (askM) {
    const v = parseUserKoreanMoney(askM[1]);
    if (v && v >= 10_000_000) {
      out.askingPriceCap = v;
      extractedNotes.push(`현장 급매가 상한 ${eok(v)}`);
    }
  }

  const capExM = text.match(/(?:수리비|인테리어|올수리|리모델링)\s*[:：]?\s*([0-9.,]+\s*억(?:\s*[0-9,]+\s*만?원?)?|[0-9,]+\s*만\s*원?)/);
  if (capExM) {
    const v = parseUserKoreanMoney(capExM[1]);
    if (v != null && v >= 0 && v < 500_000_000) {
      out.capExOverride = v;
      extractedNotes.push(`현장 수리비 ${won(v)}`);
    }
  }

  const mgmtM = text.match(/(?:관리비\s*(?:체납|미납|연체)?|체납\s*관리비)\s*[:：]?\s*([0-9,]+\s*만\s*원?|[0-9,]+\s*원)/);
  if (mgmtM) {
    const v = parseUserKoreanMoney(mgmtM[1]);
    if (v != null && v >= 0 && v < 100_000_000) {
      out.unpaidMgmtFeeOverride = v;
      extractedNotes.push(`현장 체납관리비 ${won(v)}`);
    }
  }

  const monM = text.match(/명도\s*[:：]?\s*(\d{1,2})\s*개월/);
  if (monM) {
    const m = parseInt(monM[1]!, 10);
    if (Number.isFinite(m) && m >= 0 && m <= 36) {
      out.evictionMonthsOverride = m;
      extractedNotes.push(`예상 명도기간 ${m}개월`);
    }
  }

  if (/공실|비어\s*있|빈집/.test(text)) {
    out.occupantNote = '현장 확인: 공실';
    out.evictionMonthsOverride ??= 1;
    extractedNotes.push('현장 확인: 공실(명도 1개월)');
  } else if (/협의\s*가능|협조적/.test(text)) {
    out.occupantNote = '현장 확인: 점유자 명도 협의 가능';
    extractedNotes.push('점유자 협조적');
  } else if (/거부|강경|연락\s*두절|폐문/.test(text)) {
    out.occupantNote = '현장 확인: 점유자 비협조/폐문부재';
    extractedNotes.push('점유자 비협조/폐문 주의');
  }

  return out;
}
