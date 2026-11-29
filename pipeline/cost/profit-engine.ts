/**
 * 실질 세후 시세 차익(Net Realized Alpha) + 3단 EV 최적 입찰가 + 다음 회차 유찰 대기 레이더 엔진(순수 함수).
 *
 * 기존 acquisition.ts(세전 정적 취득비용)를 확장해:
 *  1) 보유·명도 기간 금융비용(Carry) = (명도기간 + 매도소요 3개월) × 대출이자 + 보유세
 *  2) 연식·면적·VLM 컨디션 기반 수리비(CapEx) + 체납 관리비(공용부분)
 *  3) 환금성 급매 스프레드 할인(liquidityHaircutPct)
 *  4) 투자자 세무 프로파일(1주택/다주택/조정지역/법인/보유기간) 반영 취득세 + 세후 양도세
 *  5) 입찰가 연동 배당 시뮬레이션(Assumed(B))
 *  6) 분위수 낙찰가율 분포 기반 승률 P(win|B) × 세후순익 기대값(EV) 3단 입찰 시나리오
 *  7) 다음 회차 유찰 시 진입 가능성(Next-Round Watchlist) 판정
 */
import type {
  BidScenario, InvestorProfile, NextRoundPotential, ProfitAnalysis, PropertyType, RightsInput,
} from '../../shared/types.ts';
import { EOK } from '../../shared/format.ts';
import { m2ToPyeong } from '../../shared/units.ts';
import { acquisitionTaxRate, bondRegionFromAddress, estimateHousingBondCost, estimateMoveOutCost } from './acquisition.ts';
import { saleScenarios } from '../income/yield.ts';
import { simulateAssumedAtBid } from '../rights/engine.ts';

export const DEFAULT_INVESTOR_PROFILE: InvestorProfile = {
  name: '개인 1주택 기본',
  homeCountAfter: 1,
  isRegulatedArea: false,
  isCorporation: false,
  isDealer: false,
  targetHoldYears: 2,
  loanLtvPct: 70,
  loanRatePct: 5.0,
  targetNetMarginPct: 0.15,
};

/** 법원별 통상 유찰 저감률(수원·의정부·인천 일부 30%, 서울 20%). */
export function courtDiscountRatePct(court: string | undefined): number {
  const c = court ?? '';
  if (/수원|성남|여주|평택|안산|안양|의정부|고양|남양주|인천|부천/.test(c)) return 30;
  return 20;
}

/** 연식·전용면적·VLM 수리등급 기반 기본 수리비(CapEx) 추정(원). */
export function estimateCapEx(
  propertyType: PropertyType,
  areaM2: number | undefined,
  approvalYear: number | undefined,
  repairTier?: 'light' | 'standard' | 'full',
  currentYear = new Date().getFullYear(),
): number {
  if (propertyType === 'land') return 0;
  const pyeong = Math.max(5, m2ToPyeong(areaM2 || 33));
  let perPyeongWon: number;
  if (repairTier === 'light') perPyeongWon = 300_000;
  else if (repairTier === 'standard') perPyeongWon = 750_000;
  else if (repairTier === 'full') perPyeongWon = 1_550_000;
  else if (approvalYear && approvalYear > 1950) {
    const age = Math.max(0, currentYear - approvalYear);
    if (age <= 5) perPyeongWon = 250_000;
    else if (age <= 15) perPyeongWon = 650_000;
    else if (age <= 25) perPyeongWon = 1_100_000;
    else perPyeongWon = 1_500_000;
  } else {
    perPyeongWon = 700_000; // 연식 미상 시 중간 보수 추정
  }
  return Math.round((pyeong * perPyeongWon) / 100_000) * 100_000;
}

/** 명세서·현황조사서 비고에서 체납 관리비(공용부분 승계 추정) 산출. */
export function estimateUnpaidMgmtFee(notes: readonly string[], propertyType: PropertyType): number {
  const text = notes.join(' ');
  const m = text.match(/관리비[^\n]{0,12}?([\d,]{4,})\s*원/);
  if (m) {
    const raw = parseInt(m[1]!.replace(/,/g, ''), 10);
    if (Number.isFinite(raw) && raw > 0 && raw < 100_000_000) {
      // 대법원 2001다8677: 공용부분만 승계(전체의 약 60% 보수 가정)
      return Math.round((raw * 0.6) / 10_000) * 10_000;
    }
  }
  if (/관리비\s*(체납|미납|연체)|체납\s*관리비/.test(text)) {
    return propertyType === 'apartment' ? 3_000_000 : 1_500_000;
  }
  return 0;
}

