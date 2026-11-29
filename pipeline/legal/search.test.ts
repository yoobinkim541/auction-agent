import { describe, it, expect } from 'vitest';
import { buildDynamicLegalQueries } from './search.ts';

describe('buildDynamicLegalQueries', () => {
  it('레드플래그·체크리스트·비고에 따라 동적 법령·판례 질의를 구성한다', () => {
    const queries = buildDynamicLegalQueries(
      {
        redFlags: [
          { kind: 'yuchigwon', severity: 'danger', message: '유치권 신고', needsHumanReview: true },
          { kind: 'subrogation_trap', severity: 'warn', message: '대위변제 함정', needsHumanReview: true },
        ],
        classified: [],
        tenants: [],
        assumedAmount: 0,
        subrogationRisk: { malsoAmount: 20_000_000, juniorTenantDeposits: 200_000_000, reason: '대위변제 위험' },
      },
      [
        { id: 'note-misnap-gwanribi', label: '미납 관리비', category: '물건하자', severity: 'warn', detail: '', source: '' },
      ],
      ['체납 관리비 300만원 있음'],
    );
    expect(queries.length).toBeGreaterThanOrEqual(3);
    expect(queries.length).toBeLessThanOrEqual(5);
    expect(queries.some((q) => q.includes('2001다8677') || q.includes('관리비'))).toBe(true);
    expect(queries.some((q) => q.includes('유치권'))).toBe(true);
    expect(queries.some((q) => q.includes('대위변제'))).toBe(true);
  });

  it('특이 쟁점이 없으면 기본 말소기준권리·대항력 질의를 반환한다', () => {
    const queries = buildDynamicLegalQueries(
      { redFlags: [], classified: [], tenants: [], assumedAmount: 0, subrogationRisk: null },
      [],
      [],
    );
    expect(queries).toHaveLength(1);
    expect(queries[0]).toContain('말소기준권리');
  });
});
