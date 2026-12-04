import { describe, expect, it } from 'vitest';
import { renderToStaticMarkup } from 'react-dom/server';
import { NearbyUpcomingBlock } from './NearbyPanel.tsx';
import type { NearbyUpcoming } from './api.ts';

const row = (over: Partial<NearbyUpcoming> = {}): NearbyUpcoming => ({
  court: '서울서부지방법원', case_no: '2026타경144', address: '서울특별시 마포구 공덕동 476 공덕파크자이아파트 101동 11층1104호',
  list_kind: '03', object_count: 1, decided_on: '2026-09-22', claim_deadline: '2026-12-07', distance_m: 320, ...over,
});

describe('web/src/NearbyPanel — 경매 예정', () => {
  it('수집 전인 법원은 "없음"이 아니라 "수집 전"이라고 밝힌다', () => {
    const html = renderToStaticMarkup(<NearbyUpcomingBlock data={{ upcoming: [], upcomingTotal: 0, upcomingSweptAt: null }} />);
    expect(html).toContain('<h4>반경 안 경매 예정 0건</h4>');
    expect(html).toContain('아직 수집하지 않았습니다. 예정 사건이 없다는 뜻이 아닙니다.');
    expect(html).not.toContain('<table');
    expect(html).not.toContain('취하·기각');
  });

  it('수집했는데 0건이면 표 없이 기준과 수집일만 낸다', () => {
    const html = renderToStaticMarkup(<NearbyUpcomingBlock data={{ upcoming: [], upcomingTotal: 0, upcomingSweptAt: '2026-12-04T11:20:00Z' }} />);
    expect(html).not.toContain('아직 수집하지 않았습니다');
    expect(html).not.toContain('<table');
    expect(html).toContain('(이 법원 공고 수집 2026-12-04, 법원마다 7일에 한 번)');
  });

  it('사건·소재지·종기·개시결정·거리와 한계를 낸다', () => {
    const html = renderToStaticMarkup(<NearbyUpcomingBlock data={{
      upcoming: [row(), row({ case_no: '2026타경177', address: '서울특별시 서대문구 홍은동 277-66 외 2건', list_kind: '01', object_count: 3, distance_m: 12, decided_on: null })],
      upcomingTotal: 25, upcomingSweptAt: '2026-12-04T11:20:00Z',
    }} />);
    expect(html).toContain('<h4>반경 안 경매 예정 25건</h4>');
    expect(html).toContain('<td class="mono">2026-12-07</td>');
    expect(html).toContain('서울서부지방법원 2026타경144');
    expect(html).toContain('101동 11층1104호 · 집합건물</div>');
    expect(html).toContain('홍은동 277-66 외 2건 · 토지 · 목적물 3건</div>');
    expect(html).toContain('<td class="num">320m</td>');
    expect(html.match(/같은 자리/g)).toHaveLength(1);
    expect(html).toContain('가까운 순 2건만 표시합니다.');
    expect(html).toContain('취하·기각·정지로 매각까지 가지 않을 수 있고');
    expect(html).toContain('물건 종류·감정가는 공고에 없습니다');
    // 예정 사건은 매물이 아니라 상세 링크가 없다.
    expect(html).not.toContain('<a ');
  });

  it('다른 법원 관할 사건만 잡혀도 한계 문구는 낸다', () => {
    const html = renderToStaticMarkup(<NearbyUpcomingBlock data={{ upcoming: [row()], upcomingTotal: 1, upcomingSweptAt: null }} />);
    expect(html).toContain('아직 수집하지 않았습니다');
    expect(html).toContain('취하·기각·정지로 매각까지 가지 않을 수 있고');
    expect(html).not.toContain('이 법원 공고 수집');
  });
});
