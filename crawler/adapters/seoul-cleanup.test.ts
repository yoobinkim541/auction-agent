import { describe, expect, it } from 'vitest';
import { SEOUL_PROJECTS_MIN_ROWS, SEOUL_PROJECTS_PAGE_SIZE, parseSeoulProjects, seoulProjectsFromHtml } from './seoul-cleanup.ts';

const row = (cells: string[], buttons: string) => `<tr>
  ${cells.map((c, i) => (i === 3 ? `<td class="wordBreakAll">${c}</td>` : `<td>${c}</td>`)).join('\n  ')}
  <td>1908건</td>

  <td>100.0%</td>
  <td>100.0%</td>
  <td class="last" style="color:#ff5704;">${buttons}</td>
</tr>`;
const site = (id: string) => `<a href="javascript:cafeOpenPopup('${id}');" title="새 창 열림" class="tb-btn bll w60" ><span>사업장</span></a>`;
const map = (id: string) => `<a href="javascript:mapOpenPopup('${id}');" title="새 창 열림" class="tb-btn bll w60 mt5" ><span>지도</span></a>`;
const page = (rows: string[]) => `<html><body><table class="x"><caption>다른 표</caption><tbody><tr><td>a</td></tr></tbody></table>
<table class="board-list-tbl tc pad_sm">
  <caption>사업장 목록 게시판</caption>
  <thead><tr><th scope="col">번호</th><th scope="col">자치구</th></tr></thead>
  <tbody>${rows.join('\n')}</tbody>
</table></body></html>`;

describe('seoul-cleanup — 사업장 목록', () => {
  it('자치구·사업구분·사업장명·대표지번·진행단계와 누리집·지도 ID 를 읽는다', () => {
    const html = page([
      row(['1197', '강남구', '재건축', '개포주공3단지아파트 재건축정비사업 조합', '개포동 138', '조합해산'], site('gaepo3') + map('11000AGZ201211160062')),
      row(['600', '서대문구', '재개발(도시정비형)', '홍제3구역 A&amp;B  추진위원회', '홍제동  306-2', '추진위원회승인'], site('l0yJeGRj')),
      row(['12', '은평구', '가로주택정비', '갈현동 12-3 일대 가로주택', '갈현동 12-3', ''], ''),
    ]);
    expect(parseSeoulProjects(html)).toEqual([
      { key: 'site:gaepo3', gu: '강남구', kind: '재건축', name: '개포주공3단지아파트 재건축정비사업 조합', lot: '개포동 138', stage: '조합해산', mapId: '11000AGZ201211160062' },
      { key: 'site:l0yJeGRj', gu: '서대문구', kind: '재개발(도시정비형)', name: '홍제3구역 A&B 추진위원회', lot: '홍제동 306-2', stage: '추진위원회승인', mapId: null },
      { key: '은평구|갈현동 12-3 일대 가로주택|갈현동 12-3', gu: '은평구', kind: '가로주택정비', name: '갈현동 12-3 일대 가로주택', lot: '갈현동 12-3', stage: '', mapId: null },
    ]);
  });

  it('같은 사업장이 두 번 나오면 하나로 합치고, 자치구·사업장명·대표지번이 빈 줄은 버린다', () => {
    const html = page([
      row(['3', '강남구', '재건축', '가 조합', '개포동 1', '착공'], site('aa')),
      row(['2', '강남구', '재건축', '가 조합', '개포동 1', '준공인가'], site('aa')),
      row(['1', '강남구', '재건축', '', '개포동 2', '착공'], ''),
      row(['0', '', '재건축', '나 조합', '개포동 3', '착공'], ''),
      row(['0', '강남구', '재건축', '다 조합', '', '착공'], ''),
      '<tr><td colspan="10">조회된 자료가 없습니다.</td></tr>',
    ]);
    expect(parseSeoulProjects(html)).toEqual([
      { key: 'site:aa', gu: '강남구', kind: '재건축', name: '가 조합', lot: '개포동 1', stage: '준공인가', mapId: null },
    ]);
  });

  it('사업장 목록 표가 없으면 null, 표는 있는데 줄이 없으면 빈 배열', () => {
    expect(parseSeoulProjects('<html><body>점검 중입니다</body></html>')).toBeNull();
    expect(parseSeoulProjects(page([]))).toEqual([]);
  });

  it('tbody 에 속성이 붙거나 사업장명 칸의 클래스가 바뀌어도 읽는다', () => {
    const html = page([row(['1', '강남구', '재건축', '가 조합', '개포동 1', '착공'], '')])
      .replace(/<tbody>(?=<tr>\s*<td>1<)/, '<tbody id="list" class="x">').replace('class="wordBreakAll"', 'class="name"');
    expect(html).toContain('<tbody id="list" class="x">');
    expect(parseSeoulProjects(html)?.map((p) => p.name)).toEqual(['가 조합']);
  });
});

describe('seoul-cleanup — 받은 목록을 믿을 수 있는지', () => {
  const many = (n: number) => Array.from({ length: n }, (_, i) => row([String(i), '강남구', '재건축', `조합 ${i}`, `개포동 ${i + 1}`, '착공'], ''));

  it('표가 없거나 사업장이 너무 적으면 던진다(기존 목록을 지우지 않게)', () => {
    expect(() => seoulProjectsFromHtml('<html>점검 중</html>')).toThrow('표를 찾지 못함');
    expect(() => seoulProjectsFromHtml(page(many(SEOUL_PROJECTS_MIN_ROWS - 1)))).toThrow(`${SEOUL_PROJECTS_MIN_ROWS - 1}곳뿐`);
    expect(seoulProjectsFromHtml(page(many(SEOUL_PROJECTS_MIN_ROWS)))).toHaveLength(SEOUL_PROJECTS_MIN_ROWS);
  });

  it('줄 수가 한 번에 받는 양에 닿으면 잘린 것으로 보고 던진다 — 사업장명 칸의 클래스와 무관하게 센다', () => {
    const full = page(many(SEOUL_PROJECTS_PAGE_SIZE)).replaceAll('class="wordBreakAll"', 'class="name"');
    expect(() => seoulProjectsFromHtml(full)).toThrow('잘렸을 수 있음');
    expect(seoulProjectsFromHtml(page(many(SEOUL_PROJECTS_PAGE_SIZE - 1)))).toHaveLength(SEOUL_PROJECTS_PAGE_SIZE - 1);
  });
});
