/**
 * 3중 가치 평가(Valuation) + AVM 듀얼 앵커 + 환금성 분석 모듈(순수 함수).
 *
 * 1) 비교거래가치: 시간 감쇠 가중 중앙값(최근 거래 가중↑) + 층수 보정(반지하/1층/탑층 할인)
 * 2) 시장 상한 캡: 현재 급매 최저 호가(있을 시) × 0.97 상한
 * 3) 하방 바닥가치: 수익환원가(전월세 + 유형별 Cap Rate) 및 개별공시지가 × 추정 대지지분
 * 4) AVM 듀얼 앵커: gm_avm_estimates Conformal 하한(value_low)과 이중 방어 + 괴리 경보
 * 5) 환금성(유동성): 최근 12개월 거래 빈도 기반 급매 스프레드 할인율 산정
 */
import type {
  BuildingInfo, Comparable, PropertyType, ValuationBreakdown,
} from '../../shared/types.ts';
import type { RentEstimate } from '../income/rent.ts';

export interface ParsedFloorInfo {
  floor: number | null;
  isBasement: boolean;
  isTopFloor: boolean;
  label: string | null;
}

/** 주소·표제부에서 대상 호실의 층수·반지하·탑층 여부를 추출한다. */
export function parseUnitFloor(address: string, building?: BuildingInfo): ParsedFloorInfo {
  const addr = address ?? '';
  if (/지층|지하층|반지하|지하\s*\d*층?|B\d+층?/i.test(addr)) {
    return { floor: -1, isBasement: true, isTopFloor: false, label: '지하/반지하' };
  }
  const floorMatch = addr.match(/(?:제\s*)?(\d{1,2})\s*층/);
  let floor: number | null = floorMatch ? parseInt(floorMatch[1]!, 10) : null;
  if (floor == null) {
    // '101호', '1203호' 등에서 층수 유추 (3~4자리 호수)
    const hoMatch = addr.match(/(\d{3,4})\s*호/);
    if (hoMatch) {
      const ho = hoMatch[1]!;
      const inferred = parseInt(ho.slice(0, ho.length - 2), 10);
      if (Number.isFinite(inferred) && inferred >= 1 && inferred <= 60) floor = inferred;
    }
  }
  const floorsAbove = building?.floorsAbove;
  const isTopFloor = floor != null && floorsAbove != null && floorsAbove >= 3 && floor >= floorsAbove;
  const label = floor == null
    ? null
    : isTopFloor
      ? `${floor}층(탑층)`
      : floor === 1
        ? '1층(저층)'
        : `${floor}층`;
  return { floor, isBasement: false, isTopFloor, label };
}

/**
 * 층수 보정률(음수=할인).
 * 반지하/지층은 채광·침수·대출 제약으로 지상층 실거래 대비 보수적 할인을 적용한다.
 */
export function floorAdjustmentPct(info: ParsedFloorInfo, propertyType: PropertyType): number {
  if (propertyType === 'land' || propertyType === 'house') return 0;
  if (info.isBasement) return propertyType === 'commercial' ? -0.20 : -0.18;
  if (info.floor === 1) return propertyType === 'commercial' ? 0.08 : -0.06;
  if (info.floor === 2 && propertyType === 'apartment') return -0.02;
  if (info.isTopFloor && (propertyType === 'villa' || propertyType === 'apartment')) return -0.03;
  return 0;
}

/** 가중 중앙값(Weighted Median). 비어 있거나 양수 가중치가 없으면 null. */
export function weightedMedian(entries: readonly { value: number; weight: number }[]): number | null {
  const valid = entries
    .filter((e) => Number.isFinite(e.value) && Number.isFinite(e.weight) && e.weight > 0)
    .sort((a, b) => a.value - b.value);
  if (valid.length === 0) return null;
  const totalW = valid.reduce((s, e) => s + e.weight, 0);
  if (totalW <= 0) return null;
  const half = totalW / 2;
  let acc = 0;
  for (const e of valid) {
    acc += e.weight;
    if (acc >= half) return e.value;
  }
  return valid[valid.length - 1]!.value;
}

/**
 * 시간 감쇠 가중 시세 추정(최근 거래일수록 높은 가중치).
 * 반감기 기본 90일 — 9개월 전 거래는 최근 거래 대비 약 12.5% 가중치만 부여한다.
 */
