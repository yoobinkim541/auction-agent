/**
 * 권리분석 결정형 rule engine.
 *
 * 설계 원칙: 우선순위/인수·소멸 로직은 100% 결정형 코드로 계산한다.
 * (LLM은 별도 단계에서 문서 추출과 인용·설명만 담당 — claude-verify.ts)
 *
 * 면책: 본 엔진의 산출은 참고용이며 법률자문이 아니다. 등기부·현황조사서·매각물건명세서의
 * 실제 기재와 다를 수 있고, 유치권 등 등기부 외 권리는 자동 판정이 불가하여 플래그만 한다.
 */

import type {
  RightsInput,
  RegistryEntry,
  RightKind,
  Tenant,
  ClassifiedRight,
  TenantAnalysis,
  DistributionLine,
  RedFlag,
  RightsAnalysisResult,
  Disposition,
} from '../../shared/types.ts';
import { evaluateSohaek, evaluateCommercialSohaek } from './sohaek-table.ts';

export const ENGINE_VERSION = '0.2.0';

// ── 날짜 유틸 (ISO YYYY-MM-DD) ───────────────────────────────────
function addDays(iso: string, n: number): string {
  const d = new Date(iso + 'T00:00:00Z');
  d.setUTCDate(d.getUTCDate() + n);
  return d.toISOString().slice(0, 10);
}
function maxDate(a: string | undefined, b: string | undefined): string | undefined {
  if (!a) return b;
  if (!b) return a;
  return a >= b ? a : b;
}

// ── 권리 종류 분류 ───────────────────────────────────────────────
/** 말소기준권리 후보 (최선순위 하나가 말소기준이 됨) */
const MALSO_CANDIDATES: ReadonlySet<RightKind> = new Set([
  'geunjeodang', 'jeodang', 'apryu', 'gaapryu', 'dambo_gadeungi', 'gyeongmae_gaesi',
]);
/** 배당으로 소멸하는 금전/담보 권리 (순위 무관 소멸) */
const MONEY_KINDS: ReadonlySet<RightKind> = new Set([
  'geunjeodang', 'jeodang', 'apryu', 'gaapryu', 'dambo_gadeungi', 'gyeongmae_gaesi',
]);
/** 담보물권(소액임차인 기준일 산정용) */
const SECURITY_KINDS: ReadonlySet<RightKind> = new Set([
  'geunjeodang', 'jeodang', 'dambo_gadeungi', 'jeonse',
]);

/** 등기 정렬: 접수일자 → 접수번호 → 순위번호 (오름차순 = 선순위 우선) */
export function compareEntries(a: RegistryEntry, b: RegistryEntry): number {
  if (a.receiptDate !== b.receiptDate) return a.receiptDate < b.receiptDate ? -1 : 1;
  const an = a.receiptNo ?? Number.MAX_SAFE_INTEGER;
  const bn = b.receiptNo ?? Number.MAX_SAFE_INTEGER;
  if (an !== bn) return an - bn;
  const ar = a.rankNo ?? Number.MAX_SAFE_INTEGER;
  const br = b.rankNo ?? Number.MAX_SAFE_INTEGER;
  return ar - br;
}

/** 말소기준권리 후보 판별 — 담보물권·(가)압류·담보가등기·경매개시 + 배당요구한 최선순위 전세권(민사집행법 제91조 제4항 후단) */
export function isMalsoCandidate(entry: RegistryEntry): boolean {
  if (MALSO_CANDIDATES.has(entry.kind)) return true;
  if (entry.kind === 'jeonse' && entry.demandedDistribution === true) return true;
  return false;
}

/** 등기부 갑구 소유권이전일 기준 전(前) 소유자 (가)압류 여부 판별 */
export function isPreviousOwnerSeizure(entry: RegistryEntry, registry: RegistryEntry[]): boolean {
  if (entry.kind !== 'gaapryu' && entry.kind !== 'apryu') return false;
  if (entry.isPreviousOwner === true) return true;
  const transfers = registry
    .filter((e) => e.kind === 'soyugwon')
    .sort(compareEntries);
  if (transfers.length === 0) return false;
  const latestTransfer = transfers[transfers.length - 1]!;
  return compareEntries(entry, latestTransfer) < 0;
}

/** 말소기준권리 = 후보 중 최선순위 (전소유자 가압류는 소멸기준에서 보수 제외) */
export function findMalsoBasis(registry: RegistryEntry[]): RegistryEntry | null {
  const candidates = registry
    .filter((e) => isMalsoCandidate(e) && !isPreviousOwnerSeizure(e, registry))
    .sort(compareEntries);
  return candidates[0] ?? null;
}

/** 첫 담보물권 설정일 (소액임차인 시행령 버전 선택용) */
function firstSecurityDate(registry: RegistryEntry[]): string | null {
  const secs = registry.filter((e) => SECURITY_KINDS.has(e.kind)).sort(compareEntries);
  return secs[0]?.receiptDate ?? null;
}

