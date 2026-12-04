import { describe, expect, it } from 'vitest';
import { renderToStaticMarkup } from 'react-dom/server';
import { CaseDocsBody } from './CaseDocsPanel.tsx';
import type { CaseDocs } from './api.ts';

const now = new Date('2026-12-04T03:00:00Z');
const base: CaseDocs = { fetchedAt: '2026-12-03T11:05:00Z', docs: [], deliveries: [], voidedSales: [], paymentDefaults: [] };
const render = (data: CaseDocs, hasLienFlag = false, tenantCount: number | null = 1): string =>
  renderToStaticMarkup(<CaseDocsBody data={data} hasLienFlag={hasLienFlag} tenantCount={tenantCount} now={now} />);

describe('web/src/CaseDocsPanel', () => {
  it('수집 전 사건은 문건이 없다고 말하지 않는다', () => {
    const html = render({ ...base, fetchedAt: null });
    expect(html).toContain('아직 수집하지 않았습니다. 문건이 없다는 뜻이 아닙니다.');
    expect(html).not.toContain('찾지 못했습니다');
    expect(html).not.toContain('<table');
  });

  it('신호가 없으면 제목만 본 것임을 밝힌다', () => {
    const html = render({ ...base, docs: [{ date: '2026-07-01', text: '감정인 김OO 감정평가서 제출', result: '', signal: null }] });
    expect(html).toContain('관련 문구를 찾지 못했습니다');
    expect(html).toContain('제목만 본 것이라 문건 내용에 든 사정은 알 수 없습니다.');
    expect(html).toContain('<h4>문건 접수 1건</h4>');
    expect(html).toContain('<p class="muted">0일 전 수집한 내역입니다. 그 뒤 접수된 문건은 빠져 있습니다.</p>'.replace('0일 전', '오늘'));
  });

  it('유치권 신고는 붉게, 권리분석에 빠져 있으면 맨 위에 경고한다', () => {
    const html = render({ ...base, docs: [{ date: '2026-07-01', text: '유치권자 박OO 유치권신고서 제출', result: '', signal: 'lien_claim' }] });
    expect(html.indexOf('유치권이 반영돼 있지 않습니다')).toBeGreaterThan(-1);
    expect(html.indexOf('유치권이 반영돼 있지 않습니다')).toBeLessThan(html.indexOf('수집한 내역입니다'));
    expect(html).toContain('<b class="danger">유치권 신고</b> 1건 · 최근 2026-07-01 “유치권자 박OO 유치권신고서 제출”');
    expect(html).toContain('<span class="casedoc-tag danger">유치권 신고</span>');
    expect(html).toContain('추천·점수 계산에는 쓰지 않습니다.');
  });

  it('오래된 내역은 경고색으로 알리고, 문건이 많으면 최근 12건만 편다', () => {
    const docs = Array.from({ length: 15 }, (_, i) => ({ date: `2026-07-${String(15 - i).padStart(2, '0')}`, text: `문건 ${i}`, result: '', signal: null }));
    const html = render({ ...base, fetchedAt: '2026-11-01T00:00:00Z', docs, deliveries: [{ date: '2026-06-26', text: '임차인 김OO 임차인통지서 발송', result: '2026.06.30 도달', signal: 'tenant_notice' }] });
    expect(html).toContain('<p class="warn">33일 전 수집한 내역입니다 — 8일이 넘어');
    expect(html).toContain('문건 11');
    expect(html).not.toContain('문건 12');
    expect(html).toContain('aria-expanded="false">전체 15건 보기</button>');
    expect(html).toContain('<summary>송달 내역 1건</summary>');
    expect(html).toContain('2026.06.30 도달');
  });

  it('재매각 이력은 수집 전 사건에도 경고한다', () => {
    const html = render({ ...base, fetchedAt: null, voidedSales: [{ date: '2026-06-30', amount: 91_000_000 }], paymentDefaults: ['2026-09-22'] });
    expect(html).toContain('<p class="warn">재매각 물건입니다(2026-06-30 매각된 뒤 다시 매각기일이 잡혔습니다 · 대금 미납 2026-09-22).');
  });
});
