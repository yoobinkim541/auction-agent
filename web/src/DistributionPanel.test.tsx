import { describe, it, expect } from 'vitest';
import { renderToStaticMarkup } from 'react-dom/server';
import { analyzeRights } from '../../pipeline/rights/engine.ts';
import type { RightsInput } from '../../shared/types.ts';
import type { ListingItem, PrecisionObj, RightsObj } from './api.ts';
import { DistributionPanel } from './DistributionPanel.tsx';

const 억 = 100_000_000;

function rightsOf(over: Pick<RightsInput, 'registry' | 'tenants'>, minBidPrice: number, demandDeadline?: string): RightsObj {
  const r = analyzeRights({
    listing: { caseNo: '2024타경1', court: '서울중앙지방법원', address: '서울특별시 강남구 역삼동 1', minBidPrice, appraisalValue: 5 * 억, demandDeadline },
    ...over,
  });
  return JSON.parse(JSON.stringify({
    classified: r.classified, tenants: r.tenants, assumed_amount: r.assumedAmount, red_flags: r.redFlags,
  })) as RightsObj;
}

function html(rights: RightsObj, over: Partial<ListingItem> = {}): string {
  const row = { id: 1, min_bid_price: 3 * 억, appraisal_value: 5 * 억, rights, location: { expected_bid_price: 4 * 억 }, ...over } as unknown as ListingItem;
  return renderToStaticMarkup(<DistributionPanel row={row} />);
}

const tenantBase = { name: '김임차', deposit: 3 * 억, moveInDate: '2019-01-01', occupancyDate: '2019-01-01', demandedDistribution: true, occupied: true };

