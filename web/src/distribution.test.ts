import { describe, it, expect } from 'vitest';
import { analyzeRights } from '../../pipeline/rights/engine.ts';
import type { RightsInput } from '../../shared/types.ts';
import type { RightsObj } from './api.ts';
import { distributionView } from './distribution.ts';

const 억 = 100_000_000;

function stored(over: Pick<RightsInput, 'registry' | 'tenants'>, minBidPrice = 2 * 억): RightsObj {
  const r = analyzeRights({
    listing: { caseNo: '2024타경1', court: '서울중앙지방법원', address: '서울특별시 강남구 역삼동 1', minBidPrice, appraisalValue: 5 * 억 },
    ...over,
  });
  // API 가 내려주는 모양(JSON 왕복) — 객체 동일성에 기대는 코드가 있으면 여기서 깨진다.
  return JSON.parse(JSON.stringify({ classified: r.classified, tenants: r.tenants, assumed_amount: r.assumedAmount })) as RightsObj;
}

const seniorTenant = {
  name: '김임차', deposit: 3 * 억, moveInDate: '2019-01-01', occupancyDate: '2019-01-01',
  fixedDate: '2019-01-01', demandedDistribution: true, occupied: true,
};

describe('distributionView', () => {
  it('권리분석이 없으면 no_analysis', () => {
    expect(distributionView(null, 1 * 억, 1 * 억, false).state).toBe('no_analysis');
    expect(distributionView({}, 1 * 억, 1 * 억, false).state).toBe('no_analysis');
  });

  it('임차인도 담보권도 없으면 표를 만들지 않는다', () => {
    const rights = stored({ registry: [{ kind: 'gyeongmae_gaesi', receiptDate: '2025-01-01' }], tenants: [] });
    expect(distributionView(rights, 1 * 억, 1 * 억, false).state).toBe('nothing_to_distribute');
  });

  it('임차인이 없고 담보권 채권액을 하나도 모르면 표 대신 안내', () => {
    const rights = stored({ registry: [{ kind: 'geunjeodang', receiptDate: '2021-01-01' }, { kind: 'geunjeodang', receiptDate: '2022-01-01' }], tenants: [] });
    expect(distributionView(rights, 1 * 억, 1 * 억, false)).toEqual({ state: 'amounts_unknown', claims: 2, storedRisk: { assumed: 0, seniorTenant: false } });
    rights.assumed_amount = 3000_0000;
    rights.red_flags = [{ kind: 'senior_tenant', severity: 'danger', message: '목록상 대항력 있는 임차인 표기' }];
    expect(distributionView(rights, 1 * 억, 1 * 억, false)).toMatchObject({ storedRisk: { assumed: 3000_0000, seniorTenant: true } });
    const known = stored({ registry: [{ kind: 'geunjeodang', receiptDate: '2021-01-01' }, { kind: 'geunjeodang', receiptDate: '2022-01-01', amount: 1 * 억 }], tenants: [] });
    expect(distributionView(known, 1 * 억, 1 * 억, false).state).toBe('ready');
  });

  it('보증금을 못 읽은 임차인이 있으면 계산하지 않는다', () => {
    const rights = stored({ registry: [], tenants: [{ ...seniorTenant, deposit: 0, depositParseFailed: true }] });
    expect(distributionView(rights, 1 * 억, 1 * 억, false).state).toBe('deposit_unreadable');
  });

  it('JSON 으로 받은 분석에서도 임차인 배당이 잡힌다', () => {
    const rights = stored({ registry: [{ kind: 'geunjeodang', receiptDate: '2021-01-01', amount: 1 * 억 }], tenants: [seniorTenant] });
    const v = distributionView(rights, 2 * 억, 2 * 억, false);
    if (v.state !== 'ready') throw new Error(v.state);
    expect(v.result.tenants[0]).toMatchObject({ paid: 2 * 억, hasOpposition: true });
    expect(v.result.assumedAmount).toBe(1 * 억);
    expect(v.storedMismatch).toBeNull();
  });

  it('보수 가정은 집행비용 2%를 먼저 뺀다', () => {
    const rights = stored({ registry: [{ kind: 'geunjeodang', receiptDate: '2021-01-01', amount: 1 * 억 }], tenants: [seniorTenant] });
    const v = distributionView(rights, 2 * 억, 2 * 억, true);
    if (v.state !== 'ready') throw new Error(v.state);
    expect(v.result.assumedAmount).toBe(1 * 억 + 4_000_000);
    expect(v.storedMismatch).toBeNull(); // 저장값 비교는 공제 없는 최저가 기준
  });

  it('저장된 인수금액이 다시 계산한 값과 다르면 알려 준다', () => {
    const rights = stored({ registry: [{ kind: 'geunjeodang', receiptDate: '2021-01-01', amount: 1 * 억 }], tenants: [seniorTenant] });
    rights.assumed_amount = 5000_0000;
    const v = distributionView(rights, 4 * 억, 2 * 억, false);
    if (v.state !== 'ready') throw new Error(v.state);
    expect(v.storedMismatch).toEqual({ stored: 5000_0000, recomputed: 1 * 억 });
  });

  it('권리분석의 대항력 임차인 경고가 수집한 임차인 내역에 없으면 알려 준다', () => {
    const junior = { ...seniorTenant, moveInDate: '2022-01-01', occupancyDate: '2022-01-01', fixedDate: '2022-01-01' };
    const registry = [{ kind: 'geunjeodang' as const, receiptDate: '2021-01-01', amount: 1 * 억 }];
    const flagged = stored({ registry, tenants: [junior] });
    flagged.red_flags = [{ kind: 'senior_tenant', severity: 'danger', message: '목록상 대항력 있는 임차인 표기' }];
    const v = distributionView(flagged, 4 * 억, 2 * 억, false);
    if (v.state !== 'ready') throw new Error(v.state);
    expect(v.unreflectedSeniorTenant).toBe(true);

    // 경고가 없거나, 수집한 임차인 중에 대항력 임차인이 있으면 알리지 않는다.
    const plain = distributionView(stored({ registry, tenants: [junior] }), 4 * 억, 2 * 억, false);
    if (plain.state !== 'ready') throw new Error(plain.state);
    expect(plain.unreflectedSeniorTenant).toBe(false);
    const reflected = stored({ registry, tenants: [seniorTenant] });
    reflected.red_flags = flagged.red_flags;
    const r = distributionView(reflected, 4 * 억, 2 * 억, false);
    if (r.state !== 'ready') throw new Error(r.state);
    expect(r.unreflectedSeniorTenant).toBe(false);
  });
});
