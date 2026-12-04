/**
 * 외부 시세·실거래 사이트 바로가기.
 *
 * direct: 좌표나 주소가 URL 에 들어가 그 위치가 바로 열린다(2026-12-04 실제로 열어 확인한 형식만).
 * copy: 위치를 받는 URL 형식을 확인하지 못한 사이트. 주소를 클립보드에 복사하고 첫 화면을 연다.
 */
export interface MarketLink {
  id: string;
  label: string;
  url: string;
  mode: 'direct' | 'copy';
  /** 이 링크로 무엇을 보는지 한 줄. */
  hint: string;
}

export interface MarketLinkInput {
  address: string;
  propertyType: string;
  lat?: number | null;
  lng?: number | null;
}

/** 네이버 부동산(new.land) 유형별 경로와 매물 종류 코드. 여기 없는 유형(기타)은 네이버 링크를 만들지 않는다. */
const NAVER_LAND: Record<string, { path: string; kinds: string }> = {
  apartment: { path: 'complexes', kinds: 'APT:ABYG:JGC' },
  officetel: { path: 'complexes', kinds: 'OPST' },
  villa: { path: 'houses', kinds: 'VL' },
  house: { path: 'houses', kinds: 'DDDGG:JWJT:SGJT:HOJT' },
  commercial: { path: 'offices', kinds: 'SG:SMS:GJCG:APTHGJ:GM' },
  land: { path: 'offices', kinds: 'TJ' },
};

/** 단지 단위 시세가 있는 유형(호갱노노·아실 대상). */
const COMPLEX_TYPE: Record<string, true> = { apartment: true, officetel: true };

/**
 * 검색창에 넣을 주소 — 지번까지만 남기고 건물명·층·호를 뗀다.
 * 지번을 찾지 못하면 주소를 그대로 돌려준다.
 */
export function lotAddress(address: string): string {
  const clean = address.trim().replace(/\s+/g, ' ');
  const m = clean.match(/^(.*?(?:동|리|가|로|길|읍|면)\s(?:산\s?)?\d+(?:-\d+)?)(?=\s|,|$)/);
  return m ? m[1]! : clean;
}

export function buildMarketLinks(input: MarketLinkInput): MarketLink[] {
  const { propertyType } = input;
  const query = lotAddress(input.address);
  const enc = encodeURIComponent(query);
  const hasCoords = input.lat != null && input.lng != null && Number.isFinite(input.lat) && Number.isFinite(input.lng);
  const complex = COMPLEX_TYPE[propertyType] === true;
  const links: MarketLink[] = [];

  if (hasCoords) {
    const at = `${input.lat},${input.lng}`;
    const naver = NAVER_LAND[propertyType];
    if (naver) {
      links.push({
        id: 'naver-land',
        label: '네이버 부동산',
        url: `https://new.land.naver.com/${naver.path}?ms=${at},17&a=${naver.kinds}&e=RETAIL`,
        mode: 'direct',
        hint: '이 위치의 매물·호가',
      });
    }
    links.push({
      id: 'kb-land',
      label: 'KB부동산',
      url: `https://kbland.kr/map?xy=${at},17`,
      mode: 'direct',
      hint: '이 위치의 KB시세·실거래가',
    });
  }
  if (complex) {
    links.push({
      id: 'hogangnono',
      label: '호갱노노',
      url: `https://hogangnono.com/search?q=${enc}`,
      mode: 'direct',
      hint: '주소로 단지 검색',
    });
  }
  if (hasCoords) {
    links.push({
      id: 'kakao-roadview',
      label: '카카오 로드뷰',
      url: `https://map.kakao.com/link/roadview/${input.lat},${input.lng}`,
      mode: 'direct',
      hint: '이 위치의 거리 사진',
    });
  }

  if (complex) {
    links.push({ id: 'asil', label: '아실', url: 'https://asil.kr/asil/index.jsp', mode: 'copy', hint: '아파트 실거래가·매물 추이' });
  } else {
    links.push({ id: 'disco', label: '디스코', url: 'https://www.disco.re/', mode: 'copy', hint: '토지·건물 실거래가' });
    links.push({ id: 'valuemap', label: '밸류맵', url: 'https://www.valueupmap.com/', mode: 'copy', hint: '토지·건물 실거래가' });
  }
  links.push({ id: 'bdsplanet', label: '부동산플래닛', url: 'https://map.bdsplanet.com/', mode: 'copy', hint: '모든 유형 실거래가' });
  links.push({ id: 'rt-molit', label: '국토부 실거래가', url: 'https://rt.molit.go.kr/', mode: 'copy', hint: '국토교통부 실거래가 공개시스템' });
  return links;
}
