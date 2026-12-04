import { describe, expect, it } from 'vitest';
import { buildMarketLinks, lotAddress } from './market-links.ts';

const ids = (links: Array<{ id: string }>): string[] => links.map((l) => l.id);

describe('web/src/market-links', () => {
  it('지번까지만 남기고 건물명·층·호를 뗀다', () => {
    expect(lotAddress('서울특별시 강서구 화곡동 899-21 양지샤인아파트 제12층 제1202호')).toBe('서울특별시 강서구 화곡동 899-21');
    expect(lotAddress('경기도 용인시 처인구 모현읍 왕산리 528')).toBe('경기도 용인시 처인구 모현읍 왕산리 528');
    expect(lotAddress('강원특별자치도 평창군 대화면 산 12-3 임야')).toBe('강원특별자치도 평창군 대화면 산 12-3');
    expect(lotAddress('서울특별시 종로구 종로1가 24, 3층')).toBe('서울특별시 종로구 종로1가 24');
    expect(lotAddress('경상북도 안동시 풍산읍 안교리 100-1 외 2필지')).toBe('경상북도 안동시 풍산읍 안교리 100-1');
  });

  it('지번을 찾지 못하면 주소를 그대로 쓴다', () => {
    expect(lotAddress('  주소   미상 ')).toBe('주소 미상');
  });

  it('좌표가 있는 아파트는 좌표 링크와 단지 검색을 준다', () => {
    const links = buildMarketLinks({ address: '서울특별시 강서구 화곡동 899-21 양지샤인아파트 제12층', propertyType: 'apartment', lat: 37.53, lng: 126.846 });
    expect(ids(links)).toEqual(['naver-land', 'kb-land', 'hogangnono', 'kakao-roadview', 'asil', 'bdsplanet', 'rt-molit']);
    const byId = Object.fromEntries(links.map((l) => [l.id, l]));
    expect(byId['naver-land']!.url).toBe('https://new.land.naver.com/complexes?ms=37.53,126.846,17&a=APT:ABYG:JGC&e=RETAIL');
    expect(byId['kb-land']!.url).toBe('https://kbland.kr/map?xy=37.53,126.846,17');
    expect(byId['hogangnono']!.url).toBe(`https://hogangnono.com/search?q=${encodeURIComponent('서울특별시 강서구 화곡동 899-21')}`);
    expect(byId['kakao-roadview']!.url).toBe('https://map.kakao.com/link/roadview/37.53,126.846');
    expect(links.filter((l) => l.mode === 'copy').map((l) => l.id)).toEqual(['asil', 'bdsplanet', 'rt-molit']);
  });

  it('유형에 맞는 네이버 부동산 화면을 연다', () => {
    const naver = (propertyType: string): string =>
      buildMarketLinks({ address: '경기도 용인시 처인구 모현읍 왕산리 528', propertyType, lat: 37.3, lng: 127.2 })[0]!.url;
    expect(naver('villa')).toContain('/houses?ms=37.3,127.2,17&a=VL&');
    expect(naver('house')).toContain('/houses?ms=37.3,127.2,17&a=DDDGG:');
    expect(naver('officetel')).toContain('/complexes?ms=37.3,127.2,17&a=OPST&');
    expect(naver('commercial')).toContain('/offices?ms=37.3,127.2,17&a=SG:');
    expect(naver('land')).toContain('/offices?ms=37.3,127.2,17&a=TJ&');
    expect(buildMarketLinks({ address: '경기도 용인시 처인구 모현읍 왕산리 528', propertyType: 'other', lat: 37.3, lng: 127.2 }).map((l) => l.id))
      .toEqual(['kb-land', 'kakao-roadview', 'disco', 'valuemap', 'bdsplanet', 'rt-molit']);
  });

  it('토지·상가·주택은 단지 검색 대신 토지·건물 사이트를 준다', () => {
    const links = buildMarketLinks({ address: '경기도 용인시 처인구 모현읍 왕산리 528', propertyType: 'land', lat: 37.3, lng: 127.2 });
    expect(ids(links)).toEqual(['naver-land', 'kb-land', 'kakao-roadview', 'disco', 'valuemap', 'bdsplanet', 'rt-molit']);
  });

  it('좌표가 없으면 좌표가 필요한 링크를 만들지 않는다', () => {
    expect(ids(buildMarketLinks({ address: '서울특별시 강서구 화곡동 899-21', propertyType: 'apartment', lat: null, lng: null })))
      .toEqual(['hogangnono', 'asil', 'bdsplanet', 'rt-molit']);
    expect(ids(buildMarketLinks({ address: '서울특별시 강서구 화곡동 899-21', propertyType: 'villa' })))
      .toEqual(['disco', 'valuemap', 'bdsplanet', 'rt-molit']);
    expect(ids(buildMarketLinks({ address: '서울특별시 강서구 화곡동 899-21', propertyType: 'villa', lat: Number.NaN, lng: 127 })))
      .toEqual(['disco', 'valuemap', 'bdsplanet', 'rt-molit']);
  });
});