// ── 인수/소멸 분류 ───────────────────────────────────────────────
function classifyOne(
  entry: RegistryEntry,
  malso: RegistryEntry | null,
  registry: RegistryEntry[],
): { disposition: Disposition; reason: string } {
  if (isPreviousOwnerSeizure(entry, registry)) {
    return {
      disposition: 'assumed',
      reason: '전(前) 소유자에 대한 선순위 (가)압류 — 매각으로 소멸하지 않고 인수 조건으로 매각될 위험(명세서·등기부 확인 필수)',
    };
  }
  if (malso && entry === malso) {
    return entry.kind === 'jeonse'
      ? { disposition: 'extinguished', reason: '말소기준권리(배당요구한 최선순위 전세권, 민사집행법 §91④) — 매각으로 소멸' }
      : { disposition: 'extinguished', reason: '말소기준권리 — 매각으로 소멸' };
  }
  if (MONEY_KINDS.has(entry.kind)) {
    return { disposition: 'extinguished', reason: '담보물권·(가)압류 등 금전권리는 배당 후 소멸' };
  }
  if (entry.kind === 'cheolgeo_gacheobun') {
    return { disposition: 'assumed', reason: '건물철거·토지인도 가처분은 순위와 무관하게 인수' };
  }
  const senior = malso === null ? true : compareEntries(entry, malso) < 0;

  if (entry.kind === 'jeonse') {
    if (senior) {
      return entry.demandedDistribution
        ? { disposition: 'extinguished', reason: '선순위 전세권이나 배당요구하여 소멸' }
        : { disposition: 'assumed', reason: '선순위 전세권(배당요구 없음) — 인수' };
    }
    return { disposition: 'extinguished', reason: '후순위 전세권 — 소멸' };
  }

  // 지상권/지역권/(보전)가등기/환매/임차권/가처분/기타 비금전권리
  if (senior) {
    return { disposition: 'assumed', reason: '말소기준권리보다 선순위 — 인수' };
  }
  return { disposition: 'extinguished', reason: '말소기준권리보다 후순위 — 소멸' };
}

// ── 임차인 분석 ─────────────────────────────────────────────────
function analyzeTenant(
  t: Tenant,
  malsoDate: string | null,
  address: string,
  secDate: string | null,
  demandDeadline: string | undefined,
): TenantAnalysis {
  const notes: string[] = [];
  if (t.depositParseFailed) notes.push('보증금 파싱 실패 — 원본 확인 전 금액·입찰가 산정 보류');
  // 대항요건: 점유(인도) + 전입신고 → 익일 0시 대항력 발생.
  // 단, 임차권등기명령 등기(주임법 제3조의3)를 마친 임차인은 퇴거(미점유) 후에도 대항력·우선변제권 유지.
  const reqDate = maxDate(t.occupancyDate, t.moveInDate);
  const hasRequisites = (t.occupied || t.hasLeaseRegistration === true) && !!t.moveInDate && !!reqDate;
  const oppositionDate = hasRequisites && reqDate ? addDays(reqDate, 1) : null;

  // 대항력: 발생일이 말소기준일 이하(같은 날이면 0시 규칙으로 임차인 우선)
  let hasOpposition = false;
  if (oppositionDate) {
    hasOpposition = malsoDate === null ? true : oppositionDate <= malsoDate;
  }
  if (!t.moveInDate) notes.push('전입신고일 미상 — 대항력 판단 불가(보수적으로 무대항력 처리)');
  if (!t.occupied && t.hasLeaseRegistration === true) {
    notes.push('임차권등기명령 완료 임차인 — 퇴거(미점유) 후에도 대항력·우선변제권 유지(주임법 §3의3)');
  } else if (!t.occupied) {
    notes.push('점유 미확인 — 대항요건 불충족');
  }

  // 우선변제권: 대항요건 + 확정일자
  const hasPriorityRepayment = hasRequisites && !!t.fixedDate;
  const priorityDate = hasPriorityRepayment ? maxDate(oppositionDate ?? undefined, t.fixedDate) ?? null : null;
  if (hasRequisites && !t.fixedDate) notes.push('확정일자 없음 — 우선변제권 없음(최우선변제만 가능)');

  // 최우선변제(소액임차인) — 담보물권 최초 설정일 기준 (상가는 환산보증금 상임법 분기)
  const baseDate = secDate ?? malsoDate ?? oppositionDate ?? '2023-02-21';
  const sohaek = t.isCommercial
    ? evaluateCommercialSohaek(t.deposit, t.monthlyRent ?? 0, address, baseDate)
    : evaluateSohaek(t.deposit, address, baseDate);
  if (t.isCommercial) {
    const conv = t.deposit + Math.max(0, t.monthlyRent ?? 0) * 100;
    notes.push(`상가임대차 환산보증금 ${won(conv)} 기준 소액임차인 판정(상임법)`);
  }
  if (!sohaek.tierCertain) notes.push(`지역등급(${sohaek.tier}) 추정 — 소액임차인 기준 검증 필요`);

  // 배당요구 적법성 (종기 이내). 임차권등기명령 임차인은 별도 배당요구 없이 당연배당 대상(판례).
  let validDemand = t.demandedDistribution || t.hasLeaseRegistration === true;
  if (t.demandedDistribution && demandDeadline && t.demandDate) {
    validDemand = t.demandDate <= demandDeadline;
    if (!validDemand) notes.push('배당요구가 종기 이후 — 배당 제외(대항력 있으면 전액 인수)');
  }

  return {
    tenant: t,
    oppositionDate,
    hasOpposition,
    hasPriorityRepayment,
    priorityDate,
    isSmallTenant: sohaek.isSmallTenant,
    minPriorityAmount: sohaek.maxPriority,
    validDemand,
    notes,
  };
}

