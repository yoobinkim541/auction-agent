import { describe, expect, it } from 'vitest';
import { fetchTrustNotices, noticeRegion, parseNoticeDate, TRUST_SOURCES, TRUST_SOURCE_KEYS } from './trust-notices.ts';

// 2026-12-04 에 받은 각 게시판 첫 쪽에서 옮긴 조각(줄만 줄임).
const WOORI = `<table><caption>공매물건정보 목록</caption>
<thead><tr><th>번호</th><th>진행상황</th><th>제목</th><th>파일</th><th>등록일</th></tr></thead>
<tbody>
<tr>
  <td>4457</td>
  <td class="state">
      <span class="ing">
      진행</span>
  </td>
  <td class="tit3"><a href="/item/vendue/detail/24911">부산광역시 기장군 기장읍 대라리 81-5번지 토지 및 지상건물 일괄매각</a></td>
  <td>
    <span class="icon_file"><span class="blind">첨부파일</span></span>
  </td>
  <td>
    2026. 12. 03
  </td>
</tr>
<tr>
  <td>4456</td>
  <td class="state"><span class="end">종료</span></td>
  <td class="tit3"><a href="/item/vendue/detail/24910">경기도 광주시 오포읍 A&amp;B타워 3층</a></td>
  <td></td>
  <td>2026. 12. 02</td>
</tr>
</tbody></table>`;

const KTRUST = `<div class="thing02_list_wrap">
<table>
<thead><tr><th class="no pc">번호</th><th class="subject">글제목</th><th class="state">진행상황</th><th class="date">등록일</th></tr></thead>
<tbody>
<tr>
  <td class="pc">694</td>
  <td><a href="?pages=thing&subs=thing02&m=view&idx=760&page=1">광주광역시 북구 오룡동 1114-7 첨단 한국아델리움57 그리니티 201호 외 15개호실</a></td>
  <td class="state">
    <span class="b">공매진행중</span>
  </td>
  <td class="date">
    2026.10.16
  </td>
</tr>
<tr>
  <td class="pc">693</td>
  <td><a href="?pages=thing&amp;subs=thing02&amp;m=view&amp;idx=759&amp;page=1">서울특별시 강서구 화곡동 1-1 다세대 3개호</a></td>
  <td class="state"><span class="e">공매종료</span></td>
  <td class="date">2026.10.02</td>
</tr>
</tbody></table></div>`;

const KORAMCO = `<ul class="list">
  <li>
    <a href="pubsaleView?post_id=2221">
      <p class="num">372</p>
      <p class="category"><span data-category="진행중">진행중</span></p>
      <div class="subject"> [일괄매각 재공고] 대구광역시 서구 내당동 463-34, 77개호</div>
      <p class="date">2026-11-27</p>
    </a>
  </li>
  <li>
    <a href="pubsaleView?post_id=2219">
      <p class="num">371</p>
      <p class="category"><span data-category="종료">종료</span></p>
      <div class="subject">인천광역시 서구 청라동 지식산업센터 12개호</div>
      <p class="date">2026-11-20</p>
    </a>
  </li>
</ul>`;

const HANA = `<ul class="auction-sale__list ">
  <li class="auction-sale__item auction-sale__item--process">
    <a href="/ko/publicSale/goodsForPublicSale/view?seq=6361&page=1" class="auction-sale__link">
      <div class="auction-sale__infomation">
        <div class="auction-sale__description">
        <span class="auction-sale__purpose">
            비주거용건물
        </span>
          <p class="auction-sale__position">
            인천광역시 남동구 논현동 446-3 엔아이씨지식산업센터 주건축물제1동 제1층 101호 외 9개 호실
          </p>
          <div class="auction-sale__others">
            <span class="auction-sale__view">
              25
            </span>
            <span class="auction-sale__date">
              2026.12.03
            </span>
          </div>
        </div>
        <span class="auction-sale__status">
            진행
        </span>
      </div>
    </a>
    <a href="/publicsale/goodsforpublicsale/appraisalsheet/file-download?key=6361&type=appraisal-sheet" class="auction-sale__file">
      <span class="auction-sale__text">감정평가서</span>
    </a>
  </li>
</ul>`;