export interface WinDistQuantiles {
  p25: number; // 원 단위 낙찰가 25분위
  p50: number;
  p75: number;
  p90: number;
}

/** 유사 낙찰 분포(또는 예상낙찰가 주변 대칭 분포)에서 입찰가 B의 추정 낙찰 확률(0~1). */
export function estimateWinProbability(
  bidPrice: number,
  minBidPrice: number,
  dist: WinDistQuantiles | null,
  expectedBidPrice: number | null,
): number {
  if (!(bidPrice > 0) || bidPrice < minBidPrice) return 0;
  let q: WinDistQuantiles;
  if (dist && dist.p25 > 0 && dist.p90 >= dist.p25) {
    q = dist;
  } else if (expectedBidPrice && expectedBidPrice > 0) {
    const mid = Math.max(minBidPrice, expectedBidPrice);
    q = {
      p25: Math.max(minBidPrice, Math.round(mid * 0.92)),
      p50: mid,
      p75: Math.round(mid * 1.07),
      p90: Math.round(mid * 1.15),
    };
  } else {
    q = {
      p25: Math.round(minBidPrice * 1.02),
      p50: Math.round(minBidPrice * 1.10),
      p75: Math.round(minBidPrice * 1.18),
      p90: Math.round(minBidPrice * 1.28),
    };
  }

  const pts: [number, number][] = [
    [minBidPrice, 0.08],
    [Math.max(minBidPrice, q.p25), 0.25],
    [Math.max(minBidPrice, q.p50), 0.50],
    [Math.max(minBidPrice, q.p75), 0.75],
    [Math.max(minBidPrice, q.p90), 0.90],
    [Math.max(minBidPrice, Math.round(q.p90 * 1.12)), 0.97],
  ];
  for (let i = 1; i < pts.length; i++) {
    const [x0, y0] = pts[i - 1]!;
    const [x1, y1] = pts[i]!;
    if (bidPrice <= x1) {
      if (x1 <= x0) return y1;
      const t = (bidPrice - x0) / (x1 - x0);
      return Math.max(0.05, Math.min(0.98, y0 + t * (y1 - y0)));
    }
  }
  return 0.98;
}

export interface NetProfitAtBidArgs {
  bidPrice: number;
  exitMarketValue: number;
  propertyType: PropertyType;
  address: string;
  areaM2?: number;
  gongPrice?: number;
  moveOutCost?: number;
  evictionMonthsHigh: number;
  capEx: number;
  unpaidMgmtFee: number;
  liquidityHaircutPct: number;
  profile: InvestorProfile;
  assumedOverride?: number;
  rightsInput?: RightsInput;
}

export interface NetProfitAtBidResult {
  acqTax: number;
  bondCost: number;
  moveOutCost: number;
  assumedAtBid: number;
  holdingMonths: number;
  carryCost: number;
  liquidityDiscount: number;
  effectiveExitPrice: number;
  exitBrokerFee: number;
  exitYangdoTax: number;
  totalAllInCost: number;
  netAfterTaxProfit: number;
  netAfterTaxMarginPct: number;
  equityRequired: number;
  annualizedRoiPct: number | null;
}