// ── 배당 시뮬레이션 ──────────────────────────────────────────────
interface DistResult {
  lines: DistributionLine[];
  distributedToTenant: Map<Tenant, number>;
}
export interface DistributionOptions {
  /** 집행비용 공제율 (0~0.05). 기본 0(기존 호환). 보수 상한 시 0.02 적용. */
  executionCostPct?: number;
  /** 당해세·선순위 조세채권 추정 공제액(원). 기본 0. */
  seniorTaxReserve?: number;
  /** 근저당 채권최고액 대비 실제 채권액 비율(기본 1.0=채권최고액 전액, 낙관 0.83). */
  mortgageActualRatio?: number;
  /** 채권액을 모르는 담보권(근저당·저당·배당요구 전세권)에 넣을 금액(원). 기본 0 — 배당에서 빠진다. */
  unknownClaimAmount?: number;
}

function simulateDistribution(
  available: number,
  registry: RegistryEntry[],
  tenants: TenantAnalysis[],
  opts: DistributionOptions = {},
): DistResult {
  const lines: DistributionLine[] = [];
  const distributedToTenant = new Map<Tenant, number>();
  const execPct = Math.max(0, Math.min(0.1, opts.executionCostPct ?? 0));
  const execCost = Math.round(Math.max(0, available) * execPct);
  // 조세 예비는 집행비용을 뺀 배당재원을 넘지 못한다(줄 합계가 배당재원을 넘지 않게).
  const taxReserve = Math.min(Math.max(0, opts.seniorTaxReserve ?? 0), Math.max(0, available - execCost));
  const mortgageRatio = Math.max(0.5, Math.min(1.2, opts.mortgageActualRatio ?? 1.0));
  let pool = Math.max(0, available - execCost - taxReserve);
  let rank = 0;

  if (execCost > 0) {
    lines.push({ rank: ++rank, label: '경매 집행비용(추정)', amount: execCost, basis: `배당재원의 ${(execPct * 100).toFixed(1)}%` });
  }
  if (taxReserve > 0) {
    lines.push({ rank: ++rank, label: '당해세·조세채권(예비)', amount: taxReserve, basis: '선순위 조세 보수 예비' });
  }

  // 1순위: 최우선변제(소액임차인). 배당재원(집행비용 공제 후)의 1/2 한도.
  const smallCap = Math.floor(Math.max(0, pool) / 2);
  let smallUsed = 0;
  for (const ta of tenants) {
    if (ta.isSmallTenant && ta.validDemand && ta.minPriorityAmount > 0) {
      const pay = Math.min(ta.minPriorityAmount, pool, smallCap - smallUsed);
      if (pay > 0) {
        pool -= pay;
        smallUsed += pay;
        distributedToTenant.set(ta.tenant, (distributedToTenant.get(ta.tenant) ?? 0) + pay);
        lines.push({
          rank: ++rank,
          label: '최우선변제(소액임차인)',
          claimant: ta.tenant.name,
          amount: pay,
          basis: `보증금 ${won(ta.tenant.deposit)} / 최우선 한도 ${won(ta.minPriorityAmount)}`,
        });
      }
    }
  }

  // 2순위: 확정일자부 임차인 + 담보물권(근저당·저당·배당요구 전세권)을 일자 순 배당.
  // 동일자 채권은 안분배당(pro-rata)으로 근사해 순서 편향 방지.
  type Claim = { date: string; label: string; claimant?: string; amount: number; tenant?: Tenant };
  const claims: Claim[] = [];
  for (const ta of tenants) {
    if (ta.hasPriorityRepayment && ta.validDemand && ta.priorityDate) {
      const already = distributedToTenant.get(ta.tenant) ?? 0;
      const remain = Math.max(0, ta.tenant.deposit - already);
      if (remain > 0) {
        claims.push({ date: ta.priorityDate, label: '확정일자부 임차인 우선변제', claimant: ta.tenant.name, amount: remain, tenant: ta.tenant });
      }
    }
  }
  const unknownAmt = Math.max(0, opts.unknownClaimAmount ?? 0);
  for (const e of registry) {
    if (!isSecuredClaim(e)) continue;
    const known = hasKnownAmount(e);
    const label = `${e.kind === 'jeonse' ? '배당요구 전세권' : kindLabel(e.kind)} 배당${known ? '' : ' (채권액 미상 — 가정)'}`;
    const amount = !known ? unknownAmt : e.kind === 'jeonse' ? e.amount! : Math.round(e.amount! * mortgageRatio);
    claims.push({ date: e.receiptDate, label, claimant: e.holder, amount });
  }
  claims.sort((a, b) => (a.date < b.date ? -1 : a.date > b.date ? 1 : 0));

  let i = 0;
  while (i < claims.length && pool > 0) {
    const groupDate = claims[i]!.date;
    let j = i + 1;
    while (j < claims.length && claims[j]!.date === groupDate) j++;
    const group = claims.slice(i, j).filter((c) => c.amount > 0);
    const groupTotal = group.reduce((s, c) => s + c.amount, 0);
    const unbounded = group.filter((c) => !Number.isFinite(c.amount));
    if (unbounded.length > 0) {
      // 상한을 모르는 채권(unknownClaimAmount = Infinity)이 낀 순위: 남은 배당재원을 그 채권들이 모두 가져가고
      // 같은 날짜의 다른 채권 몫은 0 으로 본다(다른 채권에 가장 불리한 가정).
      const share = Math.floor(pool / unbounded.length);
      unbounded.forEach((c, k) => {
        const pay = k === unbounded.length - 1 ? pool - share * k : share;
        if (pay <= 0) return;
        if (c.tenant) distributedToTenant.set(c.tenant, (distributedToTenant.get(c.tenant) ?? 0) + pay);
        lines.push({ rank: ++rank, label: c.label, claimant: c.claimant, amount: pay, basis: `채권액 미상 — 남은 배당재원 전부로 가정 (${c.date})` });
      });
      pool = 0;
    } else if (groupTotal > 0) {
      if (pool >= groupTotal) {
        for (const c of group) {
          pool -= c.amount;
          if (c.tenant) distributedToTenant.set(c.tenant, (distributedToTenant.get(c.tenant) ?? 0) + c.amount);
          lines.push({ rank: ++rank, label: c.label, claimant: c.claimant, amount: c.amount, basis: `설정/확정일 ${c.date}` });
        }
      } else {
        const ratio = pool / groupTotal;
        let allocated = 0;
        for (let k = 0; k < group.length; k++) {
          const c = group[k]!;
          const pay = k === group.length - 1 ? Math.max(0, pool - allocated) : Math.floor(c.amount * ratio);
          allocated += pay;
          if (pay <= 0) continue;
          if (c.tenant) distributedToTenant.set(c.tenant, (distributedToTenant.get(c.tenant) ?? 0) + pay);
          lines.push({ rank: ++rank, label: c.label, claimant: c.claimant, amount: pay, basis: `동일자 안분배당 (${c.date})` });
        }
        pool = 0;
      }
    }
    i = j;
  }

  return { lines, distributedToTenant };
}

