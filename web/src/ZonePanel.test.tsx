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
    expect(out).toContain('도시정비법의 재개발·재건축 정비구역입니다. 이 필지는 구역 경계에 맞닿아 있을 뿐 구역 안은 아닙니다.');
    expect(out).not.toContain('지정된 필지');
  });

  it('포함과 접함이 같이 있으면 접함 줄에만 "구역 안은 아닙니다"를 붙인다', () => {
    const out = html({ ...base, zones: [
      { code: 'UDK200', name: '소규모주택정비 관리지역', kind: 'small', relation: 'inside' },
      { code: 'UDT100', name: '정비구역', kind: 'redevelopment', relation: 'adjacent' },
    ] });
    expect(out).toContain('구역 안의 필지입니다');
    expect(out.split('구역 경계에 맞닿아 있을 뿐').length).toBe(2);
  });

  it('진행단계와 묶음 이름이 같으면 한 번만 쓴다', () => {
    const project = { name: '가 조합', kind: '재건축', gu: '은평구', lot: '갈현동 1', map_id: null, distance_m: 300 };
    const out = html({ ...base, projects: [{ ...project, stage: '관리처분인가' }, { ...project, name: '나 조합', lot: '갈현동 2', stage: '착공' }] });
    expect(out).not.toContain('관리처분인가<span class="muted"> · 관리처분인가');
    expect(out).toContain('<td>관리처분인가</td>');
    expect(out).toContain('<td>착공<span class="muted"> · 철거·착공·분양</span></td>');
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
    expect(out).toContain('해당 시·군 고시나 아래 정비사업 링크에서 확인하세요.');
    // 인천은 단계를 볼 링크가 없다 — "아래 링크"를 약속하지 않는다.
    const incheon = html({ ...base, projectsCovered: false, pnu: null, status: 'not_found' }, '인천광역시 서구 검암동 671-5');
    expect(incheon).toContain('해당 시·군·구 고시에서 확인하세요.');
    expect(incheon).not.toContain('아래 정비사업 링크');
    const incheonPnu = html({ ...base, projectsCovered: false, pnu: '2826010100106710005' }, '인천광역시 서구 검암동 671-5');
    expect(incheonPnu).toContain('토지이음 토지이용계획');
    expect(incheonPnu).toContain('해당 시·군·구 고시에서 확인하세요.');
  });

  it('좌표가 없거나 목록을 아직 받지 않았으면 그 까닭을 쓴다', () => {
    expect(html({ ...base, geocoded: false })).toContain('매물 좌표가 없어');
    expect(html({ ...base, projectsFetchedAt: null })).toContain('목록을 아직 받지 않았습니다');
  });
});