/** 특정 입찰가 B에서 세후 실현 순차익(Net Realized Alpha)을 결정형으로 계산한다. */
export function computeNetProfitAtBid(args: NetProfitAtBidArgs): NetProfitAtBidResult {
  const { profile } = args;
  const tax = acquisitionTaxRate(args.propertyType, args.bidPrice, args.areaM2 ?? 0, {
    homeCountAfter: profile.homeCountAfter,
    isRegulatedArea: profile.isRegulatedArea,
    isCorporation: profile.isCorporation,
    officetelAsHouse: false,
  });
  const bond = estimateHousingBondCost(args.gongPrice ?? 0, bondRegionFromAddress(args.address));
  const pyeong = args.areaM2 ? m2ToPyeong(args.areaM2) : 0;
  const moveOutCost = args.moveOutCost ?? estimateMoveOutCost(pyeong);
  const assumedAtBid = args.assumedOverride != null
    ? Math.max(0, args.assumedOverride)
    : args.rightsInput
      ? simulateAssumedAtBid(args.rightsInput, args.bidPrice, { executionCostPct: 0.01 }).assumedAmount
      : 0;

  const holdingMonths = Math.max(3, Math.round(Math.max(args.evictionMonthsHigh + 3, profile.targetHoldYears * 12)));
  const maxLoan = profile.isCorporation ? Math.round(args.bidPrice * 0.6) : Math.min(6 * EOK, Math.round(args.bidPrice * (profile.loanLtvPct / 100)));
  const loan = Math.max(0, maxLoan);
  const interestCost = Math.round(loan * (profile.loanRatePct / 100) * (holdingMonths / 12));
  const propTax = args.gongPrice ? Math.round(args.gongPrice * 0.0012 * (holdingMonths / 12)) : 0;
  const carryCost = interestCost + propTax;

  const liquidityDiscount = Math.round(args.exitMarketValue * Math.max(0, Math.min(0.25, args.liquidityHaircutPct)));
  const effectiveExitPrice = Math.max(0, args.exitMarketValue - liquidityDiscount);
  const exitBrokerFee = Math.round(effectiveExitPrice * 0.005);

  const acqTotal = args.bidPrice + tax.totalKRW + moveOutCost + bond.ownCost + assumedAtBid;
  let exitYangdoTax = 0;
  const rawGain = effectiveExitPrice - args.bidPrice - tax.totalKRW - bond.ownCost - exitBrokerFee;
  if (rawGain > 0) {
    if (profile.isCorporation) {
      // 법인: 기본 법인세(~19% 근사) + 주택 양도 추가과세 20%p (지방세 10% 포함)
      const isHouse = args.propertyType === 'apartment' || args.propertyType === 'villa' || args.propertyType === 'house';
      const corpRate = isHouse ? 0.39 : 0.19;
      exitYangdoTax = Math.round(rawGain * corpRate * 1.1);
    } else {
      const surcharge = profile.isRegulatedArea
        ? (profile.homeCountAfter >= 3 ? 0.30 : profile.homeCountAfter === 2 ? 0.20 : 0)
        : 0;
      const sc = saleScenarios({
        salePrice: effectiveExitPrice,
        bidPrice: args.bidPrice,
        acqTax: tax.totalKRW,
        bondCost: bond.ownCost,
        totalAcqCost: acqTotal,
        holdYearsList: [Math.max(0.5, profile.targetHoldYears)],
        options: { multiHomeSurchargePct: surcharge },
      })[0];
      exitYangdoTax = sc?.yangdoTax ?? 0;
    }
  }

  const totalAllInCost = acqTotal + args.capEx + args.unpaidMgmtFee + carryCost + exitBrokerFee + exitYangdoTax;
  const netAfterTaxProfit = Math.round(effectiveExitPrice - totalAllInCost);
  const netAfterTaxMarginPct = effectiveExitPrice > 0 ? Math.round((netAfterTaxProfit / effectiveExitPrice) * 10_000) / 10_000 : 0;
  const equityRequired = Math.max(
    10_000_000,
    args.bidPrice - loan + tax.totalKRW + bond.ownCost + moveOutCost + assumedAtBid + args.capEx + args.unpaidMgmtFee,
  );
  const annualizedRoiPct = Math.round(((netAfterTaxProfit / equityRequired) / (holdingMonths / 12)) * 1000) / 10;

  return {
    acqTax: tax.totalKRW,
    bondCost: bond.ownCost,
    moveOutCost,
    assumedAtBid,
    holdingMonths,
    carryCost,
    liquidityDiscount,
    effectiveExitPrice,
    exitBrokerFee,
    exitYangdoTax,
    totalAllInCost,
    netAfterTaxProfit,
    netAfterTaxMarginPct,
    equityRequired,
    annualizedRoiPct,
  };
}

export interface AnalyzeProfitArgs {
  propertyType: PropertyType;
  court?: string;
  address: string;
  areaM2?: number;
  minBidPrice: number;
  expectedBidPrice: number | null;
  hardCapBid: number | null;
  exitMarketValue: number;
  worstCaseValue: number; // AVM Conformal 하한 또는 보수적 가치
  gongPrice?: number;
  moveOutCost?: number;
  evictionMonthsHigh: number;
  approvalYear?: number;
  repairTier?: 'light' | 'standard' | 'full';
  notes?: readonly string[];
  liquidityHaircutPct: number;
  winDist?: WinDistQuantiles | null;
  profile?: Partial<InvestorProfile>;
  assumedOverride?: number;
  rightsInput?: RightsInput;
}