// ── 인수금액 산정 ───────────────────────────────────────────────
function computeAssumed(
  classified: ClassifiedRight[],
  tenants: TenantAnalysis[],
  dist: DistResult,
): { total: number; breakdown: { label: string; amount: number; reason: string }[] } {
  const breakdown: { label: string; amount: number; reason: string }[] = [];
  let total = 0;

  // 대항력 임차인의 미회수 보증금 인수
  for (const ta of tenants) {
    if (!ta.hasOpposition) continue;
    const paid = dist.distributedToTenant.get(ta.tenant) ?? 0;
    const unrecovered = Math.max(0, ta.tenant.deposit - paid);
    if (unrecovered > 0) {
      total += unrecovered;
      breakdown.push({
        label: `대항력 임차인 보증금 인수${ta.tenant.name ? ` (${ta.tenant.name})` : ''}`,
        amount: unrecovered,
        reason: ta.validDemand
          ? '대항력 있는 임차인의 배당 부족분을 매수인이 인수'
          : ta.tenant.demandedDistribution
            ? '대항력 있으나 배당요구가 종기 이후라 배당 제외 — 보증금 전액 매수인 인수'
            : '대항력 있으나 배당요구 없음 — 보증금 전액 매수인 인수',
      });
    }
  }

  // 인수되는 전세권(배당요구 없는 선순위 전세권 등) 및 전소유자 가압류
  for (const c of classified) {
    if (c.disposition !== 'assumed') continue;
    if (c.entry.kind === 'jeonse') {
      const amt = c.entry.amount ?? 0;
      total += amt;
      breakdown.push({ label: '선순위 전세권 인수', amount: amt, reason: c.reason });
    } else if ((c.entry.kind === 'gaapryu' || c.entry.kind === 'apryu') && (c.entry.amount ?? 0) > 0) {
      const amt = c.entry.amount ?? 0;
      total += amt;
      breakdown.push({ label: '전(前) 소유자 (가)압류 인수 위험', amount: amt, reason: c.reason });
    }
    // 가등기/지상권/가처분 등은 금액 환산이 어려워 레드플래그로 처리(금액 0)
  }

  return { total, breakdown };
}

/**
 * 선순위 소액 말소기준권리의 대위변제(임차인 승격) 함정 탐지.
 * 말소기준권리 채권액이 극히 소액인데 그 뒤에 고액 후순위 임차인이 있으면,
 * 임차인 또는 이해관계인이 말소기준권리를 대위변제해 말소시켜 임차인이 선순위 대항력을 취득할 수 있다.
 */
export function detectSubrogationTrap(
  malso: RegistryEntry | null,
  tenants: TenantAnalysis[],
  appraisalValue: number | undefined,
): RightsAnalysisResult['subrogationRisk'] {
  if (!malso || malso.amount == null || malso.amount <= 0) return null;
  const juniorWithRequisites = tenants.filter((ta) => !ta.hasOpposition && ta.oppositionDate !== null && ta.tenant.deposit > 0);
  if (juniorWithRequisites.length === 0) return null;
  const juniorTotal = juniorWithRequisites.reduce((s, ta) => s + ta.tenant.deposit, 0);
  const smallAbsolute = malso.amount <= 50_000_000;
  const smallRelative = appraisalValue != null && appraisalValue > 0 && malso.amount <= appraisalValue * 0.15;
  if ((smallAbsolute || smallRelative) && juniorTotal >= Math.max(50_000_000, malso.amount * 2)) {
    return {
      malsoAmount: malso.amount,
      juniorTenantDeposits: juniorTotal,
      reason: `말소기준권리(${kindLabel(malso.kind)} ${won(malso.amount)})가 후순위 임차인 보증금 합계(${won(juniorTotal)})에 비해 소액 — 대위변제로 기준권리가 말소되면 후순위 임차인이 선순위 대항력으로 승격할 함정 존재`,
    };
  }
  return null;
}

