import { describe, expect, it } from 'vitest';
import type { ListingZones } from './api.ts';
import { zoneView } from './zones.ts';

const base: ListingZones = {
  status: 'ok', checkedAt: '2026-12-04T03:00:00+00:00', jibun: '서울특별시 은평구 갈현동 300-1', pnu: '1138010400103000001',
  zones: [], geocoded: true, projectsCovered: true, projectsFetchedAt: '2026-12-03T11:00:00+00:00', projectRadius: 1000, projects: [],
};
const address = '서울특별시 은평구 갈현동 300-1 가동 101호';

describe('zoneView', () => {
  it('조회 전·확인 실패·지정 없음·지정 있음을 구분한다', () => {
    expect(zoneView({ ...base, status: null, checkedAt: null, pnu: null, jibun: null }, address).state).toBe('pending');
    const unknown = zoneView({ ...base, status: 'mismatch', pnu: null }, address);
    expect(unknown.state).toBe('unknown');
    expect(unknown.reason).toContain('다른 필지');
    expect(zoneView({ ...base, status: 'no_jibun' }, address).reason).toContain('지번이 없어');
    expect(zoneView({ ...base, status: 'weird' }, address)).toMatchObject({ state: 'unknown', reason: '필지를 특정하지 못했습니다.' });
    expect(zoneView(base, address)).toMatchObject({ state: 'none', zones: [], insideAny: false, checkedOn: '2026-12-04' });
    const found = zoneView({ ...base, zones: [{ code: 'UDT100', name: '정비구역', kind: 'redevelopment', relation: 'inside' }] }, address);
    expect(found.state).toBe('found');
    expect(found.insideAny).toBe(true);
    expect(found.zones[0]).toMatchObject({ label: '정비구역', relation: '포함', inside: true });
  });

  it('접함뿐이면 구역 안이 아니고, 모르는 분류는 버린다', () => {
    const v = zoneView({ ...base, zones: [
      { code: 'UDA100', name: '재정비촉진지구', kind: 'promotion', relation: 'adjacent' },
      { code: 'UDK200', name: '소규모주택정비 관리지역', kind: 'small', relation: 'adjacent' },
      { code: 'X', name: '새 분류', kind: 'brand_new', relation: 'inside' },
      { code: 'Y', name: '정비구역', kind: 'redevelopment', relation: 'overlapping' },
    ] }, address);
    expect(v.state).toBe('found');
    expect(v.insideAny).toBe(false);
    expect(v.zones.map((z) => [z.label, z.relation])).toEqual([['재정비촉진지구', '접함'], ['소규모주택정비 — 소규모주택정비 관리지역', '접함']]);
    // 모르는 분류만 있으면 지정 없음으로 본다.
    expect(zoneView({ ...base, zones: [{ code: 'X', name: '새 분류', kind: 'brand_new', relation: 'inside' }] }, address).state).toBe('none');
  });

  it('사업장: 단계 묶음·지도 링크·대표지번 일치를 붙이고 일치하는 곳을 맨 앞에 둔다', () => {
    const v = zoneView({ ...base, projects: [
      { name: '가까운 가로주택', kind: '가로주택정비', stage: '', gu: '은평구', lot: '갈현동 30', map_id: null, distance_m: 80 },
      { name: '갈현1구역', kind: '재개발(주택정비형)', stage: '관리처분인가', gu: '은평구', lot: '갈현동 300-1', map_id: '11000AGZ 1', distance_m: 140 },
      { name: '끝난 사업', kind: '재건축', stage: '조합해산', gu: '은평구', lot: '갈현동 9', map_id: null, distance_m: 300 },
    ] }, address);
    expect(v.projects.map((p) => p.name)).toEqual(['갈현1구역', '가까운 가로주택', '끝난 사업']);
    expect(v.projects[0]).toMatchObject({
      sameLot: true, phase: 'disposal', phaseLabel: '관리처분인가',
      mapUrl: 'https://urban.seoul.go.kr/view/map/mapPopup.html?recordCode=11000AGZ%201',
    });
    expect(v.projects[1]).toMatchObject({ sameLot: false, stage: '단계 미기재', phase: null, phaseLabel: '', mapUrl: null });
    expect(v.projects[2]).toMatchObject({ phase: 'finished', phaseLabel: '준공·종료' });
  });

  it('링크: 필지를 알면 토지이음, 서울은 정보몽땅, 경기는 온누리, 그 밖은 없음', () => {
    expect(zoneView(base, address).links).toEqual([
      { label: '토지이음 토지이용계획', url: 'https://www.eum.go.kr/web/ar/lu/luLandDet.jsp?isNoScr=script&mode=search&pnu=1138010400103000001', stage: false },
      { label: '서울 정비사업 정보몽땅', url: 'https://cleanup.seoul.go.kr/cleanup/bsnssttus/lscrMainIndx.do', stage: true },
    ]);
    expect(zoneView({ ...base, pnu: null, projectsCovered: false }, '경기도 파주시 야당동 1').links).toEqual([
      { label: '경기도 정비사업 온누리', url: 'https://www.gg.go.kr/onnuri/view.do?no=109', stage: true },
    ]);
    expect(zoneView({ ...base, pnu: 'abc', projectsCovered: false }, '인천광역시 미추홀구 용현동 1').links).toEqual([]);
  });
});