describe('trust-notices — 게시판 4곳', () => {
  it('우리자산신탁: 번호·진행상황·제목·등록일', () => {
    expect(TRUST_SOURCES.woori.parse(WOORI)).toEqual([
      {
        source: 'woori', key: '24911', title: '부산광역시 기장군 기장읍 대라리 81-5번지 토지 및 지상건물 일괄매각', status: '진행',
        postedOn: '2026-12-03', url: 'https://www.wooriat.com/item/vendue/detail/24911', region: 'other',
      },
      {
        source: 'woori', key: '24910', title: '경기도 광주시 오포읍 A&B타워 3층', status: '종료',
        postedOn: '2026-12-02', url: 'https://www.wooriat.com/item/vendue/detail/24910', region: '경기',
      },
    ]);
  });

  it('코리아신탁: 상세 주소의 idx 가 글 번호 — & 가 &amp; 로 와도 같다', () => {
    expect(TRUST_SOURCES.ktrust.parse(KTRUST)).toEqual([
      {
        source: 'ktrust', key: '760', title: '광주광역시 북구 오룡동 1114-7 첨단 한국아델리움57 그리니티 201호 외 15개호실', status: '공매진행중',
        postedOn: '2026-10-16', url: 'https://www.ktrust.co.kr/?pages=thing&subs=thing02&m=view&idx=760', region: 'other',
      },
      {
        source: 'ktrust', key: '759', title: '서울특별시 강서구 화곡동 1-1 다세대 3개호', status: '공매종료',
        postedOn: '2026-10-02', url: 'https://www.ktrust.co.kr/?pages=thing&subs=thing02&m=view&idx=759', region: '서울',
      },
    ]);
  });

  it('코람코자산신탁·하나자산신탁: 목록·카드', () => {
    expect(TRUST_SOURCES.koramco.parse(KORAMCO)).toEqual([
      {
        source: 'koramco', key: '2221', title: '[일괄매각 재공고] 대구광역시 서구 내당동 463-34, 77개호', status: '진행중',
        postedOn: '2026-11-27', url: 'https://www.koramco.com/ko/pubsaleView?post_id=2221', region: 'other',
      },
      {
        source: 'koramco', key: '2219', title: '인천광역시 서구 청라동 지식산업센터 12개호', status: '종료',
        postedOn: '2026-11-20', url: 'https://www.koramco.com/ko/pubsaleView?post_id=2219', region: '인천',
      },
    ]);
    expect(TRUST_SOURCES.hana.parse(HANA)).toEqual([
      {
        source: 'hana', key: '6361', title: '인천광역시 남동구 논현동 446-3 엔아이씨지식산업센터 주건축물제1동 제1층 101호 외 9개 호실', status: '진행',
        postedOn: '2026-12-03', url: 'https://www.hanatrust.com/ko/publicSale/goodsForPublicSale/view?seq=6361', region: '인천',
      },
    ]);
  });

  it('목록 틀이 없으면 null, 틀은 있는데 읽을 줄이 없으면 빈 배열', () => {
    for (const source of TRUST_SOURCE_KEYS) expect(TRUST_SOURCES[source].parse('<html><body>점검 중</body></html>')).toBeNull();
    expect(TRUST_SOURCES.woori.parse('<caption>공매물건정보 목록</caption><tbody class="x"><tr><td colspan="5">등록된 글이 없습니다</td></tr></tbody>')).toEqual([]);
    expect(TRUST_SOURCES.koramco.parse('<ul class="list"><li><p>글 없음</p></li></ul>')).toEqual([]);
  });

  it('원문 주소는 그 신탁사 호스트의 https 주소만 만든다', () => {
    const evil = WOORI.replace('/item/vendue/detail/24911', 'https://evil.example/item/vendue/detail/24911');
    expect(TRUST_SOURCES.woori.parse(evil)?.map((n) => n.key)).toEqual(['24910']);
  });
});

describe('trust-notices — 날짜·지역', () => {
  it('게시일 표기 세 가지를 읽고 달력에 없는 날은 null', () => {
    expect(parseNoticeDate('2026. 12. 03')).toBe('2026-12-03');
    expect(parseNoticeDate('2026.10.16')).toBe('2026-10-16');
    expect(parseNoticeDate('2026-1-7')).toBe('2026-01-07');
    expect(parseNoticeDate('2026.02.30')).toBeNull();
    expect(parseNoticeDate('등록일')).toBeNull();
  });

  it('제목에 처음 나오는 시도로 가른다', () => {
    expect(noticeRegion('서울특별시 강서구 화곡동')).toBe('서울');
    expect(noticeRegion('[재공고] 경기도 광주시 오포읍')).toBe('경기');
    expect(noticeRegion('광주광역시 북구 오룡동')).toBe('other');
    expect(noticeRegion('부산광역시 해운대구 서울빌딩')).toBe('other');
    expect(noticeRegion('○○타워 상가 일괄매각')).toBe('other');
  });
});

describe('trust-notices — 받기', () => {
  const respond = (body: string, status = 200): typeof fetch => async () => new Response(body, { status });

  it('정상 화면이면 공고를 돌려준다', async () => {
    expect((await fetchTrustNotices('koramco', respond(KORAMCO))).map((n) => n.key)).toEqual(['2221', '2219']);
  });

  it('응답 오류·틀 없음·0건은 던진다(다른 신탁사는 호출하는 쪽이 계속 받는다)', async () => {
    await expect(fetchTrustNotices('hana', respond('', 503))).rejects.toThrow('하나자산신탁 HTTP 503');
    await expect(fetchTrustNotices('hana', respond('<html>개편</html>'))).rejects.toThrow('목록 틀을 찾지 못함');
    await expect(fetchTrustNotices('koramco', respond('<ul class="list"></ul>'))).rejects.toThrow('한 건도 읽지 못함');
  });
});

describe('trust-notices — 같은 글이 두 번 나올 때', () => {
  it('상단 고정과 일반 목록에 같은 글 번호가 있으면 처음 것만 남긴다', () => {
    const pinned = WOORI.replace('<tbody>', `<tbody>
<tr><td>공지</td><td class="state"><span class="ing">진행</span></td><td class="tit3"><a href="/item/vendue/detail/24910">경기도 광주시 오포읍 A&amp;B타워 3층 (고정)</a></td><td></td><td>2026. 12. 02</td></tr>`);
    const rows = TRUST_SOURCES.woori.parse(pinned)!;
    expect(rows.map((r) => r.key)).toEqual(['24910', '24911']);
    expect(rows.find((r) => r.key === '24910')?.title).toContain('(고정)');
  });

  it('범위를 벗어난 숫자 엔티티는 그대로 둔다', () => {
    const odd = WOORI.replace('A&amp;B타워', 'A&#99999999;B타워');
    expect(TRUST_SOURCES.woori.parse(odd)?.find((r) => r.key === '24910')?.title).toContain('A&#99999999;B타워');
  });
});