/** 2계층 법적 리스크 분류 — 소유권 상실·멸실(헤지 불가) vs 금액 상한 산정 가능 리스크 */
export function classifyRiskTiers(
  classified: ClassifiedRight[],
  tenants: TenantAnalysis[],
  redFlags: RedFlag[],
  assumedAmount: number,
  notes: string[],
): NonNullable<RightsAnalysisResult['riskTiers']> {
  const unhedgeable: string[] = [];
  const quantifiable: { label: string; estimatedCapWon: number | null; basis: string }[] = [];
  const noteText = notes.join(' ');

  for (const f of redFlags) {
    if (f.kind === 'senior_gadeungi' || f.kind === 'cheolgeo_gacheobun' || f.kind === 'beopjeong_jisangwon' || f.kind === 'yuchigwon') {
      unhedgeable.push(f.message.split(' — ')[0]!);
    } else if (f.kind === 'daejigwon_mideungi' || f.kind === 'toji_byeoldo_deungi') {
      quantifiable.push({ label: f.message.split(' — ')[0]!, estimatedCapWon: null, basis: '토지 등기·대지권 가액 확인 후 상한 산정 필요' });
    } else if (f.kind === 'subrogation_trap') {
      const juniorDeposits = tenants.filter((t) => !t.hasOpposition).reduce((s, t) => s + t.tenant.deposit, 0);
      quantifiable.push({ label: '대위변제 승격 최악 인수액', estimatedCapWon: juniorDeposits, basis: '후순위 임차인 보증금 전액 인수 가정' });
    }
  }
  for (const c of classified) {
    if (c.disposition === 'assumed' && c.entry.kind === 'hwanmae') {
      unhedgeable.push('선순위 환매특약등기');
    }
  }
  if (assumedAmount > 0) {
    quantifiable.push({ label: '확정·추정 권리 인수금액', estimatedCapWon: assumedAmount, basis: '입찰가에서 직접 차감 가능' });
  }
  if (/위반건축물|위법건축물|무단증축/.test(noteText)) {
    quantifiable.push({ label: '위반건축물 원상복구·이행강제금', estimatedCapWon: 15_000_000, basis: '일반 주거 원상복구·연간 이행강제금 보수 예비(건축물대장 확인 필수)' });
  }
  if (/관리비\s*(체납|미납|연체)|체납\s*관리비/.test(noteText)) {
    quantifiable.push({ label: '체납 관리비 공용부분 승계', estimatedCapWon: 3_000_000, basis: '판례상 공용부분만 승계(관리사무소 조회로 확정)' });
  }

  return { unhedgeable: [...new Set(unhedgeable)], quantifiable };
}

