import { describe, expect, it } from 'vitest';
import { renderToStaticMarkup } from 'react-dom/server';
import type { ListingZones } from './api.ts';
import { ZoneBody } from './ZonePanel.tsx';

const base: ListingZones = {
  status: 'ok', checkedAt: '2026-12-04T03:00:00+00:00', jibun: '서울특별시 은평구 갈현동 300-1', pnu: '1138010400103000001',
  zones: [], geocoded: true, projectsCovered: true, projectsFetchedAt: '2026-12-03T11:00:00+00:00', projectRadius: 1000, projects: [],
};
const address = '서울특별시 은평구 갈현동 300-1 가동 101호';
const html = (data: ListingZones, addr = address) => renderToStaticMarkup(<ZoneBody data={data} address={addr} />);

describe('ZoneBody', () => {
  it('구역 안이면 지정과 관계, 한계 문구, 가까운 사업장 표를 그린다', () => {
    const out = html({
      ...base,
      zones: [{ code: 'UDT100', name: '정비구역', kind: 'redevelopment', relation: 'inside' }],
      projects: [{ name: '갈현1구역', kind: '재개발(주택정비형)', stage: '관리처분인가', gu: '은평구', lot: '갈현동 300-1', map_id: 'MAP1', distance_m: 140 }],
    });
    expect(out).toContain('정비사업 관련 구역 안의 필지입니다');
    expect(out).toContain('<b>정비구역</b> · 포함');
    expect(out).toContain('2026-12-04 조회');
    expect(out).toContain('추천·점수 계산에는 쓰지 않습니다');
    expect(out).toContain('가까운 서울 정비사업장 1곳');
    expect(out).toContain('href="https://urban.seoul.go.kr/view/map/mapPopup.html?recordCode=MAP1"');
    expect(out).toContain('대표지번 일치');
    expect(out).toContain('140m');
    expect(out).toContain('이 매물이 그 구역에 들어간다는 뜻은 아닙니다');
    expect(out).toContain('2026-12-03 기준');
    expect(out).toContain('토지이음 토지이용계획');
  });

  it('접함뿐이면 구역 안이라고 쓰지 않는다', () => {
    const out = html({ ...base, zones: [{ code: 'UDT100', name: '정비구역', kind: 'redevelopment', relation: 'adjacent' }] });
    expect(out).toContain('맞닿은 필지입니다(구역 안은 아님)');
    expect(out).not.toContain('구역 안의 필지입니다');
  });

  it('지정이 없으면 없다고 쓰고, 조회 전·확인 실패는 "아니라는 뜻이 아닙니다"로 구분한다', () => {
    const none = html(base);
    expect(none).toContain('지정이 없습니다');
    expect(none).toContain('1km 안인 사업장이 없습니다');
    const pending = html({ ...base, status: null, checkedAt: null, jibun: null, pnu: null });
    expect(pending).toContain('아직 조회하지 않았습니다');
    expect(pending).not.toContain('지정이 없습니다');
    expect(pending).not.toContain('토지이음');
    const unknown = html({ ...base, status: 'not_found', pnu: null });
    expect(unknown).toContain('확인하지 못했습니다');
    expect(unknown).toContain('정비구역이 아니라는 뜻이 아닙니다');
    expect(unknown).not.toContain('지정이 없습니다');
  });

  it('서울 밖이면 단계 자료가 없다고 쓰고 사업장 표를 그리지 않는다', () => {
    const out = html({ ...base, projectsCovered: false, jibun: '경기도 파주시 야당동 198-2' }, '경기도 파주시 야당동 198-2 가림빌라');
    expect(out).toContain('추진 단계(조합설립·관리처분 등) 자료는 서울만 있습니다');
    expect(out).not.toContain('가까운 서울 정비사업장');
    expect(out).toContain('경기도 정비사업 온누리');
  });

  it('좌표가 없거나 목록을 아직 받지 않았으면 그 까닭을 쓴다', () => {
    expect(html({ ...base, geocoded: false })).toContain('매물 좌표가 없어');
    expect(html({ ...base, projectsFetchedAt: null })).toContain('목록을 아직 받지 않았습니다');
  });
});
