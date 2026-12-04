/**
 * KATEC(TM128) 평면좌표 → WGS84 위·경도.
 * 법원경매정보 목록 응답의 xCordi·yCordi 가 이 좌표계다(지오코딩 없이 쓸 수 있는 법원 자체 좌표).
 * 정의: Bessel 1841, 원점 38°N 128°E, 축척 0.9999, 가산 400,000 / 600,000,
 *       WGS84 변환 7매개변수 -115.80, 474.99, 674.11, 1.16″, -2.31″, -1.63″, 6.43ppm (위치벡터 회전).
 */

const BESSEL_A = 6377397.155;
const BESSEL_F = 1 / 299.1528128;
const WGS84_A = 6378137;
const WGS84_F = 1 / 298.257223563;
const LAT0 = (38 * Math.PI) / 180;
const LON0 = (128 * Math.PI) / 180;
const K0 = 0.9999;
const FALSE_E = 400000;
const FALSE_N = 600000;
const ARCSEC = Math.PI / (180 * 3600);
const SHIFT = { dx: -115.8, dy: 474.99, dz: 674.11, rx: 1.16 * ARCSEC, ry: -2.31 * ARCSEC, rz: -1.63 * ARCSEC, s: 6.43e-6 };

/** 수도권~전국을 넉넉히 덮는 KATEC 범위. 밖이면 좌표가 아닌 값(0, 빈 값, 다른 단위)으로 본다. */
function inKorea(x: number, y: number): boolean {
  return x > 50000 && x < 800000 && y > 50000 && y < 900000;
}

function meridianArc(lat: number, a: number, e2: number): number {
  const e4 = e2 * e2;
  const e6 = e4 * e2;
  return a * (
    (1 - e2 / 4 - (3 * e4) / 64 - (5 * e6) / 256) * lat
    - ((3 * e2) / 8 + (3 * e4) / 32 + (45 * e6) / 1024) * Math.sin(2 * lat)
    + ((15 * e4) / 256 + (45 * e6) / 1024) * Math.sin(4 * lat)
    - ((35 * e6) / 3072) * Math.sin(6 * lat)
  );
}

/** 횡축 메르카토르 역변환(Snyder) — Bessel 타원체 위의 위·경도(라디안). */
function tmInverse(x: number, y: number): { lat: number; lon: number } {
  const a = BESSEL_A;
  const e2 = 2 * BESSEL_F - BESSEL_F * BESSEL_F;
  const ep2 = e2 / (1 - e2);
  const m = meridianArc(LAT0, a, e2) + (y - FALSE_N) / K0;
  const mu = m / (a * (1 - e2 / 4 - (3 * e2 * e2) / 64 - (5 * e2 * e2 * e2) / 256));
  const e1 = (1 - Math.sqrt(1 - e2)) / (1 + Math.sqrt(1 - e2));
  const phi1 = mu
    + ((3 * e1) / 2 - (27 * e1 ** 3) / 32) * Math.sin(2 * mu)
    + ((21 * e1 ** 2) / 16 - (55 * e1 ** 4) / 32) * Math.sin(4 * mu)
    + ((151 * e1 ** 3) / 96) * Math.sin(6 * mu)
    + ((1097 * e1 ** 4) / 512) * Math.sin(8 * mu);
  const sin1 = Math.sin(phi1);
  const cos1 = Math.cos(phi1);
  const tan1 = Math.tan(phi1);
  const c1 = ep2 * cos1 * cos1;
  const t1 = tan1 * tan1;
  const n1 = a / Math.sqrt(1 - e2 * sin1 * sin1);
  const r1 = (a * (1 - e2)) / (1 - e2 * sin1 * sin1) ** 1.5;
  const d = (x - FALSE_E) / (n1 * K0);
  const lat = phi1 - ((n1 * tan1) / r1) * (
    (d * d) / 2
    - ((5 + 3 * t1 + 10 * c1 - 4 * c1 * c1 - 9 * ep2) * d ** 4) / 24
    + ((61 + 90 * t1 + 298 * c1 + 45 * t1 * t1 - 252 * ep2 - 3 * c1 * c1) * d ** 6) / 720
  );
  const lon = LON0 + (
    d
    - ((1 + 2 * t1 + c1) * d ** 3) / 6
    + ((5 - 2 * c1 + 28 * t1 - 3 * c1 * c1 + 8 * ep2 + 24 * t1 * t1) * d ** 5) / 120
  ) / cos1;
  return { lat, lon };
}

export function katecToWgs84(x: number, y: number): { lat: number; lng: number } | null {
  if (!Number.isFinite(x) || !Number.isFinite(y) || !inKorea(x, y)) return null;
  const b = tmInverse(x, y);

  // Bessel 위·경도 → 지심 직교좌표(높이 0)
  const e2b = 2 * BESSEL_F - BESSEL_F * BESSEL_F;
  const nb = BESSEL_A / Math.sqrt(1 - e2b * Math.sin(b.lat) ** 2);
  const X = nb * Math.cos(b.lat) * Math.cos(b.lon);
  const Y = nb * Math.cos(b.lat) * Math.sin(b.lon);
  const Z = nb * (1 - e2b) * Math.sin(b.lat);

  // 7매개변수 변환(위치벡터)
  const k = 1 + SHIFT.s;
  const Xw = SHIFT.dx + k * (X - SHIFT.rz * Y + SHIFT.ry * Z);
  const Yw = SHIFT.dy + k * (SHIFT.rz * X + Y - SHIFT.rx * Z);
  const Zw = SHIFT.dz + k * (-SHIFT.ry * X + SHIFT.rx * Y + Z);

  // 지심 직교좌표 → WGS84 위·경도(반복법, 3회면 mm 이하로 수렴)
  const e2w = 2 * WGS84_F - WGS84_F * WGS84_F;
  const p = Math.hypot(Xw, Yw);
  let lat = Math.atan2(Zw, p * (1 - e2w));
  for (let i = 0; i < 3; i++) {
    const n = WGS84_A / Math.sqrt(1 - e2w * Math.sin(lat) ** 2);
    lat = Math.atan2(Zw + e2w * n * Math.sin(lat), p);
  }
  const deg = 180 / Math.PI;
  return { lat: lat * deg, lng: Math.atan2(Yw, Xw) * deg };
}

/** 법원경매 목록 행(xCordi·yCordi 문자열) → 위·경도. 값이 없거나 범위 밖이면 null. */
export function courtRowCoords(row: { xCordi?: unknown; yCordi?: unknown }): { lat: number; lng: number } | null {
  const x = Number(row.xCordi);
  const y = Number(row.yCordi);
  if (!x || !y) return null;
  return katecToWgs84(x, y);
}