// ── 레드플래그 스캔 ─────────────────────────────────────────────
function scanRedFlags(
  notes: string[],
  classified: ClassifiedRight[],
  tenants: TenantAnalysis[],
  registry: RegistryEntry[],
  subrogationRisk: RightsAnalysisResult['subrogationRisk'],
): RedFlag[] {
  const flags: RedFlag[] = [];
  const text = notes.join(' ');
  const add = (kind: RedFlag['kind'], severity: RedFlag['severity'], message: string, needsHumanReview: boolean) =>
    flags.push({ kind, severity, message, needsHumanReview });

  if (/유치권/.test(text)) add('yuchigwon', 'danger', '유치권 신고/주장 존재 — 인수 위험, 별도 검토 필수', true);
  // 명세서의 지상권 개요란(민사집행법 제105조 제1항 제4호)에 법원이 '해당사항없음'으로 적은 것은 위험 기재가 아니다.
  // 그 문구만 걷어 내고 본다 — 다른 칸에 법정지상권 언급이 있으면 그대로 표시된다.
  if (/법정지상권|지상권.*여지|관습.*지상권/.test(text.replace(/법정지상권\s*:\s*해당\s*사항\s*없음/g, ''))) add('beopjeong_jisangwon', 'danger', '법정지상권 성립 여지 — 토지/건물 별도 검토 필요', true);
  if (/분묘|묘지/.test(text)) add('bunmyo_gijigwon', 'warn', '분묘기지권 가능성', true);
  if (/대지권\s*미등기|대지권\s*없음|대지권\s*미정리/.test(text)) add('daejigwon_mideungi', 'danger', '대지권 미등기 — 토지 별도 권리 확인 필요', true);
  if (/토지별도등기/.test(text)) add('toji_byeoldo_deungi', 'danger', '토지별도등기 — 토지상 권리 인수 위험', true);
  if (/제시\s*외|제시외/.test(text)) add('jesioe_building', 'warn', '제시외 건물 존재 — 일괄/제외 여부 확인', false);
  if (/농지취득|농취|농지자격/.test(text)) add('nongchi', 'warn', '농지취득자격증명 필요 가능성', false);
  // 목록 표기 "대항력있는임차인": 엔진이 이미 임차인 분석에서 대항력을 탐지했으면 중복 등록 방지.
  // 엔진이 탐지하지 못한 경우(등기 미수집/불완전)에만 needsHumanReview=true로 escalate.
  const engineFoundSenior = tenants.some((ta) => ta.hasOpposition);
  if (/대항력\s*있는\s*임차인/.test(text)) {
    if (engineFoundSenior) {
      // 엔진이 이미 분석한 경우 — 중복 등록 안 함(아래 for 루프에서 처리됨)
    } else {
      add('senior_tenant', 'danger', '목록상 대항력 있는 임차인 표기 — 등기/명세서 확인 필요(엔진 미탐지: 등기 불완전 가능성)', true);
    }
  }

  for (const ta of tenants) {
    if (ta.hasOpposition) {
      add('senior_tenant', 'danger', `선순위 대항력 임차인 존재 — 보증금 인수 위험${ta.tenant.name ? ` (${ta.tenant.name})` : ''}`, false);
    }
  }
  for (const c of classified) {
    if (c.disposition === 'assumed' && c.entry.kind === 'bowjeon_gadeungi') {
      add('senior_gadeungi', 'danger', '선순위 (보전)가등기 — 소유권 상실 위험, 검토 필수', true);
    }
    if (c.entry.kind === 'cheolgeo_gacheobun') {
      add('cheolgeo_gacheobun', 'danger', '건물철거 가처분 — 건물 철거 위험', true);
    }
    if (isPreviousOwnerSeizure(c.entry, registry)) {
      add('prev_owner_gaapryu', 'danger', '전(前) 소유자 선순위 (가)압류 — 매각으로 소멸하지 않고 인수 위험, 검토 필수', true);
    }
  }
  if (subrogationRisk) {
    add('subrogation_trap', 'warn', subrogationRisk.reason, true);
  }
  return flags;
}

/** 순위 배당에 참여하는 담보권 — 근저당·저당·배당요구한 전세권. */
export function isSecuredClaim(e: RegistryEntry): boolean {
  return e.kind === 'geunjeodang' || e.kind === 'jeodang' || (e.kind === 'jeonse' && e.demandedDistribution === true);
}
function hasKnownAmount(e: RegistryEntry): boolean {
  return e.amount != null && e.amount > 0;
}

/** 한 입찰가에서의 예상 배당 결과. */
export interface BidDistribution {
  bidPrice: number;
  /** 순위별 배당 — 채권액 미상 담보권은 0원으로 본 경우(임차인에게 가장 유리한 가정). */
  lines: DistributionLine[];
  /** 표에 올린 채권을 다 주고 남는 금액 — (가)압류·일반채권·소유자 몫. 순위 계산을 하지 않는다. */
  surplus: number;
  tenants: {
    name?: string;
    deposit: number;
    paid: number;
    /** 채권액 미상 담보권이 배당재원을 먼저 다 가져간다고 본 경우의 배당액. 미상 담보권이 없으면 paid 와 같다. */
    paidWorst: number;
    /** 대항력 — true 면 못 받은 보증금을 매수인이 인수한다. */
    hasOpposition: boolean;
    validDemand: boolean;
    /** 배당요구를 했는지 — validDemand 가 false 인데 이 값이 true 면 종기를 넘긴 배당요구다. */
    demandedDistribution: boolean;
    /** 임차인 판정에 붙은 메모(소액임차인 기준 추정 등). */
    notes: string[];
  }[];
  assumedAmount: number;
  /** 채권액 미상 담보권 최악 가정에서의 인수금액. assumedAmount 이상. */
  assumedWorst: number;
  breakdown: { label: string; amount: number; reason: string }[];
  /** 채권액을 모르는 담보권 수 — 0 이 아니면 lines·assumedAmount 는 하한이다. */
  unknownAmountClaims: number;
}

/**
 * 저장된 권리분석(분류·임차인 판정)으로 입찰가별 예상 배당을 낸다.
 * 인수·소멸 분류와 임차인 요건 판정은 입찰가와 무관하므로 다시 하지 않는다.
 */
