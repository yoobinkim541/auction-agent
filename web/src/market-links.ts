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

/** 좌표 링크를 만들 범위 — 제주 남쪽부터 강원 북쪽, 서해 섬부터 독도까지. */
const KOREA = { latMin: 33, latMax: 39, lngMin: 124, lngMax: 132 };

/** 단지 단위 시세가 있는 유형(호갱노노·아실 대상). */
const COMPLEX_TYPE: Record<string, true> = { apartment: true, officetel: true };

/**
 * 검색창에 넣을 주소 — 지번까지만 남기고 건물명·층·호를 뗀다.
 * 지번 뒤에 공백 없이 붙는 '번지', '외 N필지', '(동, 건물명)' 앞에서도 자른다.
 * 지번을 찾지 못하면 주소를 그대로 돌려준다.
 */
export function lotAddress(address: string): string {
  const clean = address.trim().replace(/\s+/g, ' ');
  const m = clean.match(/^(.*?(?:동|리|가|로|길|읍|면)\s(?:산\s?)?\d+(?:-\d+)?)(?=\s|,|\(|번지|외|$)/);
  return m ? m[1]! : clean;
}

export function buildMarketLinks(input: MarketLinkInput): MarketLink[] {
  const { propertyType } = input;
  const query = lotAddress(input.address);
  const { lat, lng } = input;
  // 우리나라 범위 밖 좌표(0,0 이나 위·경도가 뒤바뀐 값)는 좌표 없음으로 본다.
  const hasCoords = lat != null && lng != null && lat >= KOREA.latMin && lat <= KOREA.latMax && lng >= KOREA.lngMin && lng <= KOREA.lngMax;
  const complex = COMPLEX_TYPE[propertyType] === true;
  const links: MarketLink[] = [];

  if (hasCoords) {
    const at = `${lat},${lng}`;
    const naver = Object.hasOwn(NAVER_LAND, propertyType) ? NAVER_LAND[propertyType] : undefined;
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
  if (complex && query) {
    links.push({
      id: 'hogangnono',
      label: '호갱노노',
      url: `https://hogangnono.com/search?q=${encodeURIComponent(query)}`,
      mode: 'direct',
      hint: '주소로 단지 검색',
    });
  }
  if (hasCoords) {
    links.push({
      id: 'kakao-roadview',
      label: '카카오 로드뷰',
      url: `https://map.kakao.com/link/roadview/${lat},${lng}`,
      mode: 'direct',
      hint: '이 위치의 거리 사진',
    });
  }

  // 붙여넣을 주소가 없으면 주소 복사 링크는 쓸모가 없다.
  if (!query) return links;
  if (complex) {
    links.push({ id: 'asil', label: '아실', url: 'https://asil.kr/asil/index.jsp', mode: 'copy', hint: '아파트·오피스텔 실거래가·매물 추이' });
  } else {
    links.push({ id: 'disco', label: '디스코', url: 'https://www.disco.re/', mode: 'copy', hint: '토지·건물 실거래가' });
    links.push({ id: 'valuemap', label: '밸류맵', url: 'https://www.valueupmap.com/', mode: 'copy', hint: '토지·건물 실거래가' });
  }
  links.push({ id: 'bdsplanet', label: '부동산플래닛', url: 'https://map.bdsplanet.com/', mode: 'copy', hint: '모든 유형 실거래가' });
  links.push({ id: 'rt-molit', label: '국토부 실거래가', url: 'https://rt.molit.go.kr/', mode: 'copy', hint: '국토교통부 실거래가 공개시스템' });
  return links;
}

/** 주소를 클립보드에 넣는다. 클립보드가 없거나(http 접속) 브라우저가 거부하면 false. */
export async function copyToClipboard(text: string, clipboard: Pick<Clipboard, 'writeText'> | undefined): Promise<boolean> {
  if (!clipboard?.writeText) return false;
  try {
    await clipboard.writeText(text);
    return true;
  } catch {
    return false;
  }
}

/** 복사 뒤 안내 문구 — 실패해도 주소를 보여 줘 직접 입력할 수 있게 한다. */
export function copyStatusText(site: string, ok: boolean, query: string): string {
  return ok
    ? `주소를 복사했습니다. ${site} 검색창에 붙여넣으세요: ${query}`
    : `주소를 복사하지 못했습니다. ${site} 검색창에 직접 입력하세요: ${query}`;
}