export function timeWeightedMarketEstimate(
  comps: readonly Comparable[],
  areaM2: number | undefined,
  refDateIso?: string,
  halfLifeDays = 90,
): number | null {
  if (!comps.length) return null;
  const refMs = refDateIso ? Date.parse(refDateIso) : Date.now();
  const baseMs = Number.isFinite(refMs) ? refMs : Date.now();
  const useArea = areaM2 != null && areaM2 > 0;
  const entries: { value: number; weight: number }[] = [];
  for (const c of comps) {
    if (!(c.dealAmount > 0)) continue;
    if (useArea && !(c.areaM2 > 0)) continue;
    const dealMs = Date.parse(c.dealDate);
    const ageDays = Number.isFinite(dealMs) ? Math.max(0, (baseMs - dealMs) / 86_400_000) : 180;
    const recencyW = Math.pow(0.5, ageDays / Math.max(15, halfLifeDays));
    const directPenalty = c.direct ? 0.4 : 1.0;
    entries.push({
      value: useArea ? c.dealAmount / c.areaM2 : c.dealAmount,
      weight: recencyW * directPenalty,
    });
  }
  const wm = weightedMedian(entries);
  if (wm == null) return null;
  return useArea
    ? Math.round((wm * areaM2!) / 10_000) * 10_000
    : Math.round(wm / 10_000) * 10_000;
}

const CAP_RATE_BY_TYPE: Record<PropertyType, number> = {
  apartment: 0.038,
  villa: 0.055,
  officetel: 0.058,
  house: 0.050,
  commercial: 0.062,
  land: 0.045,
  other: 0.055,
};

const JEONSE_RATIO_CONSERVATIVE: Record<PropertyType, number> = {
  apartment: 0.62,
  villa: 0.72,
  officetel: 0.72,
  house: 0.55,
  commercial: 0.50,
  land: 0.45,
  other: 0.60,
};

/** 수익환원 바닥가치 — 실거래 월세·전세(non-estimated) 기반 보수적 가치 산출. */
export function computeIncomeFloorValue(
  propertyType: PropertyType,
  rent: RentEstimate | undefined,
): number | null {
  if (!rent || rent.estimated || rent.n <= 0) return null;
  const cap = CAP_RATE_BY_TYPE[propertyType] ?? 0.055;
  const candidates: number[] = [];
  if (rent.monthlyRent != null && rent.monthlyRent > 0) {
    // 보증금 + 연 순임대수입(공실·관리비 10% 차감) / Cap Rate
    const netAnnual = rent.monthlyRent * 12 * 0.90;
    const deposit = Math.max(0, rent.monthlyDeposit ?? 0);
    candidates.push(Math.round((deposit + netAnnual / cap) / 10_000) * 10_000);
  }
  if (rent.jeonseDeposit != null && rent.jeonseDeposit > 0) {
    const ratio = JEONSE_RATIO_CONSERVATIVE[propertyType] ?? 0.65;
    candidates.push(Math.round((rent.jeonseDeposit / ratio) / 10_000) * 10_000);
  }
  if (candidates.length === 0) return null;
  return Math.min(...candidates);
}

const LAND_SHARE_RATIO: Record<PropertyType, number> = {
  land: 1.0,
  house: 1.0,
  villa: 0.55,
  apartment: 0.35,
  officetel: 0.25,
  commercial: 0.35,
  other: 0.40,
};

/** 개별공시지가 × 추정 대지지분 기반 토지 하방 가치(원). */
export function computeLandResidualFloor(
  landPricePerSqm: number | undefined,
  areaM2: number | undefined,
  propertyType: PropertyType,
): number | null {
  if (!landPricePerSqm || landPricePerSqm <= 0 || !areaM2 || areaM2 <= 0) return null;
  const share = LAND_SHARE_RATIO[propertyType] ?? 0.40;
  return Math.round((landPricePerSqm * areaM2 * share * 0.90) / 10_000) * 10_000;
}

/** 거래 빈도·세대수·물건유형 기반 환금성 등급 및 급매 스프레드 할인율 산정. */
export function computeLiquidityProfile(
  propertyType: PropertyType,
  compCount12m: number,
  building?: BuildingInfo,
): { grade: 'high' | 'medium' | 'low'; haircutPct: number } {
  const households = building?.households ?? building?.units ?? 0;
  if (propertyType === 'apartment') {
    if (compCount12m >= 10 || households >= 500) return { grade: 'high', haircutPct: 0.02 };
    if (compCount12m >= 4 || households >= 150) return { grade: 'medium', haircutPct: 0.035 };
    return { grade: 'low', haircutPct: 0.06 };
  }
  if (propertyType === 'officetel') {
    if (compCount12m >= 8 || households >= 300) return { grade: 'medium', haircutPct: 0.045 };
    return { grade: 'low', haircutPct: 0.075 };
  }
  if (propertyType === 'villa') {
    if (compCount12m >= 6) return { grade: 'medium', haircutPct: 0.065 };
    return { grade: 'low', haircutPct: 0.095 };
  }
  if (propertyType === 'commercial' || propertyType === 'land') {
    return { grade: 'low', haircutPct: 0.12 };
  }
  return { grade: compCount12m >= 5 ? 'medium' : 'low', haircutPct: compCount12m >= 5 ? 0.06 : 0.10 };
}