export function distributionAtBid(
  rights: Pick<RightsAnalysisResult, 'classified' | 'tenants'>,
  bidPrice: number,
  opts: Omit<DistributionOptions, 'unknownClaimAmount'> = {},
): BidDistribution {
  const bid = Number.isFinite(bidPrice) ? Math.max(0, Math.floor(bidPrice)) : 0;
  const registry = rights.classified.map((c) => c.entry);
  const unknownAmountClaims = registry.filter((e) => isSecuredClaim(e) && !hasKnownAmount(e)).length;
  const base = simulateDistribution(bid, registry, rights.tenants, { ...opts, unknownClaimAmount: 0 });
  // 최악 가정: 미상 담보권의 채권액에 상한이 없다고 본다 — 그 순위에서 배당재원이 끝난다(같은 날짜의 임차인 몫도 0).
  const worst = unknownAmountClaims > 0
    ? simulateDistribution(bid, registry, rights.tenants, { ...opts, unknownClaimAmount: Number.POSITIVE_INFINITY })
    : base;
  const { total, breakdown } = computeAssumed(rights.classified, rights.tenants, base);
  const assumedWorst = worst === base ? total : computeAssumed(rights.classified, rights.tenants, worst).total;
  return {
    bidPrice: bid,
    lines: base.lines,
    surplus: bid - base.lines.reduce((s, l) => s + l.amount, 0),
    tenants: rights.tenants.map((ta) => ({
      name: ta.tenant.name,
      deposit: ta.tenant.deposit,
      paid: base.distributedToTenant.get(ta.tenant) ?? 0,
      paidWorst: worst.distributedToTenant.get(ta.tenant) ?? 0,
      hasOpposition: ta.hasOpposition,
      validDemand: ta.validDemand,
      demandedDistribution: ta.tenant.demandedDistribution,
      notes: ta.notes ?? [],
    })),
    assumedAmount: total,
    assumedWorst,
    breakdown,
    unknownAmountClaims,
  };
}

/**
 * 입찰가 B에 연동된 배당 시뮬레이션 → 해당 입찰가에서의 실제 낙찰자 인수금액 산출.
 * 대항력 있는 임차인이 배당요구를 한 경우, 입찰가 B가 높아질수록 임차인 배당액이 늘어 인수금액이 감소한다.
 */
export function simulateAssumedAtBid(
  input: RightsInput,
  bidPrice: number,
  opts: DistributionOptions = {},
): { assumedAmount: number; breakdown: { label: string; amount: number; reason: string }[]; distribution: DistributionLine[] } {
  const registry = [...input.registry].sort(compareEntries);
  const malso = findMalsoBasis(registry);
  const malsoDate = malso?.receiptDate ?? null;
  const classified: ClassifiedRight[] = registry
    .filter((e) => e.kind !== 'soyugwon')
    .map((e) => ({ entry: e, ...classifyOne(e, malso, registry) }));
  const secDate = firstSecurityDate(registry);
  const tenants = input.tenants.map((t) =>
    analyzeTenant(t, malsoDate, input.listing.address, secDate, input.listing.demandDeadline),
  );
  const dist = simulateDistribution(Math.max(0, bidPrice), registry, tenants, opts);
  const { total, breakdown } = computeAssumed(classified, tenants, dist);
  return { assumedAmount: total, breakdown, distribution: dist.lines };
}

/**
 * 입찰가 연동 배당(Assumed(B))을 고려한 최대 안전 입찰가 이분 탐색.
 * 총취득비용(B) = B + 취득세(B) + fixedNonTaxCosts + Assumed(B) <= conservativeValue * (1 - targetMarginPct)
 * 를 만족하는 최대 B를 찾는다. (B가 커져도 B + Assumed(B)는 단조 비감소이므로 이분 탐색이 성립한다.)
 */
export function solveBidAwareMaxSafeBid(args: {
  rightsInput: RightsInput;
  conservativeValue: number;
  targetMarginPct: number;
  taxRatePctAtBid: (bid: number) => number;
  fixedNonTaxCosts: number;
  distributionOpts?: DistributionOptions;
}): { maxSafeBid: number; assumedAtMaxBid: number } {
  const ceiling = args.conservativeValue * (1 - args.targetMarginPct);
  if (!Number.isFinite(ceiling) || ceiling <= args.fixedNonTaxCosts) {
    return { maxSafeBid: 0, assumedAtMaxBid: simulateAssumedAtBid(args.rightsInput, 0, args.distributionOpts).assumedAmount };
  }
  const totalAt = (bid: number) => {
    const taxRate = Math.max(0, args.taxRatePctAtBid(bid)) / 100;
    const { assumedAmount } = simulateAssumedAtBid(args.rightsInput, bid, args.distributionOpts);
    return { total: bid * (1 + taxRate) + args.fixedNonTaxCosts + assumedAmount, assumedAmount };
  };
  let lo = 0;
  let hi = Math.floor(ceiling);
  if (totalAt(0).total > ceiling) {
    return { maxSafeBid: 0, assumedAtMaxBid: totalAt(0).assumedAmount };
  }
  while (hi - lo > 10_000) {
    const mid = Math.floor((lo + hi) / 2);
    if (totalAt(mid).total <= ceiling) lo = mid;
    else hi = mid - 1;
  }
  const rounded = Math.floor(lo / 10_000) * 10_000;
  return { maxSafeBid: Math.max(0, rounded), assumedAtMaxBid: totalAt(rounded).assumedAmount };
}

