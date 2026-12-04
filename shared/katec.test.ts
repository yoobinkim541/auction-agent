import { describe, it, expect } from 'vitest';
import { courtRowCoords, katecToWgs84 } from './katec.ts';

/** 두 위·경도 사이 거리(m) — 짧은 거리용 평면 근사. */
function metersApart(a: { lat: number; lng: number }, lat: number, lng: number): number {
  return Math.hypot((a.lat - lat) * 111320, (a.lng - lng) * 111320 * Math.cos((lat * Math.PI) / 180));
}

describe('katecToWgs84', () => {
  // 법원경매 목록의 xCordi·yCordi 와, 같은 주소를 VWorld 로 지오코딩한 좌표(2026-12 운영 DB).
  const cases: [string, number, number, number, number][] = [
    ['서울 은평구 신사동 228-13', 303802, 555437, 37.5961937, 126.9084241],
    ['서울 종로구 구기동 21-2', 308350, 556469, 37.6059579, 126.959789],
    ['경기 용인시 기흥구 서천동 812', 317965, 515396, 37.2367954, 127.0732411],
  ];
  for (const [name, x, y, lat, lng] of cases) {
    it(`${name} — 지오코딩 좌표와 5m 안`, () => {
      expect(metersApart(katecToWgs84(x, y)!, lat, lng)).toBeLessThan(5);
    });
  }

  it('한국 범위 밖 값은 좌표로 보지 않는다', () => {
    expect(katecToWgs84(0, 0)).toBeNull();
    expect(katecToWgs84(127.05, 37.5)).toBeNull(); // 위·경도가 잘못 들어온 경우
    expect(katecToWgs84(Number.NaN, 555437)).toBeNull();
  });
});

describe('courtRowCoords', () => {
  it('문자열 좌표를 읽는다', () => {
    expect(metersApart(courtRowCoords({ xCordi: '303802', yCordi: '555437' })!, 37.5961937, 126.9084241)).toBeLessThan(5);
  });

  it('빈 값·0·누락은 null', () => {
    expect(courtRowCoords({ xCordi: '', yCordi: '' })).toBeNull();
    expect(courtRowCoords({ xCordi: '0', yCordi: '0' })).toBeNull();
    expect(courtRowCoords({})).toBeNull();
  });
});
