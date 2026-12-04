import { describe, expect, it } from 'vitest';
import { caseDocsView } from './case-docs.ts';
import type { CaseDocs } from './api.ts';

const base: CaseDocs = { fetchedAt: '2026-12-01T11:05:00Z', docs: [], deliveries: [], voidedSales: [], paymentDefaults: [] };
const now = new Date('2026-12-04T03:00:00Z');
const ctx = { hasLienFlag: false, tenantCount: 1, now };
const line = (date: string, text: string, signal: string | null) => ({ date, text, result: '', signal });

describe('web/src/case-docs', () => {
  it('수집 전이면 수집 전으로 알리고 재매각 이력은 그대로 낸다', () => {
    const v = caseDocsView({ ...base, fetchedAt: null, voidedSales: [{ date: '2026-06-30', amount: 91_000_000 }], paymentDefaults: ['2026-09-22'] }, ctx);
    expect(v.notFetched).toBe(true);
    expect(v.ageDays).toBeNull();
    expect(v.notes).toHaveLength(1);
    expect(v.notes[0]!.severity).toBe('warn');
    expect(v.notes[0]!.text).toContain('재매각 물건입니다(2026-06-30(91,000,000원) 매각 · 대금 미납 2026-09-22)');
  });

  it('수집한 지 8일이 넘으면 오래된 내역으로 본다', () => {
    expect(caseDocsView(base, ctx)).toMatchObject({ notFetched: false, ageDays: 2, stale: false, signals: [], notes: [] });
    expect(caseDocsView({ ...base, fetchedAt: '2026-11-20T00:00:00Z' }, ctx)).toMatchObject({ ageDays: 14, stale: true });
    expect(caseDocsView({ ...base, fetchedAt: 'not-a-date' }, ctx).notFetched).toBe(true);
  });

  it('유치권 신고가 있는데 권리분석에 유치권이 없으면 붉게 알린다', () => {
    const data = { ...base, docs: [line('2026-07-01', '유치권자 박OO 유치권신고서 제출', 'lien_claim')] };
    expect(caseDocsView(data, ctx).notes).toEqual([expect.objectContaining({ severity: 'danger', text: expect.stringContaining('유치권이 반영돼 있지 않습니다') })]);
    expect(caseDocsView(data, { ...ctx, hasLienFlag: true }).notes).toEqual([]);
    const withdrawn = { ...base, docs: [line('2026-08-01', '유치권 포기서 제출', 'lien_withdrawn'), ...data.docs] };
    expect(caseDocsView(withdrawn, ctx).notes).toEqual([]);
  });

  it('문건에는 임차인이 나오는데 임차인 내역이 비면 주의색으로 알리고, 다른 물건의 임차인일 수 있음을 밝힌다', () => {
    const data = { ...base, deliveries: [line('2026-06-26', '임차인 김OO 임차인통지서 발송', 'tenant_notice')] };
    expect(caseDocsView(data, { ...ctx, tenantCount: 0 }).notes[0]).toMatchObject({ severity: 'warn', text: expect.stringContaining('임차인 내역은 비어 있습니다') });
    expect(caseDocsView(data, { ...ctx, tenantCount: 0 }).notes[0]!.text).toContain('다른 물건의 임차인일 수 있습니다');
    expect(caseDocsView(data, { ...ctx, tenantCount: 2 }).notes).toEqual([]);
    expect(caseDocsView(data, { ...ctx, tenantCount: null }).notes).toEqual([]); // 권리분석이 없으면 비교하지 않는다
  });

  it('지금 코드가 모르는 신호 문자열은 신호로 세지 않는다', () => {
    expect(caseDocsView({ ...base, docs: [line('2026-07-01', '문건', 'removed_signal')] }, ctx).signals).toEqual([]);
  });

  it('대금 미납 기록이 없으면 재매각이라고 단정하지 않는다', () => {
    const v = caseDocsView({ ...base, voidedSales: [{ date: '2026-06-30', amount: null }] }, ctx);
    expect(v.notes).toHaveLength(1);
    expect(v.notes[0]!.text).toContain('2026-06-30 매각된 뒤 다시 매각기일이 잡혔습니다. 대금 미납에 따른 재매각이거나 매각불허가·매각허가 취소 뒤의 새 매각입니다.');
    expect(v.notes[0]!.text).not.toContain('재매각 물건입니다');
    expect(v.notes[0]!.text).not.toContain('왜 대금을 내지 않았는지');
  });

  it('유치권 신고 둘 중 하나만 거뒀으면 여전히 붉게 알린다', () => {
    const data = { ...base, docs: [
      line('2026-08-01', '유치권자 박OO 유치권 포기서 제출', 'lien_withdrawn'),
      line('2026-07-02', '유치권자 박OO 유치권신고서 제출', 'lien_claim'),
      line('2026-07-01', '유치권자 최OO 유치권신고서 제출', 'lien_claim'),
    ] };
    expect(caseDocsView(data, ctx).notes[0]).toMatchObject({ severity: 'danger' });
  });
});