/** 전체 세후 순차익 + 3단 EV 입찰 시나리오 + 다음 회차 유찰 대기 레이더 분석. */
export function analyzeProfitAndBids(args: AnalyzeProfitArgs): ProfitAnalysis {
  const profile: InvestorProfile = { ...DEFAULT_INVESTOR_PROFILE, ...(args.profile ?? {}) };
  const capEx = estimateCapEx(args.propertyType, args.areaM2, args.approvalYear, args.repairTier);
  const unpaidMgmtFee = estimateUnpaidMgmtFee(args.notes ?? [], args.propertyType);
  const refBid = Math.max(args.minBidPrice, args.expectedBidPrice ?? args.minBidPrice);

  const evalAt = (bidPrice: number, exitVal = args.exitMarketValue) => computeNetProfitAtBid({
    bidPrice,
    exitMarketValue: exitVal,
    propertyType: args.propertyType,
    address: args.address,
    areaM2: args.areaM2,
    gongPrice: args.gongPrice,
    moveOutCost: args.moveOutCost,
    evictionMonthsHigh: args.evictionMonthsHigh,
    capEx,
    unpaidMgmtFee,
    liquidityHaircutPct: args.liquidityHaircutPct,
    profile,
    assumedOverride: args.assumedOverride,
    rightsInput: args.rightsInput,
  });

  const base = evalAt(refBid);
  const cap = args.hardCapBid != null && args.hardCapBid > 0
    ? args.hardCapBid
    : Math.max(args.minBidPrice, Math.round(args.worstCaseValue * (1 - profile.targetNetMarginPct)));

  const bidScenarios: BidScenario[] = [];
  if (args.minBidPrice > 0 && cap >= args.minBidPrice) {
    const steps = 24;
    const grid: number[] = [];
    for (let i = 0; i <= steps; i++) {
      const b = Math.round((args.minBidPrice + ((cap - args.minBidPrice) * i) / steps) / 100_000) * 100_000;
      if (b >= args.minBidPrice && b <= cap && !grid.includes(b)) grid.push(b);
    }
    if (!grid.includes(args.minBidPrice)) grid.unshift(args.minBidPrice);
    if (!grid.includes(cap)) grid.push(cap);

    const evaluated = grid.map((b) => {
      const res = evalAt(b);
      const worst = evalAt(b, args.worstCaseValue);
      const pWin = estimateWinProbability(b, args.minBidPrice, args.winDist ?? null, args.expectedBidPrice);
      const ev = Math.round(pWin * Math.max(0, res.netAfterTaxProfit));
      return { bidPrice: b, res, worst, pWin, ev };
    });

    // 1) 보수적: AVM 하한가 기준 손실 0 이상인 최고 승률 가격(없으면 최저가)
    const safeWorst = evaluated.filter((x) => x.worst.netAfterTaxProfit >= 0);
    const conservativePick = safeWorst.length > 0 ? safeWorst[safeWorst.length - 1]! : evaluated[0]!;

    // 2) 균형(EV 최대): P(win) * max(0, NetProfit) 최대화
    const balancedPick = [...evaluated].sort((a, b) => b.ev - a.ev)[0]!;

    // 3) 공격적: hardCapBid 이내에서 승률 75%에 가장 근접
    const aggressivePick = [...evaluated].sort((a, b) => Math.abs(a.pWin - 0.75) - Math.abs(b.pWin - 0.75))[0]!;

    const toScenario = (
      tier: BidScenario['tier'],
      label: string,
      pick: typeof balancedPick,
    ): BidScenario => ({
      tier,
      label,
      bidPrice: pick.bidPrice,
      winProbPct: Math.round(pick.pWin * 1000) / 10,
      totalCost: pick.res.totalAllInCost,
      netAfterTaxProfit: pick.res.netAfterTaxProfit,
      netAfterTaxMarginPct: Math.round(pick.res.netAfterTaxMarginPct * 1000) / 10,
      expectedValue: pick.ev,
      worstCaseProfit: pick.worst.netAfterTaxProfit,
    });

    bidScenarios.push(
      toScenario('conservative', '보수적 (하한가 무손실 방어)', conservativePick),
      toScenario('balanced', '균형 (기대순익 EV 최대)', balancedPick),
      toScenario('aggressive', '공격적 (목표승률 75% · 상한 준수)', aggressivePick),
    );
  }

  // 다음 회차 유찰 대기 레이더: 현재 최저가가 상한 초과(또는 마진 부족)이지만 다음 회차 저감 시 목표 마진 달성
  const discountRatePct = courtDiscountRatePct(args.court);
  const nextMinBid = Math.round((args.minBidPrice * (1 - discountRatePct / 100)) / 100_000) * 100_000;
  const atNext = evalAt(nextMinBid);
  const currentlyOutOfRange = args.minBidPrice > cap || base.netAfterTaxMarginPct < profile.targetNetMarginPct;
  const nextEligible = currentlyOutOfRange
    && nextMinBid > 0
    && nextMinBid <= cap
    && atNext.netAfterTaxProfit > 0
    && atNext.netAfterTaxMarginPct >= Math.max(0.10, profile.targetNetMarginPct * 0.8);

  const nextRound: NextRoundPotential = {
    eligible: nextEligible,
    currentMinBid: args.minBidPrice,
    nextMinBid,
    discountRatePct,
    hardCapBid: cap,
    projectedNetMarginPct: Math.round(atNext.netAfterTaxMarginPct * 1000) / 10,
    projectedAfterTaxProfit: atNext.netAfterTaxProfit,
    reason: nextEligible
      ? `이번 회차는 상한 초과/저마진이나 다음 회차(-${discountRatePct}%, ${(nextMinBid / 1e8).toFixed(2)}억) 유찰 시 세후 마진 ${(atNext.netAfterTaxMarginPct * 100).toFixed(1)}% 확보 가능 — 선제 임장 후보`
      : nextMinBid > cap
        ? `다음 회차 최저가(${(nextMinBid / 1e8).toFixed(2)}억)도 입찰상한(${(cap / 1e8).toFixed(2)}억) 초과`
        : '현 회차 진입 검토 범위 내 또는 다음 회차 수익성 부족',
  };

  const profileSummary = `${profile.isCorporation ? '법인' : `개인 ${profile.homeCountAfter}주택${profile.isRegulatedArea ? '(조정)' : ''}`} · 보유 ${profile.targetHoldYears}년 · LTV ${profile.loanLtvPct}% (${profile.loanRatePct}%)`;
  const notes: string[] = [
    `올인 보유기간 ${base.holdingMonths}개월(명도+매도) 기준 금융·보유비 ${(base.carryCost / 10_000).toLocaleString('ko-KR')}만원 반영`,
    `예상 수리비(CapEx) ${(capEx / 10_000).toLocaleString('ko-KR')}만원${unpaidMgmtFee > 0 ? ` · 추정 체납 공용관리비 ${(unpaidMgmtFee / 10_000).toLocaleString('ko-KR')}만원` : ''}`,
    `환금성 급매 할인 ${(args.liquidityHaircutPct * 100).toFixed(1)}%(-${(base.liquidityDiscount / 10_000).toLocaleString('ko-KR')}만원) + 매도 양도세 ${(base.exitYangdoTax / 10_000).toLocaleString('ko-KR')}만원 차감`,
  ];
  if (profile.availableCashWon != null && base.equityRequired > profile.availableCashWon) {
    notes.push(`⚠️ 필요 자기자본(${(base.equityRequired / 1e8).toFixed(2)}억)이 설정 가용현금(${(profile.availableCashWon / 1e8).toFixed(2)}억)을 초과`);
  }

  return {
    profileSummary,
    holdingMonths: base.holdingMonths,
    carryCost: base.carryCost,
    capExEstimate: capEx,
    unpaidMgmtFeeEstimate: unpaidMgmtFee,
    liquidityDiscount: base.liquidityDiscount,
    exitBrokerFee: base.exitBrokerFee,
    exitYangdoTax: base.exitYangdoTax,
    assumedAtBid: base.assumedAtBid,
    totalAllInCost: base.totalAllInCost,
    netAfterTaxProfit: base.netAfterTaxProfit,
    netAfterTaxMarginPct: base.netAfterTaxMarginPct,
    annualizedRoiPct: base.annualizedRoiPct,
    bidScenarios,
    nextRound,
    notes,
  };
}