describe('DistributionPanel', () => {
  it('미상 담보권이 임차인보다 앞서면 인수 예상액을 구간과 붉은 경고로 보여 준다', () => {
    const out = html(rightsOf({
      registry: [{ kind: 'geunjeodang', receiptDate: '2021-01-01' }],
      tenants: [{ ...tenantBase, fixedDate: '2022-01-01' }],
    }, 3 * 억));
    expect(out).toContain('<b class="danger">0원 ~ 300,000,000원</b>');
    expect(out).toContain('<p class="danger">채권액을 모르는 담보권이 1건 있습니다.');
    expect(out).toContain('뒤쪽 금액은 그 담보권이 순위대로 배당재원을 모두 가져간다고 본 경우입니다.');
    expect(out).not.toContain('NaN');
  });

  it('저장된 인수금액이 더 크면 요약 바로 아래에 붉게 알린다', () => {
    const rights = rightsOf({ registry: [{ kind: 'geunjeodang', receiptDate: '2021-01-01', amount: 1 * 억 }], tenants: [{ ...tenantBase, fixedDate: '2019-01-01' }] }, 3 * 억);
    rights.assumed_amount = 2 * 억;
    const out = html(rights);
    expect(out).toContain('<p class="danger">위 권리분석의 총 인수금액(200,000,000원)은 최저가 기준 이 표의 값(0원)과 다릅니다.');
    expect(out.indexOf('위 권리분석의 총 인수금액')).toBeLessThan(out.indexOf('<table'));
    rights.assumed_amount = 0;
    expect(html(rights)).not.toContain('위 권리분석의 총 인수금액');
  });

  it('등기 권리가 하나도 없이 임차인만 있으면 표 위에 경고한다', () => {
    const out = html(rightsOf({ registry: [], tenants: [{ ...tenantBase, fixedDate: '2019-01-01' }] }, 3 * 억));
    expect(out).toContain('<p class="danger">등기 권리가 하나도 수집되지 않은 매물입니다.');
    expect(out.indexOf('등기 권리가 하나도')).toBeLessThan(out.indexOf('<table'));
  });

  it('표를 못 만드는 매물은 임차인 없음으로 단정하지 않고 확인할 서류를 적는다', () => {
    const none = html(rightsOf({ registry: [{ kind: 'gyeongmae_gaesi', receiptDate: '2025-01-01' }], tenants: [] }, 3 * 억));
    const unknown = html(rightsOf({ registry: [{ kind: 'geunjeodang', receiptDate: '2021-01-01' }], tenants: [] }, 3 * 억));
    for (const out of [none, unknown]) {
      expect(out).toContain('매각물건명세서·현황조사서와 등기부를 함께 확인하세요.');
      expect(out).not.toContain('없는 것으로 판정');
      expect(out).not.toContain('<table');
      expect(out).not.toContain('class="danger"');
    }
    expect(unknown).toContain('담보권 1건의 채권액이');
  });

  it('표를 못 만드는 매물에 저장된 인수금액·대항력 임차인 경고가 있으면 붉게 함께 띄운다', () => {
    const rights = rightsOf({ registry: [{ kind: 'geunjeodang', receiptDate: '2021-01-01' }], tenants: [] }, 3 * 억);
    rights.assumed_amount = 5000_0000;
    rights.red_flags = [{ kind: 'senior_tenant', severity: 'danger', message: '목록상 대항력 있는 임차인 표기' }];
    const out = html(rights);
    expect(out).toContain('<p class="danger">위 권리분석은 이 매물에 인수금액 50,000,000원과 대항력 임차인 경고를 내고 있습니다.');
  });

  it('보증금을 못 읽으면 명세서 원문 확인만 안내한다', () => {
    const out = html(rightsOf({ registry: [], tenants: [{ ...tenantBase, deposit: 0, depositParseFailed: true }] }, 3 * 억));
    expect(out).toContain('임차인 보증금을 읽지 못해 배당표를 만들지 않았습니다.');
    expect(out).not.toContain('<table');
  });

  it('종기를 넘긴 배당요구는 "배당요구 없음"이 아니라 종기 도과로 적는다', () => {
    const late = html(rightsOf({ registry: [], tenants: [{ ...tenantBase, fixedDate: '2019-01-01', demandDate: '2024-07-01' }] }, 3 * 억, '2024-06-01'));
    expect(late).toContain('배당요구 종기 도과');
    expect(late).not.toContain('배당요구 없음');
    const none = html(rightsOf({ registry: [], tenants: [{ ...tenantBase, fixedDate: '2019-01-01', demandedDistribution: false }] }, 3 * 억));
    expect(none).toContain('배당요구 없음');
  });

  it('입찰가 바로가기는 정밀 평가 규칙을 따른다', () => {
    const rights = rightsOf({ registry: [{ kind: 'geunjeodang', receiptDate: '2021-01-01', amount: 1 * 억 }], tenants: [{ ...tenantBase, fixedDate: '2019-01-01' }] }, 3 * 억);
    const precision = (status: PrecisionObj['status']) => ({ status, recommended_bid: 3.5 * 억 }) as PrecisionObj;
    expect(html(rights)).toContain('예상낙찰');
    const hold = html(rights, { precision: precision('hold') });
    expect(hold).not.toContain('예상낙찰');
    expect(hold).not.toContain('권장 입찰가');
    const rec = html(rights, { precision: precision('recommended') });
    expect(rec).toContain('권장 입찰가');
    expect(rec).not.toContain('예상낙찰');
  });

  it('표는 만들었지만 권리분석의 대항력 임차인 경고가 임차인 내역에 없으면 붉게 알린다', () => {
    const rights = rightsOf({
      registry: [{ kind: 'geunjeodang', receiptDate: '2021-01-01', amount: 1 * 억 }],
      tenants: [{ ...tenantBase, moveInDate: '2022-01-01', occupancyDate: '2022-01-01', fixedDate: '2022-01-01' }],
    }, 3 * 억);
    expect(html(rights)).not.toContain('수집한 임차인 내역에는 반영되지 않았습니다');
    rights.red_flags = [{ kind: 'senior_tenant', severity: 'danger', message: '목록상 대항력 있는 임차인 표기' }];
    const out = html(rights);
    expect(out).toContain('<table');
    expect(out).toContain('<p class="danger">위 권리분석에 대항력 임차인 경고가 있으나 수집한 임차인 내역에는 반영되지 않았습니다.');
  });
});