export interface AvmSnapshot {
  value: number | null;
  valueLow: number | null;
  valueHigh: number | null;
  basis: string | null;
}

export interface BuildValuationArgs {
  propertyType: PropertyType;
  address: string;
  areaM2?: number;
  ruleMarketPrice: number | null;
  comps: readonly Comparable[];
  building?: BuildingInfo;
  avm?: AvmSnapshot | null;
  askingPriceCap?: number | null;
  rent?: RentEstimate;
  landPricePerSqm?: number;
  refDateIso?: string;
}

/** 3중 가치 평가 + AVM 듀얼 앵커 통합 산출. */
export function buildValuationBreakdown(args: BuildValuationArgs): ValuationBreakdown {
  const notes: string[] = [];
  const floorInfo = parseUnitFloor(args.address, args.building);
  const floorAdj = floorAdjustmentPct(floorInfo, args.propertyType);
  const rawTimeWeighted = timeWeightedMarketEstimate(args.comps, args.areaM2, args.refDateIso);
  const timeWeightedPrice = rawTimeWeighted != null
    ? Math.round((rawTimeWeighted * (1 + floorAdj)) / 10_000) * 10_000
    : null;
  const floorAdjustedRule = args.ruleMarketPrice != null
    ? Math.round((args.ruleMarketPrice * (1 + floorAdj)) / 10_000) * 10_000
    : null;

  if (floorAdj !== 0 && floorInfo.label) {
    notes.push(`층수 보정(${floorInfo.label}): ${(floorAdj * 100).toFixed(0)}% 반영`);
  }

  const avmPoint = args.avm?.value != null && args.avm.value > 0 ? Math.round(args.avm.value) : null;
  const avmLow = args.avm?.valueLow != null && args.avm.valueLow > 0 ? Math.round(args.avm.valueLow) : null;
  const avmHigh = args.avm?.valueHigh != null && args.avm.valueHigh > 0 ? Math.round(args.avm.valueHigh) : null;
  const avmDivergencePct = (avmPoint != null && args.ruleMarketPrice != null && args.ruleMarketPrice > 0)
    ? Math.round(((avmPoint - args.ruleMarketPrice) / args.ruleMarketPrice) * 1000) / 1000
    : null;

  if (avmDivergencePct != null && Math.abs(avmDivergencePct) > 0.15) {
    notes.push(`AVM↔규칙 시세 괴리 ${(avmDivergencePct * 100).toFixed(1)}% — 비교군 오매칭 여부 재확인 권장`);
  }

  const askingCap = args.askingPriceCap != null && args.askingPriceCap > 0
    ? Math.round((args.askingPriceCap * 0.97) / 10_000) * 10_000
    : null;
  if (askingCap != null) {
    notes.push(`현재 급매 최저 호가 상한 캡(×0.97) 적용: ${(askingCap / 1e8).toFixed(2)}억`);
  }

  const incomeFloorValue = computeIncomeFloorValue(args.propertyType, args.rent);
  const landResidualFloor = computeLandResidualFloor(args.landPricePerSqm, args.areaM2, args.propertyType);
  const liquidity = computeLiquidityProfile(args.propertyType, args.comps.length, args.building);
  notes.push(`환금성 ${liquidity.grade}(최근 비교거래 ${args.comps.length}건) — 매도 급매 스프레드 ${(liquidity.haircutPct * 100).toFixed(1)}% 반영`);

  // 보수적 듀얼 앵커: (층수 보정 규칙가 · 시간가중가 · AVM Conformal 하한 · 급매 호가캡) 중 최솟값
  const anchors = [floorAdjustedRule, timeWeightedPrice, avmLow, askingCap]
    .filter((v): v is number => v != null && Number.isFinite(v) && v > 0);
  const dualAnchorConservativeValue = anchors.length > 0 ? Math.min(...anchors) : null;

  return {
    ruleMarketPrice: args.ruleMarketPrice,
    timeWeightedPrice,
    floorAdjustmentPct: floorAdj,
    floorLabel: floorInfo.label,
    avmPoint,
    avmLow,
    avmHigh,
    avmBasis: args.avm?.basis ?? null,
    avmDivergencePct,
    askingPriceCap: askingCap,
    incomeFloorValue,
    landResidualFloor,
    dualAnchorConservativeValue,
    liquidityGrade: liquidity.grade,
    liquidityHaircutPct: liquidity.haircutPct,
    compCount12m: args.comps.length,
    notes,
  };
}
