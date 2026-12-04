import { distributionAtBid, isSecuredClaim, type BidDistribution } from '../../pipeline/rights/engine.ts';
import type { RightsObj } from './api.ts';

/** 보수 가정에서 배당재원에서 먼저 빼는 집행비용 비율 — 권리분석 엔진의 인수금액 상단 가정과 같다. */
export const CONSERVATIVE_EXEC_COST_PCT = 0.02;

/** 표를 못 만든 매물에서도 위 권리분석이 이미 내고 있는 인수 위험 — 표가 없다는 것이 "인수 없음"으로 읽히지 않게 함께 띄운다. */
export interface StoredRisk {
  /** 저장된 총 인수금액(원). 없으면 0. */
  assumed: number;
  /** 대항력 임차인 경고(senior_tenant)가 있는지. */
  seniorTenant: boolean;
}

export type DistributionView =
  /** 권리분석이 아직 없다. */
  | { state: 'no_analysis' }
  /** 임차인도, 순위 배당에 들어갈 담보권도 없어 낼 표가 없다. */
  | { state: 'nothing_to_distribute'; storedRisk: StoredRisk }
  /** 임차인 보증금을 읽지 못해 계산하면 틀린 숫자가 나온다. */
  | { state: 'deposit_unreadable' }
  /** 임차인이 없고 담보권은 있으나 채권액을 하나도 몰라 표에 올릴 줄이 없다. */
  | { state: 'amounts_unknown'; claims: number; storedRisk: StoredRisk }
  | {
    state: 'ready';
    result: BidDistribution;
    /** 저장된 인수금액과 같은 조건(최저가·공제 없음)으로 다시 계산한 값이 다르면 그 값. 같으면 null. */
    storedMismatch: { stored: number; recomputed: number } | null;
    /** 등기 권리가 하나도 수집되지 않았다 — 임차인보다 앞선 담보권이 빠져 있을 수 있다. */
    noRegistry: boolean;
    /** 권리분석에는 대항력 임차인 경고가 있는데 계산에 쓴 임차인 내역에는 대항력 있는 임차인이 없다 — 인수금액이 적게 나온다. */
    unreflectedSeniorTenant: boolean;
  };

/** 상세 화면의 예상배당표가 무엇을 보여 줄지 정한다. */
export function distributionView(
  rights: RightsObj | null | undefined,
  bid: number,
  minBidPrice: number | null,
  conservative: boolean,
): DistributionView {
  if (!rights?.classified || !rights.tenants) return { state: 'no_analysis' };
  const { classified, tenants } = rights;
  const storedRisk: StoredRisk = {
    assumed: rights.assumed_amount ?? 0,
    seniorTenant: rights.red_flags?.some((f) => f.kind === 'senior_tenant') ?? false,
  };
  if (tenants.length === 0 && !classified.some((c) => isSecuredClaim(c.entry))) return { state: 'nothing_to_distribute', storedRisk };
  if (tenants.some((t) => t.tenant.depositParseFailed)) return { state: 'deposit_unreadable' };
  if (tenants.length === 0) {
    const secured = classified.filter((c) => isSecuredClaim(c.entry));
    if (secured.every((c) => !(c.entry.amount != null && c.entry.amount > 0))) return { state: 'amounts_unknown', claims: secured.length, storedRisk };
  }

  const result = distributionAtBid({ classified, tenants }, bid, conservative ? { executionCostPct: CONSERVATIVE_EXEC_COST_PCT } : {});
  let storedMismatch: { stored: number; recomputed: number } | null = null;
  if (rights.assumed_amount != null && minBidPrice != null && minBidPrice > 0) {
    const recomputed = distributionAtBid({ classified, tenants }, minBidPrice).assumedAmount;
    if (recomputed !== rights.assumed_amount) storedMismatch = { stored: rights.assumed_amount, recomputed };
  }
  return {
    state: 'ready', result, storedMismatch, noRegistry: classified.length === 0,
    unreflectedSeniorTenant: storedRisk.seniorTenant && result.tenants.every((t) => !t.hasOpposition),
  };
}