// ── 메인 ────────────────────────────────────────────────────────
export function analyzeRights(input: RightsInput): RightsAnalysisResult {
  const warnings: string[] = [];
  const depositParseFailed = input.tenants.some((tenant) => tenant.depositParseFailed);
  if (depositParseFailed) warnings.push('임차인 보증금 파싱 실패 — 원본 확인 전 인수금액·입찰가 산정 보류');
  const registry = [...input.registry].sort(compareEntries);

  const malso = findMalsoBasis(registry);
  const malsoDate = malso?.receiptDate ?? null;
  if (!malso) warnings.push('말소기준권리 후보(저당/근저당/(가)압류/담보가등기/경매개시/배당요구 전세권)가 없음 — 모든 비금전권리를 인수로 보수 처리');

  // 매각물건명세서 최선순위 설정일자와 교차검증
  if (input.statementSeniorDate && malsoDate && input.statementSeniorDate !== malsoDate) {
    warnings.push(`말소기준일(${malsoDate})이 명세서 최선순위 설정일자(${input.statementSeniorDate})와 불일치 — 등기 재확인 필요`);
  }

  // 분류 (소유권 항목은 제외)
  const classified: ClassifiedRight[] = registry
    .filter((e) => e.kind !== 'soyugwon')
    .map((e) => ({ entry: e, ...classifyOne(e, malso, registry) }));

  // 집합건물인데 토지등기 누락 시 경고
  if (input.listing.isCollectiveBuilding && !input.landRegistry) {
    warnings.push('집합건물이나 토지 등기부 미제공 — 토지별도등기/대지권 확인 권장');
  }

  // 임차인
  const secDate = firstSecurityDate(registry);
  const tenants = input.tenants.map((t) =>
    analyzeTenant(t, malsoDate, input.listing.address, secDate, input.listing.demandDeadline),
  );

  // 배당 시뮬 (최저매각가 기준 + 집행비용/채권최고액 변동 보수 구간)
  const baseBid = input.listing.minBidPrice ?? 0;
  const dist = simulateDistribution(baseBid, registry, tenants);
  const { total: assumedAmount, breakdown: assumedBreakdown } = computeAssumed(classified, tenants, dist);

  const distLow = simulateDistribution(baseBid, registry, tenants, { executionCostPct: 0, mortgageActualRatio: 0.83 });
  const distHigh = simulateDistribution(baseBid, registry, tenants, { executionCostPct: 0.02, mortgageActualRatio: 1.0 });
  const lowAssumed = computeAssumed(classified, tenants, distLow).total;
  const highAssumed = computeAssumed(classified, tenants, distHigh).total;
  const assumedRange = (lowAssumed !== assumedAmount || highAssumed !== assumedAmount || assumedAmount > 0)
    ? {
      low: Math.min(lowAssumed, assumedAmount),
      base: assumedAmount,
      high: Math.max(highAssumed, assumedAmount),
      basis: '하단: 근저당 원금 83% 가정 / 상단: 집행비용 2%·채권최고액 100% 보수 가정',
    }
    : undefined;

  // 대위변제 함정 탐지
  const subrogationRisk = detectSubrogationTrap(malso, tenants, input.listing.appraisalValue);
  if (subrogationRisk) warnings.push(subrogationRisk.reason);

  // 레드플래그
  const redFlags = scanRedFlags(input.notes ?? [], classified, tenants, registry, subrogationRisk);
  const riskTiers = classifyRiskTiers(classified, tenants, redFlags, assumedAmount, input.notes ?? []);

  // 위험등급
  // 일부 경고(말소기준 불일치/부재)는 caution을 유발하지만, "집합건물 토지등기 미제공" 같은
  // 일반 정보성 경고는 표시만 하고 등급을 끌어내리지 않는다(아파트가 늘 caution이 되는 것 방지).
  const substantiveWarn = warnings.some((w) => w.includes('불일치') || w.includes('말소기준권리 후보'));
  const needsReview = depositParseFailed || redFlags.some((f) => f.needsHumanReview);
  const hasDanger = redFlags.some((f) => f.severity === 'danger');
  const hasWarn = redFlags.some((f) => f.severity === 'warn') || substantiveWarn;
  let riskGrade: RightsAnalysisResult['riskGrade'];
  if (needsReview) riskGrade = 'review_required';
  else if (assumedAmount > 0 || hasDanger) riskGrade = 'risky';
  else if (hasWarn) riskGrade = 'caution';
  else riskGrade = 'clean';

  const isClean = assumedAmount === 0 && !hasDanger && !needsReview;

  return {
    caseNo: input.listing.caseNo,
    malsoBasis: {
      entry: malso,
      date: malsoDate,
      note: malso ? `${kindLabel(malso.kind)} (${malsoDate})` : '말소기준권리 없음',
    },
    classified,
    tenants,
    distribution: dist.lines,
    assumedAmount,
    assumedBreakdown,
    assumedRange,
    subrogationRisk,
    riskTiers,
    maxSafeBid: null, // 시세 확보 후 입지/점수 단계에서 산정
    redFlags,
    riskGrade,
    isClean,
    warnings,
    engineVersion: ENGINE_VERSION,
  };
}

// ── 표시용 라벨 ─────────────────────────────────────────────────
export function kindLabel(kind: RightKind): string {
  const m: Record<RightKind, string> = {
    geunjeodang: '근저당권', jeodang: '저당권', apryu: '압류', gaapryu: '가압류',
    dambo_gadeungi: '담보가등기', gyeongmae_gaesi: '경매개시결정등기', jeonse: '전세권',
    bowjeon_gadeungi: '소유권이전청구권가등기', imchagwon: '주택임차권', jisangwon: '지상권',
    jiyeokgwon: '지역권', hwanmae: '환매특약', gacheobun: '가처분',
    cheolgeo_gacheobun: '건물철거가처분', sintak: '신탁', soyugwon: '소유권', other: '기타',
  };
  return m[kind];
}
function won(n: number): string {
  return n.toLocaleString('ko-KR') + '원';
}
