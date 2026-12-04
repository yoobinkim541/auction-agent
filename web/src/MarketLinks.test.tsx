import { describe, expect, it } from 'vitest';
import { renderToStaticMarkup } from 'react-dom/server';
import { MarketLinks } from './MarketLinks.tsx';

describe('web/src/MarketLinks', () => {
  const html = renderToStaticMarkup(
    <MarketLinks address="경기도 용인시 처인구 모현읍 왕산리 528" propertyType="land" lat={37.3} lng={127.2} />,
  );
  const anchors = html.match(/<a [^>]*>.*?<\/a>/g) ?? [];

  it('모든 링크가 새 탭에서 열리고 원래 창을 넘기지 않는다', () => {
    expect(anchors).toHaveLength(7);
    for (const a of anchors) expect(a).toContain('target="_blank" rel="noopener noreferrer"');
  });

  it('주소 복사 배지는 위치를 URL 로 못 넘기는 사이트에만 붙는다', () => {
    const badge = '<span class="market-links-copy">주소 복사</span>';
    const withBadge = anchors.filter((a) => a.includes(badge)).map((a) => a.replace(/<[^>]+>/g, '').replace('주소 복사', ''));
    expect(withBadge).toEqual(['디스코', '밸류맵', '부동산플래닛', '국토부 실거래가']);
    expect(anchors.find((a) => a.includes('네이버 부동산'))).toContain('title="이 위치의 매물·호가"');
    expect(anchors.find((a) => a.includes('디스코'))).toContain('title="토지·건물 실거래가 — 주소를 복사하고 첫 화면을 엽니다"');
  });

  it('누르기 전에는 복사 안내를 내지 않는다', () => {
    expect(html).not.toContain('role="status"');
  });

  it('주소도 좌표도 못 쓰는 매물에는 라벨도 내지 않는다', () => {
    expect(renderToStaticMarkup(<MarketLinks address="" propertyType="apartment" lat={null} lng={null} />)).toBe('');
    expect(renderToStaticMarkup(<MarketLinks address="  " propertyType="land" lat={0} lng={0} />)).toBe('');
  });
});
