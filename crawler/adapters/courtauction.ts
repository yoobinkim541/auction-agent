/**
 * 대법원 법원경매정보(courtauction.go.kr) 어댑터.
 *
 * ─ API 구조 (역공학으로 확인) ──────────────────────────────────────────────
 *  메인: GET  /pgj/index.on                          → 세션 쿠키 취득
 *  목록: POST /pgj/pgjsearch/searchControllerMain.on → [{pageInfo},{srchInfo}]
 *  상세: POST /pgj/pgj15B/selectAuctnCsSrchRslt.on  → {csNo,cortOfcCd,...}
 *
 * ─ IP 차단 탐지 ──────────────────────────────────────────────────────────
 *  응답 JSON.data.ipcheck === false  →  CourtAuctionBlockedError
 *
 * ─ 폴라이트 정책 ──────────────────────────────────────────────────────────
 *  최소 2500ms 전역 간격 (rateGate) · 매물마다 4-10s 읽기 지연 · 중간 휴식.
 *  Playwright 없이 node fetch로 동작(세션 쿠키 수동 관리).
 *
 * ⚠️  Oracle VM IP는 차단됨 → 로컬 PC / Raspberry Pi / SSH 프록시에서 실행 필요.
 *     npm run crawl 실행 전 `ssh -D 1080 pi@home` 등으로 SOCKS5 터널 세팅 권장.
 *
 * ─ 제공 데이터 ────────────────────────────────────────────────────────────
 *  사건번호, 법원, 소재지, 용도, 감정가, 최저가, 유찰횟수, 매각기일 (기본 메타)
 *  면적, 건물 표제부 (상세 호출 시)
 *  등기·임차인·매각효력·실거래 없음 (deonakchal만 제공)
 */
import type { Adapter, CrawlFilter, CrawlSink, ScrapedListing } from './types.ts';
import { z } from 'zod';
import type { Listing, RegistryEntry, Tenant, ListingDoc } from '../../shared/types.ts';
import type { CaseEvent } from '../../shared/case-signals.ts';
import { LIST_KIND_LABEL, type UpcomingCase } from '../../shared/upcoming.ts';
import { parseKoreanDate, normalizeCaseNo, mapRightKind, parseExclusiveArea } from '../normalize.ts';
import { courtAuctionFetch } from '../proxy.ts'; // COURTAUCTION_PROXY 전용 egress — 더낙찰 CRAWL_PROXY와 분리
import { inlinePhotoDataUrl, isBase64Blob } from '../../shared/inline-photo.ts';
import { courtRowCoords } from '../../shared/katec.ts';

const BASE = 'https://www.courtauction.go.kr';
const UA = 'gyeongmae-agent/0.1 (personal research; contact: owner)';
// 검색 입찰기일 범위(오늘~+N일, KST). 30일은 서울·경기 진행 물건을 크게 누락해 기본 180일로 넓힌다.
const COURT_BID_START_OFFSET_DAYS = parseInt(process.env.COURT_BID_START_OFFSET_DAYS ?? '0', 10) || 0;
const COURT_BID_DAYS = Math.max(1, parseInt(process.env.COURT_BID_DAYS ?? '180', 10) || 180);
const COURT_PAGE_SIZE = Math.max(1, parseInt(process.env.COURT_PAGE_SIZE ?? '40', 10) || 40);
const MIN_REQ_INTERVAL_MS = Math.max(250, parseInt(process.env.COURT_MIN_REQ_INTERVAL_MS ?? '2500', 10) || 2500);
const REQ_TIMEOUT_MS = Math.max(1000, parseInt(process.env.COURT_REQ_TIMEOUT_MS ?? '20000', 10) || 20000);
const PAGE_DWELL_MIN_MS = Math.max(0, parseInt(process.env.COURT_PAGE_DWELL_MIN_MS ?? '3000', 10) || 3000);
const PAGE_DWELL_MAX_MS = Math.max(PAGE_DWELL_MIN_MS, parseInt(process.env.COURT_PAGE_DWELL_MAX_MS ?? '7000', 10) || 7000);
const DETAIL_DWELL_MIN_MS = Math.max(0, parseInt(process.env.COURT_DETAIL_DWELL_MIN_MS ?? '4000', 10) || 4000);
const DETAIL_DWELL_MAX_MS = Math.max(DETAIL_DWELL_MIN_MS, parseInt(process.env.COURT_DETAIL_DWELL_MAX_MS ?? '10000', 10) || 10000);
const DETAIL_LONG_DWELL_CHANCE = Math.max(0, Math.min(1, Number(process.env.COURT_DETAIL_LONG_DWELL_CHANCE ?? '0.12')));
const DETAIL_LONG_DWELL_MIN_MS = Math.max(DETAIL_DWELL_MAX_MS, parseInt(process.env.COURT_DETAIL_LONG_DWELL_MIN_MS ?? '15000', 10) || 15000);
const DETAIL_LONG_DWELL_MAX_MS = Math.max(DETAIL_LONG_DWELL_MIN_MS, parseInt(process.env.COURT_DETAIL_LONG_DWELL_MAX_MS ?? '28000', 10) || 28000);
const BREAK_EVERY_MIN = Math.max(1, parseInt(process.env.COURT_BREAK_EVERY_MIN ?? '40', 10) || 40);
const BREAK_EVERY_MAX = Math.max(BREAK_EVERY_MIN, parseInt(process.env.COURT_BREAK_EVERY_MAX ?? '60', 10) || 60);
const BREAK_DWELL_MIN_MS = Math.max(0, parseInt(process.env.COURT_BREAK_DWELL_MIN_MS ?? '60000', 10) || 60000);
const BREAK_DWELL_MAX_MS = Math.max(BREAK_DWELL_MIN_MS, parseInt(process.env.COURT_BREAK_DWELL_MAX_MS ?? '150000', 10) || 150000);
/** KST 기준 오늘+offset일 → YYYYMMDD */
function ymdKST(offsetDays: number): string {
  return new Date(Date.now() + 9 * 3_600_000 + offsetDays * 86_400_000).toISOString().slice(0, 10).replace(/-/g, '');
}

// ── 수도권 법원 코드 (selectCortOfcLst.on 응답 확인 완료) ──────────────
// 검증된 수도권 법원 코드(cortOfcCd) — 본원 + 경기 지원 16곳. courtauction.go.kr 라이브로 확인된 것만.
//    그 외 지원 코드는 사이트에서 검증 후 COURT_EXTRA(.env)로 추가한다(추측 코드 하드코딩 금지).
//    검증 도구: npm run discover:courts  (VM에서 집-IP 프록시 경유로 실제 코드→지역 확인).
const BASE_METRO_COURTS: { code: string; name: string }[] = [
  { code: 'B000210', name: '서울중앙지방법원' },
  { code: 'B000211', name: '서울동부지방법원' },
  { code: 'B000212', name: '서울남부지방법원' },
  { code: 'B000213', name: '서울북부지방법원' },
  { code: 'B000215', name: '서울서부지방법원' },
  { code: 'B000214', name: '의정부지방법원' }, // 경기북부(의정부·양주·포천·동두천·연천·가평 일부)
  { code: 'B214804', name: '남양주지원' },      // 남양주·구리·가평 (집 근처 — 코드가 부모 214 기반이라 별도)
  { code: 'B214807', name: '고양지원' },        // 고양·파주
  { code: 'B000240', name: '인천지방법원' },
  { code: 'B000241', name: '부천지원' },        // 인천 관할(부천·김포)
  { code: 'B000250', name: '수원지방법원' },   // 경기남부
  { code: 'B000251', name: '성남지원' },        // 성남·광주·하남
  { code: 'B000252', name: '여주지원' },        // 여주·이천·양평
  { code: 'B000253', name: '평택지원' },        // 평택·안성
  { code: 'B250826', name: '안산지원' },        // 안산·광명·시흥 (코드가 부모 250 기반)
  { code: 'B000254', name: '안양지원' },        // 안양·과천·의왕·군포
];

/** COURT_EXTRA 파싱 — "B000252:여주지원,B000253:평택지원" → [{code,name}]. 잘못된 형식은 무시(순수·테스트 대상). */
export function parseCourtExtra(raw: string | undefined): { code: string; name: string }[] {
  if (!raw) return [];
  return raw
    .split(',')
    .map((pair) => {
      const idx = pair.indexOf(':');
      if (idx < 0) return null;
      const code = pair.slice(0, idx).trim();
      const name = pair.slice(idx + 1).trim();
      return /^B\d{6}$/.test(code) && name ? { code, name } : null;
    })
    .filter((c): c is { code: string; name: string } => c != null);
}

/** 검증된 수도권 법원 16곳 + COURT_EXTRA로 추가된 지원(중복 코드 제거). 매 호출 env 반영(운영 중 추가 가능). */
export function allCourts(): { code: string; name: string }[] {
  const seen = new Set(BASE_METRO_COURTS.map((c) => c.code));
  const extra = parseCourtExtra(process.env.COURT_EXTRA).filter((c) => !seen.has(c.code));
  return [...BASE_METRO_COURTS, ...extra];
}

// '경기' → '의정부'+'수원'+'성남' 처럼 광역 지역명 → 세부 매칭 키워드 확장
const REGION_EXPAND: Record<string, string[]> = {
  경기: ['의정부', '남양주', '고양', '수원', '성남', '부천', '여주', '평택', '안산', '안양'],
  수도권: ['서울', '의정부', '남양주', '고양', '인천', '수원', '성남', '부천', '여주', '평택', '안산', '안양'],
};

/** 필터 regions 키워드로 대상 법원 추린다.
 *  '서울' → 서울 5개, '경기' → 경기 본원·지원(+COURT_EXTRA 지원 전부), '인천' → 인천.
 *  DEFAULT_FILTER의 ['서울','경기','인천'] → 수도권 16곳(+COURT_EXTRA 지원) 전부 포함. */
export function filterCourts(regions: string[], courts: { code: string; name: string }[] = allCourts()): { code: string; name: string }[] {
  if (!regions.length) return [...courts];
  const baseCodes = new Set(BASE_METRO_COURTS.map((c) => c.code));
  const wantGyeonggi = regions.some((r) => r === '경기' || r === '수도권');
  const expanded = regions.flatMap((r) => [r, ...(REGION_EXPAND[r] ?? [])]);
  return courts.filter(
    (c) => expanded.some((r) => c.name.includes(r) || c.code === r) || (wantGyeonggi && !baseCodes.has(c.code)),
  );
}

/** 증분 크롤에서 이 물건이 "이미 파싱됨"(상세 fetchDetail skip 대상)인지. incremental이 아니면 항상 false(전량 상세). */
export function isKnownForIncremental(filter: Pick<CrawlFilter, 'incremental' | 'knownKeys'>, key: string): boolean {
  return filter.incremental === true && filter.knownKeys?.has(key) === true;
}

export function shouldFetchPhotoDetail(
  filter: Pick<CrawlFilter, 'photosOnly' | 'photoKeys' | 'maxPhotoDetails'>,
  key: string,
  fetched: number,
): boolean {
  return filter.photosOnly === true
    && filter.photoKeys?.has(key) !== true
    && (filter.maxPhotoDetails == null || fetched < filter.maxPhotoDetails);
}

/** 사진 보강 스캔 판정. 이미 사진이 있는 물건은 검색 상한(maxItems)을 소모하지 않고 건너뛴다. */
export function photoScanAction(
  filter: Pick<CrawlFilter, 'photosOnly' | 'photoKeys' | 'maxPhotoDetails'>,
  key: string,
  fetched: number,
): 'fetch' | 'skip' | 'stop' {
  if (filter.photosOnly !== true) return 'fetch';
  if (filter.maxPhotoDetails != null && fetched >= filter.maxPhotoDetails) return 'stop';
  if (filter.photoKeys?.has(key) === true) return 'skip';
  return 'fetch';
}

/** 이번 실행에서 이 신규 물건의 상세를 지금 받을지 — 신규 상세 예산(maxNewDetails) 내에서만.
 *  예산 소진 시 메타만 저장(권리분석 없음 → 다음 실행에서 다시 신규로 잡혀 이어짐). 미설정이면 무제한. */
export function shouldFetchDetailNow(known: boolean, nNewDetail: number, maxNewDetails?: number): boolean {
  return !known && (maxNewDetails == null || nNewDetail < maxNewDetails);
}

/** 증분 모드 상세 수집 판정:
 *   'new'     — 신규 물건(문서 없음), 신규 예산 내 → 풀 파싱
 *   'refresh' — 기존 물건 재수집. 우선 대상(priority: 공개 전에 받아 명세서가 빈 물건)은 항상,
 *               그 외 매각 임박(오늘~thresholdDate)은 명세서 변경감지용으로 남은 예산(maxRefresh - reservedRefresh) 내에서만
 *   'skip'    — 그 외(기존·비임박, 또는 예산 소진) → 메타만
 * counts.nRefresh는 우선 대상이 아닌 재수집 건수. 순수 함수(테스트 가능). saleDate/today/thresholdDate는 'YYYY-MM-DD'. */
export function detailDecision(
  known: boolean,
  saleDate: string | null,
  today: string,
  thresholdDate: string,
  counts: { nNew: number; nRefresh: number },
  caps: { maxNew?: number; maxRefresh: number; refreshDays: number; reservedRefresh?: number },
  priority = false,
): 'new' | 'refresh' | 'skip' {
  if (!known) return caps.maxNew == null || counts.nNew < caps.maxNew ? 'new' : 'skip';
  if (caps.refreshDays <= 0) return 'skip';
  if (priority) return 'refresh';
  const imminent = saleDate != null && saleDate >= today && saleDate <= thresholdDate;
  if (imminent && counts.nRefresh < caps.maxRefresh - (caps.reservedRefresh ?? 0)) return 'refresh';
  return 'skip';
}

// ── 휴먼 페이싱 ─────────────────────────────────────────────────────────
const rnd = (lo: number, hi: number) => lo + Math.random() * (hi - lo);
const wait = (ms: number) => new Promise<void>((r) => setTimeout(r, Math.round(ms)));
const humanDwellMs = () => (Math.random() < DETAIL_LONG_DWELL_CHANCE ? rnd(DETAIL_LONG_DWELL_MIN_MS, DETAIL_LONG_DWELL_MAX_MS) : rnd(DETAIL_DWELL_MIN_MS, DETAIL_DWELL_MAX_MS));
let _nextReqAt = 0;
async function rateGate(): Promise<void> {
  const now = Date.now();
  const w = Math.max(0, _nextReqAt - now);
  _nextReqAt = Math.max(now, _nextReqAt) + MIN_REQ_INTERVAL_MS;
  if (w > 0) await wait(w);
}

/** 일시적 네트워크 오류(TypeError: fetch failed / ECONNRESET / timeout)에 한해 백오프 재시도.
 *  이 VM 네트워크가 간헐적으로 끊겨(예: run 47 "fetch failed") 장시간 크롤이 통째로 실패하는 것을 방지.
 *  HTTP 상태·차단(ipcheck) 오류는 여기까지 오지 않음(호출부에서 처리) → 재시도 대상 아님. */
async function crawlFetchRetry(
  url: string,
  init: Parameters<typeof courtAuctionFetch>[1],
  tries = 3,
): Promise<Awaited<ReturnType<typeof courtAuctionFetch>>> {
  let lastErr: unknown;
  for (let i = 0; i < tries; i++) {
    try {
      return await courtAuctionFetch(url, { ...init, signal: AbortSignal.timeout(REQ_TIMEOUT_MS) });
    } catch (e) {
      lastErr = e;
      if (i < tries - 1) {
        const backoff = 2_000 * (i + 1) + rnd(0, 1_000);
        console.warn(`[courtauction] fetch 재시도 ${i + 1}/${tries - 1}: ${e instanceof Error ? e.message : e} — ${Math.round(backoff / 1000)}s 후`);
        await wait(backoff);
      }
    }
  }
  throw lastErr;
}

// ── 쿠키 관리 ─────────────────────────────────────────────────────────
class CookieJar {
  private store = new Map<string, string>();

  ingest(setCookie: string | null): void {
    if (!setCookie) return;
    for (const part of setCookie.split(/,(?=\s*\w+=)/)) {
      const kv = part.trim().split(';')[0]?.trim();
      if (!kv) continue;
      const eq = kv.indexOf('=');
      if (eq < 0) continue;
      this.store.set(kv.slice(0, eq).trim(), kv.slice(eq + 1).trim());
    }
  }

  header(): string {
    return [...this.store.entries()].map(([k, v]) => `${k}=${v}`).join('; ');
  }
}

export class CourtAuctionBlockedError extends Error {
  constructor() {
    super('COURT_BLOCKED: 법원경매 IP 차단 — 다른 IP(로컬 PC/RPi)에서 실행 필요');
    this.name = 'CourtAuctionBlockedError';
  }
}

// ── HTTP 헬퍼 ─────────────────────────────────────────────────────────
interface FetchOpts {
  body?: unknown;
  cookies: CookieJar;
  referer?: string;
  headers?: Record<string, string>; // WebSquare 필수 헤더(submissionid·sc-userid 등) 주입용
}

async function post(path: string, { body, cookies, referer, headers: extra }: FetchOpts): Promise<unknown> {
  await rateGate();
  const res = await crawlFetchRetry(BASE + path, {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json; charset=UTF-8',
      Accept: 'application/json, text/javascript, */*; q=0.01',
      'X-Requested-With': 'XMLHttpRequest',
      'User-Agent': UA,
      Referer: referer ?? BASE + '/pgj/index.on',
      Origin: BASE,
      Cookie: cookies.header(),
      ...extra,
    },
    body: JSON.stringify(body),
  });
  cookies.ingest(res.headers.get('set-cookie'));
  if (!res.ok) throw new Error(`HTTP ${res.status} ${path}`);
  return res.json();
}

/** 세션 초기화 (JSESSIONID + WMONID 취득) */
async function initSession(cookies: CookieJar): Promise<void> {
  await rateGate();
  const res = await crawlFetchRetry(BASE + '/pgj/index.on', {
    headers: {
      Accept: 'text/html,application/xhtml+xml,*/*;q=0.8',
      'Accept-Language': 'ko-KR,ko;q=0.9',
      'User-Agent': UA,
    },
  });
  cookies.ingest(res.headers.get('set-cookie'));
  await wait(rnd(2_000, 4_000)); // 사람처럼 페이지를 잠시 봄
}

// ── 데이터 정규화 ─────────────────────────────────────────────────────
/** 법원 용도 중분류(mclsUtilCd) 가운데 주거용 건물. 오피스텔(소분류 20110)이 여기에 든다. */
const RESIDENTIAL_MCLS = '20100';

/**
 * 용도명 → PropertyType (법원경매 고유 체계).
 * '상가,오피스텔,근린시설'은 세 용도를 묶은 이름이라 이름만으로는 오피스텔인지 알 수 없다 — 이 이름이 붙은
 * 활성 매물 1,663건 중 1,062건이 주거용 건물이 아니었다(근린생활시설 751건, 판매시설 61건 등).
 * 그래서 묶음 이름일 때는 용도 중분류가 주거용 건물이 아니면 상가로 본다. 그 물건들의 낙찰가율 중앙값은 49%로
 * 오피스텔(65~71%)과 다른 집단이었다. 주거용 안의 소분류(아파트·다세대 코드 107건)는 실거래로 확인되는 비율이
 * 낮아 가르지 않고 오피스텔로 둔다.
 */
export function mapUsgCd(cd: string | undefined, bigo: string | undefined, mclsUtilCd?: string): Listing['propertyType'] {
  const s = `${cd ?? ''} ${bigo ?? ''}`;
  if (/아파트|APT/.test(s)) return 'apartment';
  if (/오피스텔/.test(cd ?? '') && /상가|근린/.test(cd ?? '') && mclsUtilCd && mclsUtilCd !== RESIDENTIAL_MCLS) return 'commercial';
  if (/오피스텔/.test(s)) return 'officetel';
  if (/다세대|연립|다가구|빌라/.test(s)) return 'villa';
  if (/단독/.test(s)) return 'house';
  if (/상가|근린|점포|오피스|업무|공장|창고/.test(s)) return 'commercial';
  if (/토지|임야|농지|전|답/.test(s)) return 'land';
  return 'other';
}

/** 법원경매 날짜 문자열 (YYYYMMDD or YYYY.MM.DD) → ISO YYYY-MM-DD */
export function parseCourtDate(s: string | undefined): string | undefined {
  if (!s) return undefined;
  const clean = s.replace(/\./g, '');
  if (/^\d{8}$/.test(clean)) {
    // YYYYMMDD → YYYY.MM.DD을 parseKoreanDate로 위임하여 불가능한 날짜 거부
    return parseKoreanDate(`${clean.slice(0, 4)}.${clean.slice(4, 6)}.${clean.slice(6, 8)}`);
  }
  return parseKoreanDate(s);
}

/** 금액 문자열("1,234,567,000") → 숫자 */
export function parseMoney(s: string | undefined): number {
  if (!s) return 0;
  const n = parseInt(s.replace(/,/g, '').trim(), 10);
  return isNaN(n) ? 0 : n;
}


const PHOTO_KEY_RE = /(url|src|path|file|photo|image|img|thumb|thum)/i;
const PHOTO_URL_RE = /\.(?:jpe?g|png|webp|gif)(?:\?|#|$)|(?:photo|image|img|thumb|thum|atch|file|down|download)/i;
const NON_LISTING_IMAGE_RE = /logo|icon|btn|button|blank|spacer|bg[_-]|banner|sprite|\.svg(?:\?|#|$)/i;

function normalizeCourtPhotoUrl(raw: string, baseUrl: string): string | null {
  const trimmed = raw.trim();
  if (!trimmed || /^data:/i.test(trimmed)) return null;
  // base64 본문에 icon/btn 같은 우연히 포함된 글자가 로고 필터에 걸리면 안 된다.
  const inlinePhoto = inlinePhotoDataUrl(trimmed);
  if (inlinePhoto) return inlinePhoto;
  if (isBase64Blob(trimmed)) return null;
  if (NON_LISTING_IMAGE_RE.test(trimmed)) return null;
  if (!PHOTO_URL_RE.test(trimmed)) return null;
  try {
    if (trimmed.startsWith('//')) return `https:${trimmed}`;
    return new URL(trimmed, baseUrl).toString();
  } catch {
    return null;
  }
}

export function extractCourtPhotoUrls(detail: unknown, baseUrl = BASE): string[] {
  const out: string[] = [];
  const seen = new Set<string>();
  const visited = new Set<object>();

  function pushCandidate(value: string): void {
    const normalized = normalizeCourtPhotoUrl(value, baseUrl);
    if (!normalized || seen.has(normalized)) return;
    seen.add(normalized);
    out.push(normalized);
  }

  function walk(value: unknown, keyHint = ''): void {
    if (out.length >= 15 || value == null) return;
    if (typeof value === 'string') {
      if (PHOTO_KEY_RE.test(keyHint) || PHOTO_URL_RE.test(value)) pushCandidate(value);
      return;
    }
    if (typeof value !== 'object') return;
    if (visited.has(value)) return;
    visited.add(value);
    if (Array.isArray(value)) {
      for (const item of value) walk(item, keyHint);
      return;
    }
    const record = value as Record<string, unknown>;
    const inlineFile = typeof record.picFile === 'string' ? inlinePhotoDataUrl(record.picFile) : null;
    for (const [key, nested] of Object.entries(record)) {
      if (inlineFile && (key === 'picFileUrl' || key === 'picTitlNm')) continue;
      walk(nested, key);
      if (out.length >= 15) return;
    }
  }

  walk(detail);
  return out.slice(0, 15);
}

/** 법원코드 → 법원명 */
function courtName(code: string): string {
  return allCourts().find((c) => c.code === code)?.name ?? code;
}

// ── 검색 결과 행 → ScrapedListing ───────────────────────────────────
// eslint-disable-next-line @typescript-eslint/no-explicit-any
export function rowToScraped(row: any, courtCode: string): ScrapedListing | null {
  // srnSaNo = "2008타경25092"(표시 포맷, deonakchal과 일치) 우선, 없으면 saNo(숫자)
  const rawCsNo: string = row.srnSaNo ?? row.saNo ?? '';
  if (!rawCsNo) return null;

  // 진행 중인 물건만 (mulJinYn="Y", 종결/취하 제외)
  if (row.mulJinYn === 'N') return null;

  const appraisal = parseMoney(row.gamevalAmt);
  // 이번 기일 최저가는 notifyMinmaePrice1이다. minmaePrice는 유찰 물건에서 직전 회차 값(한 회차 높음)이라 폴백으로만 쓴다.
  const minBid = parseMoney(row.notifyMinmaePrice1) || parseMoney(row.minmaePrice);
  if (!appraisal && !minBid) return null;

  const address = (row.realSt ?? row.printSt ?? '').replace(/\s+/g, ' ').trim();
  if (!address) return null;

  const failCount = parseInt(row.yuchalCnt ?? '0', 10) || 0;
  const saleDate = parseCourtDate(row.maeGiil ?? row.maeHh1);
  const propertyType = mapUsgCd(row.dspslUsgNm, row.mulBigo, row.mclsUtilCd); // 용도명 텍스트("아파트"…). maemulUtilCd는 숫자코드라 안 됨
  const itemNo = row.maemulSer ?? row.mokmulSer ?? '1';
  // 경쟁 신호(검색행에 이미 옴): 조회수 inqCnt · 관심물건수 gwansMulRegCnt. 낮을수록 저경쟁.
  // 참고: 법원경매 검색 응답의 inqCnt는 현재 항상 "0"(목록 단계 미노출) → 실질 신호는 관심수(gwansMulRegCnt).
  const inq = parseInt(row.inqCnt ?? '', 10);
  const interest = parseInt(row.gwansMulRegCnt ?? '', 10);
  // 법원이 주는 물건 좌표(KATEC). 있으면 주소 지오코딩보다 우선한다 — 같은 행의 주소와 항상 짝이 맞는다.
  const coords = courtRowCoords(row);

  const listing: Listing = {
    caseNo: normalizeCaseNo(rawCsNo),
    itemNo: String(itemNo),
    court: courtName(row.boCd ?? courtCode),
    address,
    propertyType,
    appraisalValue: appraisal,
    minBidPrice: minBid || Math.round(appraisal * 0.8),
    minBidRatio: appraisal ? Math.round((minBid / appraisal) * 100) : undefined,
    failCount,
    saleDate,
    // 상세를 못 받은 물건도 면적이 있어야 '같은 면적' 실거래 비교군을 쓴다. 목록 응답에 건물 표시가 들어 있다.
    areaM2: parseExclusiveArea(row.pjbBuldList) ?? undefined,
    lat: coords?.lat,
    lng: coords?.lng,
    inquiryCount: Number.isFinite(inq) ? inq : undefined,
    interestCount: Number.isFinite(interest) ? interest : undefined,
    source: 'courtauction',
    // 법원경매 신규 사이트(WebSquare SPA)는 사건별 딥링크 미지원 — 상세화면(PGJ15BM01) URL 직접 진입은
    // 부모 화면 컨텍스트가 없어 '부모 객체' 오류로 빈 화면이 된다. 단독으로 열리는 메인만 걸고 사건번호로 검색.
    sourceUrl: `${BASE}/pgj/index.on`,
    rawJson: row,
    crawledAt: new Date().toISOString(),
  };

  return { listing };
}

// ── 상세 검색 공용 srchInfo (WebSquare dma 맵) — 검색은 dma_srchGdsDtlSrchInfo로, 상세는 srchInfo로 감싼다 ──
function buildSrchInfo(courtCode: string): Record<string, unknown> {
  return {
    rletDspslSpcCondCd: '', bidDvsCd: '000331', mvprpRletDvsCd: '00031R', cortAuctnSrchCondCd: '0004601',
    rprsAdongSdCd: '', rprsAdongSggCd: '', rprsAdongEmdCd: '', rdnmSdCd: '', rdnmSggCd: '', rdnmNo: '',
    mvprpDspslPlcAdongSdCd: '', mvprpDspslPlcAdongSggCd: '', mvprpDspslPlcAdongEmdCd: '',
    rdDspslPlcAdongSdCd: '', rdDspslPlcAdongSggCd: '', rdDspslPlcAdongEmdCd: '',
    cortOfcCd: courtCode, jdbnCd: '', execrOfcDvsCd: '',
    lclDspslGdsLstUsgCd: '', mclDspslGdsLstUsgCd: '', sclDspslGdsLstUsgCd: '', cortAuctnMbrsId: '',
    aeeEvlAmtMin: '', aeeEvlAmtMax: '', lwsDspslPrcRateMin: '', lwsDspslPrcRateMax: '',
    flbdNcntMin: '', flbdNcntMax: '', objctArDtsMin: '', objctArDtsMax: '',
    mvprpArtclKndCd: '', mvprpArtclNm: '', mvprpAtchmPlcTypCd: '', notifyLoc: 'off', lafjOrderBy: '',
    pgmId: 'PGJ151F01', csNo: '', cortStDvs: '1', statNum: 1,
    bidBgngYmd: ymdKST(COURT_BID_START_OFFSET_DAYS), bidEndYmd: ymdKST(COURT_BID_START_OFFSET_DAYS + COURT_BID_DAYS),
    dspslDxdyYmd: '', fstDspslHm: '', scndDspslHm: '', thrdDspslHm: '', fothDspslHm: '',
    dspslPlcNm: '', lwsDspslPrcMin: '', lwsDspslPrcMax: '', grbxTypCd: '', gdsVendNm: '',
    fuelKndCd: '', carMdyrMax: '', carMdyrMin: '', carMdlNm: '', sideDvsCd: '',
  };
}

/** 법원 코드 발견/검증(discover:courts용) — 코드 하나로 1페이지 검색 후 결과 건수·주소 시군구 요약 반환.
 *  차단이면 CourtAuctionBlockedError. 실제 사이트가 응답해야 하므로 VM(집-IP 프록시)에서만 유효. */
export interface CourtProbe { code: string; count: number; regions: string[]; sampleAddress: string | null }
export async function probeCourt(cortOfcCd: string): Promise<CourtProbe> {
  const cookies = new CookieJar();
  await initSession(cookies);
  const body = {
    dma_pageInfo: { pageNo: 1, pageSize: COURT_PAGE_SIZE, bfPageNo: '', startRowNo: '', totalCnt: '', totalYn: 'Y', groupTotalCount: '' },
    dma_srchGdsDtlSrchInfo: buildSrchInfo(cortOfcCd),
  };
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  const resp = (await post('/pgj/pgjsearch/searchControllerMain.on', {
    body, cookies,
    referer: `${BASE}/pgj/index.on?w2xPath=/pgj/ui/pgj100/PGJ151F00.xml`,
    headers: { submissionid: 'mf_wfm_mainFrame_sbm_selectGdsDtlSrch', 'sc-userid': 'SYSTEM' },
  })) as any;
  const data = resp?.data;
  if (data?.ipcheck === false) throw new CourtAuctionBlockedError();
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  const rows: any[] = Array.isArray(data?.dlt_srchResult) ? data.dlt_srchResult : [];
  const addrs = rows.map((r) => String(r.realSt ?? r.printSt ?? '').replace(/\s+/g, ' ').trim()).filter(Boolean);
  const cnt = new Map<string, number>();
  for (const a of addrs) {
    const k = a.split(/\s+/).slice(0, 2).join(' ');
    cnt.set(k, (cnt.get(k) ?? 0) + 1);
  }
  const regions = [...cnt.entries()].sort((a, b) => b[1] - a[1]).slice(0, 3).map(([k, n]) => `${k}(${n})`);
  return { code: cortOfcCd, count: rows.length, regions, sampleAddress: addrs[0] ?? null };
}

// ── 상세 API: 매각물건명세서 기반 권리 데이터(최선순위설정·비고·배당종기) ──
/** 상세 조회 — selectAuctnCsSrchRslt.on (dma_srchGdsDtlSrch 본문 + submissionid 헤더). dma_result 반환(라이브 캡처로 확정). */
// eslint-disable-next-line @typescript-eslint/no-explicit-any
async function fetchDetail(csNo: string, cortOfcCd: string, dspslGdsSeq: string, srchInfo: Record<string, unknown>, cookies: CookieJar): Promise<any | null> {
  const body = { dma_srchGdsDtlSrch: { csNo, cortOfcCd, dspslGdsSeq, pgmId: 'PGJ151F01', srchInfo } };
  try {
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    const res = (await post('/pgj/pgj15B/selectAuctnCsSrchRslt.on', {
      body, cookies,
      referer: `${BASE}/pgj/index.on?w2xPath=/pgj/ui/pgj100/PGJ151F00.xml`,
      headers: { submissionid: 'mf_wfm_mainFrame_sbm_selectGdsDtlSrchDtlInfo', 'sc-userid': 'SYSTEM' },
    })) as any;
    if (res?.data?.ipcheck === false) throw new CourtAuctionBlockedError();
    return res?.data?.dma_result ?? null;
  } catch (e) {
    if (e instanceof CourtAuctionBlockedError) throw e;
    return null;
  }
}

export async function fetchCourtDetail(
  csNo: string,
  cortOfcCd: string,
  dspslGdsSeq = '1',
  cookies?: CookieJar,
): Promise<unknown | null> {
  const jar = cookies ?? new CookieJar();
  if (!cookies) await initSession(jar);
  return fetchDetail(csNo, cortOfcCd, dspslGdsSeq, buildSrchInfo(cortOfcCd), jar);
}

// ── 결과 수집(Phase 1): 상세의 gdsDspslDxdyLst(매각기일 내역)에서 회차별 결과·낙찰가 추출 ──
export interface SaleResultRound {
  date: string;            // 기일 ISO (YYYY-MM-DD)
  kindCd: string;          // auctnDxdyKndCd (01 매각기일 / 02 매각결정기일 …)
  resultCd: string | null; // auctnDxdyRsltCd 원본 코드 (002=유찰 등)
  minPrice: number | null; // tsLwsDspslPrc 해당 기일 최저매각가
  soldAmount: number | null; // dspslAmt 매각가(낙찰가) — 매각된 기일만
  sold: boolean;           // dspslAmt>0 이면 매각(낙찰)
}

function findCourt(name: string): { code: string; name: string } | null {
  const courts = allCourts();
  const raw = name.trim();
  const exact = courts.find((c) => c.name === raw);
  if (exact) return exact;
  const key = raw
    .replace(/\s+/g, '')
    .replace(/(지방법원|지원)/g, '')
    .replace(/\d+계.*$/, '');
  if (!key) return null;
  return courts.find((c) => c.name.replace(/\s+/g, '').includes(key)) ?? null;
}

/** 법원명 → 법원코드(cortOfcCd). 결과 폴러가 DB의 court명으로 상세 조회 시 필요. */
export function courtCodeByName(name: string): string | null {
  return findCourt(name)?.code ?? null;
}

/** 담당계가 붙은 표기('인천8계')를 법원명('인천지방법원')으로. 매물 식별 키에 들어가므로 저장 전에 맞춘다. 모르는 표기는 그대로. */
export function canonicalCourt(name: string): string {
  return findCourt(name)?.name ?? name.trim();
}

/** 상세 조회 가능한(코드 매핑 보유) 법원명 목록 — 결과 폴러 SQL 필터용(미매핑 법원에 슬롯 낭비 방지). */
export function queryableCourtNames(): string[] {
  return allCourts().map((c) => c.name);
}

/** 상세 dma_result → 회차별 기일결과. 응찰자수는 이 엔드포인트에 없음(추후 별도 캡처). */
// eslint-disable-next-line @typescript-eslint/no-explicit-any
export function parseSaleResults(dma: any): SaleResultRound[] {
  const out: SaleResultRound[] = [];
  for (const r of (dma?.gdsDspslDxdyLst ?? [])) {
    const ymd = String(r.dxdyYmd ?? '').trim();
    const date = /^\d{8}$/.test(ymd) ? `${ymd.slice(0, 4)}-${ymd.slice(4, 6)}-${ymd.slice(6, 8)}` : (parseCourtDate(ymd) ?? null);
    if (!date) continue;
    const amt = Number(r.dspslAmt) || 0;
    out.push({
      date, kindCd: String(r.auctnDxdyKndCd ?? ''), resultCd: r.auctnDxdyRsltCd != null ? String(r.auctnDxdyRsltCd) : null,
      minPrice: Number(r.tsLwsDspslPrc) || null, soldAmount: amt > 0 ? amt : null, sold: amt > 0,
    });
  }
  return out;
}

/**
 * 다음(예정) 매각기일 — 회차 목록에서 매각기일(kindCd '01') & 오늘 이후 & 미낙찰 중 가장 이른 것.
 * 유찰되면 법원이 다음 회차를 잡으므로, 이를 gm_listings.sale_date에 반영해 D+로 죽지 않게 한다.
 */
export function nextSaleDate(rounds: SaleResultRound[], today: string): { date: string; minPrice: number | null } | null {
  const upcoming = rounds
    .filter((r) => r.kindCd === '01' && !r.sold && r.date >= today)
    .sort((a, b) => a.date.localeCompare(b.date));
  return upcoming[0] ? { date: upcoming[0].date, minPrice: upcoming[0].minPrice } : null;
}

/** 과거 매각기일 중 미낙찰(유찰) 회차 수 — fail_count 갱신용. */
export function failedRoundCount(rounds: SaleResultRound[], today: string): number {
  return rounds.filter((r) => r.kindCd === '01' && !r.sold && r.date < today).length;
}

/**
 * 여러 사건의 기일결과를 세션 1회로 배치 조회(폴라이트 지연).
 * onResult 콜백을 주면 **사건별 즉시 콜백**(중단/타임아웃에도 부분 진행 보존). 반환 Map은 누적 결과.
 */
export async function collectSaleResults(
  cases: { caseNo: string; cortOfcCd: string; itemNo: string }[],
  onResult?: (key: string, rounds: SaleResultRound[]) => Promise<void> | void,
): Promise<Map<string, SaleResultRound[]>> {
  const cookies = new CookieJar();
  await initSession(cookies);
  const out = new Map<string, SaleResultRound[]>();
  for (const c of cases) {
    try {
      const dma = await fetchDetail(c.caseNo, c.cortOfcCd, c.itemNo, buildSrchInfo(c.cortOfcCd), cookies);
      if (dma) {
        const rounds = parseSaleResults(dma);
        const key = `${c.cortOfcCd}|${c.caseNo}|${c.itemNo}`;
        out.set(key, rounds);
        if (onResult && rounds.length) await onResult(key, rounds);
      }
    } catch (e) {
      if (e instanceof CourtAuctionBlockedError) throw e;
    }
    await new Promise((r) => setTimeout(r, 400)); // 폴라이트 간격
  }
  return out;
}

// ── 경매사건검색(pgj15A) — 과거/종결 사건의 낙찰가·결과 소급 수집 (S1 스펙: docs/courtauction-result-endpoint.md) ──
/** pgj15A 응답(res.data) → 해당 물건(itemNo)의 회차별 결과. 결과코드 001=매각/002=유찰, 낙찰가=물건 dspslAmt. */
// eslint-disable-next-line @typescript-eslint/no-explicit-any
export function parseCaseResult(data: any, itemNo = '1'): SaleResultRound[] {
  const objs: any[] = data?.dlt_dspslGdsDspslObjctLst ?? [];
  const obj = objs.find((o) => String(o.dspslGdsSeq) === String(itemNo)) ?? objs[0];
  const soldAmt = Number(obj?.dspslAmt) || 0;
  const mins = [obj?.fstPbancLwsDspslPrc, obj?.scndPbancLwsDspslPrc, obj?.thrdPbancLwsDspslPrc, obj?.fothPbancLwsDspslPrc].map((x) => Number(x) || null);
  const rows: any[] = (data?.dlt_rletCsGdsDtsDxdyInf ?? []).filter((r: any) => r.dspslGdsSeq == null || String(r.dspslGdsSeq) === String(itemNo));
  const out: SaleResultRound[] = [];
  let saleIdx = 0; // 매각기일(kind 01) 순번 → 차수별 최저가 매핑
  for (const r of rows) {
    const ymd = String(r.dxdyYmd ?? '').trim();
    const date = /^\d{8}$/.test(ymd) ? `${ymd.slice(0, 4)}-${ymd.slice(4, 6)}-${ymd.slice(6, 8)}` : (parseCourtDate(ymd) ?? null);
    if (!date) continue;
    const kindCd = String(r.auctnDxdyKndCd ?? '');
    const resultCd = r.auctnDxdyRsltCd != null ? String(r.auctnDxdyRsltCd) : null;
    const sold = resultCd === '001'; // 001=매각, 002=유찰
    const minPrice = kindCd === '01' ? (mins[saleIdx] ?? null) : null;
    if (kindCd === '01') saleIdx++;
    out.push({ date, kindCd, resultCd, minPrice, soldAmount: sold && soldAmt > 0 ? soldAmt : null, sold });
  }
  return out;
}

// eslint-disable-next-line @typescript-eslint/no-explicit-any
async function postCaseResult(caseNo: string, cortOfcCd: string, cookies: CookieJar): Promise<any | null> {
  const body = { dma_srchCsDtlInf: { cortOfcCd, csNo: caseNo } };
  const res = (await post('/pgj/pgj15A/selectAuctnCsSrchRslt.on', {
    body, cookies,
    referer: `${BASE}/pgj/index.on?w2xPath=/pgj/ui/pgj100/PGJ15AF01.xml`,
    headers: { submissionid: 'mf_wfm_mainFrame_sbm_selectCsDtlInf', 'sc-userid': 'SYSTEM' },
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
  })) as any;
  if (res?.data?.ipcheck === false) throw new CourtAuctionBlockedError();
  return res?.data ?? null;
}

/** 여러 사건의 결과를 경매사건검색(pgj15A)으로 세션 1회 배치 조회. 과거/종결 사건 소급용. */
export async function collectCaseResults(
  cases: { caseNo: string; cortOfcCd: string; itemNo: string }[],
  onResult?: (key: string, rounds: SaleResultRound[]) => Promise<void> | void,
): Promise<Map<string, SaleResultRound[]>> {
  const cookies = new CookieJar();
  await initSession(cookies);
  const out = new Map<string, SaleResultRound[]>();
  for (const c of cases) {
    try {
      const data = await postCaseResult(c.caseNo, c.cortOfcCd, cookies);
      if (data) {
        const rounds = parseCaseResult(data, c.itemNo);
        const key = `${c.cortOfcCd}|${c.caseNo}|${c.itemNo}`;
        out.set(key, rounds);
        if (onResult && rounds.length) await onResult(key, rounds);
      }
    } catch (e) {
      if (e instanceof CourtAuctionBlockedError) throw e;
    }
    await new Promise((r) => setTimeout(r, 400));
  }
  return out;
}

// ── 문건·송달 내역(사건상세조회 > 문건/송달내역, PGJ15AF03) ──
/** '2026타경50708' → 법원 내부 사건번호 '20260130050708'(연도 4 + 사건부호 타경 0130 + 일련번호 6자리). 타경이 아니면 null. */
export function courtInternalCaseNo(caseNo: string): string | null {
  const m = caseNo.replace(/\s+/g, '').match(/^(\d{4})타경(\d{1,6})$/);
  return m ? `${m[1]}0130${m[2]!.padStart(6, '0')}` : null;
}

export interface CaseDocuments { docs: CaseEvent[]; deliveries: CaseEvent[] }

const cell = z.string().nullish();
/** selectDlvrOfdocDtsDtl.on 응답의 data. 차단 응답은 ipcheck=false 만 오고 목록이 없다. */
const CaseDocsData = z.object({
  ipcheck: z.boolean().optional(),
  dlt_ofdocDtsLst: z.array(z.object({ ofdocRcptYmd: cell, rcptDts: cell, rcptRslt: cell })).optional(),
  dlt_dlvrDtsLst: z.array(z.object({ dlvrbkRegYmd: cell, dlvrDts: cell, lastDlvrblRchYmd: cell })).optional(),
});
type CaseDocsData = z.infer<typeof CaseDocsData>;

const cellText = (v: string | null | undefined): string => (v ?? '').replace(/\s+/g, ' ').trim();

function caseEvent(kind: CaseEvent['kind'], ymd: string | null | undefined, text: string | null | undefined, result: string | null | undefined): CaseEvent | null {
  // 달력에 없는 날짜(00000000, 20260230)가 한 줄이라도 저장 SQL 에 들어가면 그 사건 전체 저장이 실패한다.
  const date = /^\d{8}$/.test(cellText(ymd)) ? parseCourtDate(cellText(ymd)) : undefined;
  const body = cellText(text);
  return date && body ? { kind, date, text: body, result: cellText(result) } : null;
}

function caseDocumentsOf(data: CaseDocsData): CaseDocuments | null {
  // 차단 응답이 빈 목록을 달고 와도 "문건 0건"으로 읽지 않는다.
  if (data.ipcheck === false || !data.dlt_ofdocDtsLst || !data.dlt_dlvrDtsLst) return null;
  return {
    docs: data.dlt_ofdocDtsLst.map((r) => caseEvent('doc', r.ofdocRcptYmd, r.rcptDts, r.rcptRslt)).filter((e) => e !== null),
    deliveries: data.dlt_dlvrDtsLst.map((r) => caseEvent('delivery', r.dlvrbkRegYmd, r.dlvrDts, r.lastDlvrblRchYmd)).filter((e) => e !== null),
  };
}

/**
 * selectDlvrOfdocDtsDtl.on 응답의 data → 문건·송달 목록. 목록이 없거나 형식이 다른 응답은 null —
 * "문건 0건"과 구분해 저장된 내역을 덮어쓰지 않게 한다. 날짜나 문구가 빈 줄은 버린다.
 */
export function parseCaseDocuments(data: unknown): CaseDocuments | null {
  const parsed = CaseDocsData.safeParse(data);
  return parsed.success ? caseDocumentsOf(parsed.data) : null;
}

/** 연속으로 이만큼 실패하면 남은 사건을 포기한다 — 사이트 장애·형식 변경 때 헛호출을 줄인다. */
export const CASE_DOCS_MAX_CONSECUTIVE_FAILURES = 5;

export interface CaseDocsTarget { court: string; caseNo: string; cortOfcCd: string }

/** 차단 응답 — 목록 필드가 어떤 모양으로 오든 ipcheck=false 하나로 판정한다. */
const BlockedEnvelope = z.object({ data: z.object({ ipcheck: z.literal(false) }) });
const CaseDocsEnvelope = z.object({ data: CaseDocsData });

export interface CaseDocsIo {
  /** 사건 1건의 문건·송달 응답(JSON)을 받아 온다. csNo 는 법원 내부 14자리. */
  request: (target: CaseDocsTarget, csNo: string) => Promise<unknown>;
  /** 사건 사이에 쉰다. */
  pause: () => Promise<void>;
}

/**
 * 문건·송달 수집 순회(요청·대기는 io 로 주입). 사건마다 onResult 또는 onFailure 를 정확히 한 번 부른다.
 * IP 차단(ipcheck=false)이면 그 사건을 실패로 알린 뒤 CourtAuctionBlockedError 로 즉시 멈추고,
 * 연속 실패가 CASE_DOCS_MAX_CONSECUTIVE_FAILURES 건이면 Error 로 멈춘다.
 */
export async function runCaseDocsCollection(
  targets: CaseDocsTarget[],
  io: CaseDocsIo,
  onResult: (target: CaseDocsTarget, documents: CaseDocuments) => Promise<void>,
  onFailure: (target: CaseDocsTarget, message: string) => Promise<void>,
): Promise<void> {
  let consecutiveFailures = 0;
  for (const target of targets) {
    const csNo = courtInternalCaseNo(target.caseNo);
    if (!csNo) { await onFailure(target, '타경 사건번호가 아님'); continue; }
    let documents: CaseDocuments | null = null;
    let failure = '응답에 문건·송달 목록이 없음';
    let blocked = false;
    try {
      const res = await io.request(target, csNo);
      if (BlockedEnvelope.safeParse(res).success) blocked = true;
      else {
        const envelope = CaseDocsEnvelope.safeParse(res);
        if (envelope.success) documents = caseDocumentsOf(envelope.data.data);
      }
    } catch (e) {
      if (e instanceof CourtAuctionBlockedError) blocked = true;
      else failure = e instanceof Error ? e.message : String(e);
    }
    if (blocked) {
      await onFailure(target, 'IP 차단(ipcheck=false)');
      throw new CourtAuctionBlockedError();
    }
    if (documents) {
      consecutiveFailures = 0;
      await onResult(target, documents);
    } else {
      consecutiveFailures += 1;
      await onFailure(target, failure);
      if (consecutiveFailures >= CASE_DOCS_MAX_CONSECUTIVE_FAILURES) {
        throw new Error(`문건·송달 조회가 연속 ${consecutiveFailures}건 실패해 중단: ${failure}`);
      }
    }
    await io.pause();
  }
}

/**
 * 여러 사건의 문건·송달 내역을 세션 1회로 순차 조회한다. 사건당 요청 1건, 요청 사이에는 전역 간격(rateGate) 위에
 * 1.5~3.5초를 쉰다. 멈춤 조건은 runCaseDocsCollection 참고.
 */
export async function collectCaseDocuments(
  targets: CaseDocsTarget[],
  onResult: (target: CaseDocsTarget, documents: CaseDocuments) => Promise<void>,
  onFailure: (target: CaseDocsTarget, message: string) => Promise<void>,
): Promise<void> {
  if (targets.length === 0) return;
  const cookies = new CookieJar();
  await initSession(cookies);
  await runCaseDocsCollection(targets, {
    request: (target, csNo) => post('/pgj/pgj15A/selectDlvrOfdocDtsDtl.on', {
      body: { dma_srchDlvrOfdocDts: { cortOfcCd: target.cortOfcCd, csNo, srchFlag: 'F' } },
      cookies,
      referer: `${BASE}/pgj/index.on?w2xPath=/pgj/ui/pgj100/PGJ15AF01.xml`,
      headers: { submissionid: 'mf_wfm_mainFrame_tac_srchRsltDvs_contents_content3_body_sbm_selectDlvrOfdocDts', 'sc-userid': 'SYSTEM' },
    }),
    pause: () => wait(rnd(1_500, 3_500)),
  }, onResult, onFailure);
}

// ── 배당요구종기 공고(경매 예정 사건) ─────────────────────────────────
/** 법원이 문자열·숫자를 섞어 주는 칸. */
const UpcomingCell = z.union([z.string(), z.number()]).nullish();
const upcomingText = (v: string | number | null | undefined): string => (v == null ? '' : String(v)).replace(/\s+/g, ' ').trim();

/**
 * 공고 한 줄. 채권자·채무자·소유자 이름(rprsCrdtrNm·rprsDebtrOwnrNm·realOwnr·realDebtr 등)은 스키마에 넣지 않아
 * 파싱 단계에서 버려진다.
 */
const UpcomingRow = z.object({
  userCsNo: UpcomingCell, cortAuctnJdbnNm: UpcomingCell, auctnLstDvsCd: UpcomingCell, dspslObjctCnt: UpcomingCell,
  adongSdNm: UpcomingCell, adongSggNm: UpcomingCell, adongEmdNm: UpcomingCell, adongRiNm: UpcomingCell,
  rprsLtnoAddr: UpcomingCell, bldNm: UpcomingCell, realSt: UpcomingCell,
  rdnmSdNm: UpcomingCell, rdnmSggNm: UpcomingCell, rdEubMyun: UpcomingCell, rdnm: UpcomingCell, rdnmBldNo: UpcomingCell,
  csCmdcYmd: UpcomingCell, dstrtDemnLstprdPbancYmd: UpcomingCell, dstrtDemnLstprdYmd: UpcomingCell,
});
const UpcomingData = z.object({ ipcheck: z.boolean().nullish(), dlt_lstprdPbancCorOfc: z.array(UpcomingRow) });
const UpcomingEnvelope = z.object({ data: UpcomingData });

const upcomingDate = (v: string | number | null | undefined): string | null => {
  const s = upcomingText(v);
  return /^\d{8}$/.test(s) ? (parseCourtDate(s) ?? null) : null;
};

/**
 * 배당요구종기 공고 응답(data) → 사건 목록. 목록 필드가 없거나 차단 응답(ipcheck=false)이면 null, 빈 목록이면 [].
 * 좌표를 찾는 데 쓰는 jibunAddress 는 번지가 있을 때만, roadAddress 는 도로명과 건물번호가 다 있을 때만 채운다
 * (읍면동·도로 한가운데 좌표로 떨어지지 않게). 표시용 address 는 번지가 없어도 읍면동까지 적는다.
 * 타경 사건번호가 아니거나 소재지가 없는 줄, 부동산이 아닌 줄(자동차 등)은 버린다.
 */
export function parseUpcomingCases(data: unknown): UpcomingCase[] | null {
  const parsed = UpcomingData.safeParse(data);
  if (!parsed.success || parsed.data.ipcheck === false) return null;
  const out: UpcomingCase[] = [];
  for (const r of parsed.data.dlt_lstprdPbancCorOfc) {
    const caseNo = upcomingText(r.userCsNo);
    const sido = upcomingText(r.adongSdNm);
    const sigungu = upcomingText(r.adongSggNm);
    const dong = upcomingText(r.adongEmdNm);
    const lot = upcomingText(r.rprsLtnoAddr);
    const area = [sido, sigungu, dong, upcomingText(r.adongRiNm)].filter(Boolean).join(' ');
    const jibunAddress = lot ? `${area} ${lot}` : '';
    const address = upcomingText(r.realSt) || jibunAddress || area;
    const listKind = upcomingText(r.auctnLstDvsCd);
    // 부동산(토지·건물·집합건물)만 남긴다. 04 는 자동차(소재지가 "사용본거지 : …")였고, 모르는 구분도 받지 않는다.
    if (!/^\d{4}타경\d{1,7}$/.test(caseNo) || !sido || !address || !(listKind in LIST_KIND_LABEL)) continue;
    const road = upcomingText(r.rdnm);
    const roadNo = upcomingText(r.rdnmBldNo);
    const count = Number(upcomingText(r.dspslObjctCnt));
    out.push({
      caseNo,
      dept: upcomingText(r.cortAuctnJdbnNm),
      listKind,
      objectCount: Number.isInteger(count) && count > 0 ? count : 1,
      sido, sigungu, dong, address, jibunAddress,
      roadAddress: road && roadNo
        ? [upcomingText(r.rdnmSdNm), upcomingText(r.rdnmSggNm), upcomingText(r.rdEubMyun), road, roadNo].filter(Boolean).join(' ')
        : '',
      buildingName: upcomingText(r.bldNm),
      decidedOn: upcomingDate(r.csCmdcYmd),
      announcedOn: upcomingDate(r.dstrtDemnLstprdPbancYmd),
      claimDeadline: upcomingDate(r.dstrtDemnLstprdYmd),
    });
  }
  return out;
}

export interface CourtDept { code: string; name: string }

const CourtDeptEnvelope = z.object({
  data: z.object({ ipcheck: z.boolean().nullish(), cortOfcDeptLst: z.array(z.object({ code: UpcomingCell, name: UpcomingCell })) }),
});

/** 담당계 목록 응답 → 조회할 담당계. 형식이 다르거나 차단 응답(ipcheck=false)이면 null. '관리자' 같은 계는 사건이 없어 뺀다. */
export function parseCourtDepts(res: unknown): CourtDept[] | null {
  const parsed = CourtDeptEnvelope.safeParse(res);
  if (!parsed.success || parsed.data.data.ipcheck === false) return null;
  const out: CourtDept[] = [];
  for (const d of parsed.data.data.cortOfcDeptLst) {
    const code = upcomingText(d.code);
    const name = upcomingText(d.name);
    if (code && name && !name.includes('관리자') && !out.some((x) => x.code === code)) out.push({ code, name });
  }
  return out;
}

/** 법원을 연속으로 이만큼 못 훑으면 남은 법원을 포기한다. */
export const UPCOMING_MAX_CONSECUTIVE_COURT_FAILURES = 2;

export interface UpcomingCourt {
  court: string;
  cortOfcCd: string;
  /** 이 법원을 훑는 데 들 요청 수 어림(담당계 목록 1 + 담당계 수). 남은 상한보다 크면 시작하지 않는다. */
  estimatedRequests: number;
}

export interface UpcomingIo {
  depts: (court: UpcomingCourt) => Promise<unknown>;
  cases: (court: UpcomingCourt, deptCode: string) => Promise<unknown>;
  pause: () => Promise<void>;
}

/**
 * 배당요구종기 공고 수집 순회(요청·대기는 io 로 주입). 법원마다 onCourt 또는 onFailure 를 한 번 부르고, 보낸 요청 수를 돌려준다.
 * - 법원은 통째로만 저장한다: 담당계 하나라도 실패하면 그 법원은 실패다(반쯤 훑은 것을 "다 봤다"고 적지 않는다).
 * - 요청 상한: 어림한 요청 수가 남은 상한을 넘으면 그 법원부터 시작하지 않는다. 담당계 목록을 받아 보니 상한을 넘으면
 *   담당계 수만 onFailure 로 알리고 멈춘다(다음 실행의 어림이 맞게). 어림이 상한 전체보다 큰 법원은 요청 없이
 *   onFailure 로만 남기고 다음 법원으로 간다 — 그 법원이 매일 맨 앞에 서서 뒤의 법원을 막지 않게.
 * - IP 차단(ipcheck=false)이면 그 법원을 실패로 알리고 CourtAuctionBlockedError, 연속
 *   UPCOMING_MAX_CONSECUTIVE_COURT_FAILURES 곳 실패면 Error 로 멈춘다.
 */
export async function runUpcomingSweep(
  courts: UpcomingCourt[],
  requestLimit: number,
  io: UpcomingIo,
  onCourt: (court: UpcomingCourt, deptCount: number, cases: UpcomingCase[]) => Promise<void>,
  onFailure: (court: UpcomingCourt, message: string, deptCount: number | null) => Promise<void>,
): Promise<number> {
  let requests = 0;
  let consecutiveFailures = 0;
  for (const court of courts) {
    if (court.estimatedRequests > requestLimit) {
      await onFailure(court, `요청 상한(${requestLimit}건)보다 큰 법원이라 건너뜀(어림 ${court.estimatedRequests}건)`, null);
      continue;
    }
    if (requests + court.estimatedRequests > requestLimit) break;
    let deptCount: number | null = null;
    let failure: string | null = null;
    let blocked = false;
    let overBudget = false;
    const byCase: Record<string, UpcomingCase> = {};
    try {
      requests += 1;
      const deptRes = await io.depts(court);
      await io.pause();
      if (BlockedEnvelope.safeParse(deptRes).success) blocked = true;
      const depts = blocked ? null : parseCourtDepts(deptRes);
      if (!blocked && (!depts || depts.length === 0)) failure = '담당계 목록이 없음';
      if (depts && depts.length > 0) {
        deptCount = depts.length;
        if (requests + depts.length > requestLimit) overBudget = true;
        else {
          for (const dept of depts) {
            requests += 1;
            const res = await io.cases(court, dept.code);
            await io.pause();
            if (BlockedEnvelope.safeParse(res).success) { blocked = true; break; }
            const envelope = UpcomingEnvelope.safeParse(res);
            const cases = envelope.success ? parseUpcomingCases(envelope.data.data) : null;
            if (!cases) { failure = `${dept.name} 응답에 공고 목록이 없음`; break; }
            for (const c of cases) byCase[c.caseNo] = c.dept ? c : { ...c, dept: dept.name };
          }
        }
      }
    } catch (e) {
      if (e instanceof CourtAuctionBlockedError) blocked = true;
      else failure = e instanceof Error ? e.message : String(e);
    }
    if (blocked) {
      await onFailure(court, 'IP 차단(ipcheck=false)', deptCount);
      throw new CourtAuctionBlockedError();
    }
    if (overBudget) {
      await onFailure(court, `요청 상한이 모자라 미룸(담당계 ${deptCount}곳)`, deptCount);
      break;
    }
    if (failure) {
      consecutiveFailures += 1;
      await onFailure(court, failure, deptCount);
      if (consecutiveFailures >= UPCOMING_MAX_CONSECUTIVE_COURT_FAILURES) {
        throw new Error(`배당요구종기 공고 조회가 법원 ${consecutiveFailures}곳 연속 실패해 중단: ${failure}`);
      }
      continue;
    }
    consecutiveFailures = 0;
    await onCourt(court, deptCount ?? 0, Object.values(byCase));
  }
  return requests;
}

/**
 * 여러 법원의 배당요구종기 공고를 세션 1회로 순차 조회한다. 요청 사이에는 전역 간격(rateGate) 위에 1.5~3.5초를 쉰다.
 * 멈춤 조건과 요청 상한은 runUpcomingSweep 참고.
 */
export async function collectUpcomingCases(
  courts: UpcomingCourt[],
  requestLimit: number,
  onCourt: (court: UpcomingCourt, deptCount: number, cases: UpcomingCase[]) => Promise<void>,
  onFailure: (court: UpcomingCourt, message: string, deptCount: number | null) => Promise<void>,
): Promise<number> {
  if (courts.length === 0 || requestLimit <= 0) return 0;
  const cookies = new CookieJar();
  // 세션은 첫 요청 직전에 연다 — 상한 때문에 훑을 법원이 하나도 없는 날에는 법원경매정보에 아무것도 보내지 않는다.
  // 실패한 세션은 기억하지 않는다 — 다음 법원에서 다시 연다(한 번의 실패가 법원 2곳 연속 실패로 번지지 않게).
  let sessionReady = false;
  const referer = `${BASE}/pgj/index.on?w2xPath=/pgj/ui/pgj100/PGJ142M01.xml`;
  return runUpcomingSweep(courts, requestLimit, {
    depts: async (court) => {
      if (!sessionReady) {
        await initSession(cookies);
        sessionReady = true;
      }
      return post('/pgj/pgj002/selectCortOfcDeptLst.on', {
        body: { cortOfcCd: court.cortOfcCd }, cookies, referer, headers: { 'sc-userid': 'SYSTEM' },
      });
    },
    cases: (court, deptCode) => post('/pgj/pgj142/searchDstrtDemnLstprdPbanc.on', {
      body: {
        dma_srchLstprdPbanc: {
          jdbnDeptCortOfcCd: court.cortOfcCd, jdbnCd: deptCode, dvsFlag: 'C', csNo: '', intrpsNm: '',
          rprsAdongSdCd: '', rprsAdongSggCd: '', rprsAdongEmdCd: '',
          dspslObjctRdnmSdCd: '', dspslObjctRdnmSggCd: '', consonant: '', dspslObjctRdnmNo: '',
        },
      },
      cookies, referer,
      headers: { submissionid: 'mf_wfm_mainFrame_sbm_selectLstprdPbancCort', 'sc-userid': 'SYSTEM' },
    }),
    pause: () => wait(rnd(1_500, 3_500)),
  }, onCourt, onFailure);
}

export interface CourtDetailParsed {
  registry: RegistryEntry[];
  tenants: Tenant[];
  notes: string[];
  siteAssumedAmount: number | null;
  statementSeniorDate?: string;
  demandDeadline?: string;
  areaM2?: number;
  isCollective: boolean;
}

/**
 * dma_result(법원 매각물건명세서 구조화본) → 권리 데이터.
 * 주의: 등기부등본 원본이 아니라 **법원 명세서 기반** — 최선순위설정(말소기준)·비고(유치권/토지별도등기 등)·배당종기를 추출.
 * 점유자(임차인) 표는 명세서 e-doc(PDF)에만 있어 baseline은 비고 notes로 처리(추후 PDF 파싱 보강 여지).
 */
// eslint-disable-next-line @typescript-eslint/no-explicit-any
/**
 * 최선순위 설정(말소기준권리) 문구 → 등기 항목. "… : YYYY.MM.DD. 근저당권" 류에서 날짜+종류 추출.
 * 표기가 사건마다 다르다: "2022.7.5." / "2022. 7. 5." / "2016년5월31일".
 */
export function seniorRegistryEntries(senior: string): RegistryEntry[] {
  const registry: RegistryEntry[] = [];
  const dre = /(\d{4})\s*[년.\-]\s*(\d{1,2})\s*[월.\-]\s*(\d{1,2})/g;
  let dm: RegExpExecArray | null;
  while ((dm = dre.exec(senior))) {
    const iso = parseKoreanDate(`${dm[1]}.${dm[2]}.${dm[3]}`);
    if (!iso) continue;
    const win = senior.slice(dm.index, dm.index + 24);
    const kind = mapRightKind(win);
    registry.push({ kind: kind === 'other' ? 'geunjeodang' : kind, receiptDate: iso, section: 'eulgu', raw: win.replace(/\s+/g, ' ').trim() });
  }
  return registry;
}

export function parseCourtDetail(dma: any): CourtDetailParsed {
  const info = dma?.dspslGdsDxdyInfo ?? {};
  const notes: string[] = [];
  for (const ln of String(info.gdsSpcfcRmk ?? '').split(/\n+/)) { const s = ln.trim(); if (s) notes.push(s); }
  const addNote = (label: string, v: unknown) => { const s = String(v ?? '').trim(); if (s) notes.push(`${label}: ${s}`); };
  addNote('인수권리', info.ndstrcRghCtt);
  addNote('법정지상권', info.sprfcExstcDts);

  const senior = String(info.tprtyRnkHypthcStngDts ?? '');
  const registry = seniorRegistryEntries(senior);
  if (senior.trim()) notes.push(`최선순위설정: ${senior.replace(/\s+/g, ' ').trim()}`);
  const statementSeniorDate = registry.length ? [...registry].map((r) => r.receiptDate).sort()[0] : undefined;

  const demandDeadline = parseCourtDate(String(dma?.dstrtDemnInfo?.[0]?.dstrtDemnLstprdYmd ?? '') || undefined);

  const objct = dma?.gdsDspslObjctLst?.[0] ?? {};
  let areaM2: number | undefined;
  const listed = parseExclusiveArea(objct.pjbBuldList);
  const aM = listed == null ? String(objct.objctArDts ?? '').match(/(\d+\.\d+)/) : null;
  if (listed != null) areaM2 = listed;
  else if (aM) { const n = parseFloat(aM[1]!); if (n > 0) areaM2 = n; }
  const isCollective = /집합|전유/.test(`${objct.rletDvsDts ?? ''} ${objct.pjbBuldList ?? ''}`);

  return { registry, tenants: [], notes, siteAssumedAmount: null, statementSeniorDate, demandDeadline, areaM2, isCollective };
}

/** 상세(dma_result)로 listing 보강 + 권리 docs(registry_summary·sale_statement) emit → 권리엔진이 자동 소비. */
// eslint-disable-next-line @typescript-eslint/no-explicit-any
function applyDetail(scraped: ScrapedListing, detail: any): void {
  if (!detail) return;
  const d = parseCourtDetail(detail);
  if (d.areaM2 && !scraped.listing.areaM2) scraped.listing.areaM2 = d.areaM2;
  if (d.isCollective) scraped.listing.isCollectiveBuilding = true;
  if (d.demandDeadline) scraped.listing.demandDeadline = d.demandDeadline;
  const docs: ListingDoc[] = scraped.docs ?? [];
  docs.push({
    caseNo: scraped.listing.caseNo, itemNo: scraped.listing.itemNo, docType: 'registry_summary',
    parsedJson: { registry: d.registry, siteAssumedAmount: d.siteAssumedAmount, statementSeniorDate: d.statementSeniorDate },
  });
  docs.push({
    caseNo: scraped.listing.caseNo, itemNo: scraped.listing.itemNo, docType: 'sale_statement',
    parsedJson: { tenants: d.tenants, notes: d.notes },
  });
  const photos = extractCourtPhotoUrls(detail);
  if (photos.length) {
    docs.push({
      caseNo: scraped.listing.caseNo, itemNo: scraped.listing.itemNo, docType: 'site_metrics',
      parsedJson: { source: 'courtauction', photos },
    });
  }
  scraped.docs = docs;
}

// ── 메인 크롤 로직 ────────────────────────────────────────────────────
export class CourtAuctionAdapter implements Adapter {
  name = 'courtauction' as const;

  async crawl(filter: CrawlFilter, sink?: CrawlSink): Promise<ScrapedListing[]> {
    const maxItems = filter.maxItems ?? 200;
    const perCourt = filter.perCourt ?? maxItems; // 법원당 상한 — 미설정 시 전역과 동일(기존 동작). 설정 시 서울·경기 균형 수집(서울중앙이 예산 독식 방지).
    const fetchDetail_ = process.env.COURT_FETCH_DETAIL !== 'false'; // 권리분석 위해 기본 ON(상세=명세서 권리데이터). 끄려면 false.
    const courts = filterCourts(filter.regions);

    if (!courts.length) {
      console.warn('[courtauction] 해당 지역 법원이 없음 — 수도권 전체로 확대');
      courts.push(...allCourts());
    }

    const cookies = new CookieJar();
    await initSession(cookies);

    const results: ScrapedListing[] = [];
    let nResults = 0;
    const seen = new Set<string>();
    let blocked = false;
    let nKnownSkip = 0;    // 증분: 기존 물건 상세 건너뛰고 메타만
    let nNewDetail = 0;    // 증분: 신규라 상세까지 받은 건수
    let nRefreshDetail = 0; // 증분: 임박 기존 물건 상세 재수집(명세서 변경감지용)
    let nPriorityRefresh = 0; // 증분: 공개 전에 받아 명세서가 빈 물건 재수집(refreshKeys)
    let nPhotoDetail = 0; // 사진 보강: 활성 사진이 없는 물건 상세 재수집
    let nDeferred = 0;     // 신규지만 상세 예산(maxNewDetails) 소진 — 메타만 저장, 다음 실행에서 이어감

    // 임박 기존 물건 상세 재수집 창(명세서 변경감지). KST 기준 오늘 ~ 오늘+refreshDays.
    const refreshDays = filter.refreshImminentDays ?? 14;
    const maxRefresh = filter.maxRefreshDetails ?? 250;
    const nowKst = new Date(Date.now() + 9 * 3_600_000);
    const todayStr = nowKst.toISOString().slice(0, 10);
    const thresholdStr = new Date(nowKst.getTime() + refreshDays * 86_400_000).toISOString().slice(0, 10);

    let nextBreakAt = Math.round(rnd(BREAK_EVERY_MIN, BREAK_EVERY_MAX));

    let photoDone = false;
    for (const court of courts) {
      if (blocked || photoDone || nResults >= maxItems) break;
      const courtStart = nResults; // 이 법원 수집량 = nResults - courtStart (perCourt 상한 판정용)
      console.log(`[courtauction] 검색: ${court.name} (${court.code})`);
      const srchInfo = buildSrchInfo(court.code); // 검색·상세 공용

      for (let page = 1; ; page++) {
        if (blocked || photoDone || nResults >= maxItems || nResults - courtStart >= perCourt) break;

        // 실제 사이트(WebSquare) 검색 포맷 — dma_ 맵 본문 + submissionid 헤더. srchInfo는 상세 조회와 공용.
        const body = {
          dma_pageInfo: { pageNo: page, pageSize: COURT_PAGE_SIZE, bfPageNo: '', startRowNo: '', totalCnt: '', totalYn: page === 1 ? 'Y' : 'N', groupTotalCount: '' },
          dma_srchGdsDtlSrchInfo: srchInfo,
        };

        let resp: unknown;
        try {
          resp = await post('/pgj/pgjsearch/searchControllerMain.on', {
            body,
            cookies,
            referer: `${BASE}/pgj/index.on?w2xPath=/pgj/ui/pgj100/PGJ151F00.xml`,
            headers: { submissionid: 'mf_wfm_mainFrame_sbm_selectGdsDtlSrch', 'sc-userid': 'SYSTEM' },
          });
        } catch (e) {
          console.error(`[courtauction] 검색 실패 ${court.name} p${page}:`, e);
          break;
        }

        // eslint-disable-next-line @typescript-eslint/no-explicit-any
        const data = (resp as any)?.data;
        if (data?.ipcheck === false) {
          blocked = true;
          console.error('[courtauction] ⛔ IP 차단 — 로컬 PC/RPi에서 재시도 필요');
          break;
        }
        if (!data || !Array.isArray(data.dlt_srchResult)) {
          console.warn(`[courtauction] ${court.name} p${page} 응답 구조 이상 — 다음 법원`);
          break;
        }

        // eslint-disable-next-line @typescript-eslint/no-explicit-any
        const rows: any[] = data.dlt_srchResult;
        if (!rows.length) {
          console.log(`[courtauction] ${court.name} p${page} 결과 없음 — 다음 법원`);
          break;
        }

        let newOnPage = 0;
        for (const row of rows) {
          const scraped = rowToScraped(row, court.code);
          if (!scraped) continue;
          const key = `${scraped.listing.court}|${scraped.listing.caseNo}|${scraped.listing.itemNo}`;
          if (seen.has(key)) continue;
          seen.add(key);
          newOnPage++;
          if (filter.photosOnly) {
            const action = photoScanAction(filter, key, nPhotoDetail);
            if (action === 'stop') { photoDone = true; break; }
            if (action === 'skip') { nKnownSkip++; continue; }
          }

          // 물건 종류 필터 (클라이언트 사이드). allTypesCourts에 속한 법원은 전종류 수집(집 근처 완전 수집용).
          const typeExempt = filter.allTypesCourts?.includes(court.code) ?? false;
          if (!typeExempt && filter.propertyTypes.length && !filter.propertyTypes.includes(scraped.listing.propertyType)) continue;
          // 지역 키워드 필터
          if (filter.regions.length && !filter.regions.some((rg) => scraped.listing.address.includes(rg) || court.name.includes(rg) || court.code === rg)) continue;

          // 상세 보강 판정. 증분: 신규=풀파싱(예산 내), 임박 기존=명세서 변경감지 위해 재수집(예산 내), 그 외=메타만.
          // 비증분: 전량 상세(기존 동작).
          const known = isKnownForIncremental(filter, key);
          const priority = known && filter.refreshKeys?.has(key) === true;
          const decision: 'new' | 'refresh' | 'skip' = !fetchDetail_
            ? 'skip'
            : filter.photosOnly
              ? (shouldFetchPhotoDetail(filter, key, nPhotoDetail) ? 'refresh' : 'skip')
              : !filter.incremental
                ? 'new'
                : detailDecision(known, scraped.listing.saleDate ?? null, todayStr, thresholdStr,
                    { nNew: nNewDetail, nRefresh: nRefreshDetail },
                    { maxNew: filter.maxNewDetails, maxRefresh, refreshDays, reservedRefresh: filter.refreshKeys?.size },
                    priority);
          if (decision !== 'skip') {
            try {
              const detail = await fetchDetail(scraped.listing.caseNo, court.code, scraped.listing.itemNo ?? '1', srchInfo, cookies);
              applyDetail(scraped, detail); // scraped.docs 채움 → runAdapter가 이전 문서와 비교해 명세서 변경 감지
              if (filter.photosOnly) {
                nPhotoDetail++;
              } else if (decision === 'new') {
                nNewDetail++;
                if (filter.maxNewDetails != null && nNewDetail === filter.maxNewDetails) {
                  console.log(`[courtauction] 신규 상세 예산 ${filter.maxNewDetails}건 소진 — 이후 신규는 메타만(다음 실행에서 이어감)`);
                }
              } else if (priority) {
                nPriorityRefresh++;
              } else {
                nRefreshDetail++;
              }
            } catch (e) {
              if (e instanceof CourtAuctionBlockedError) { blocked = true; break; }
            }
            await wait(humanDwellMs());
          } else if (known) {
            nKnownSkip++;
          } else if (fetchDetail_) {
            nDeferred++; // 신규인데 예산 소진 — 메타만
          }

          if (sink) await sink.onListing(scraped);
          else results.push(scraped);
          nResults++;
          if (nResults >= maxItems || nResults - courtStart >= perCourt) break;
        }

        if (newOnPage === 0) break; // 중복만 있으면 종료

        // 중간 휴식 (사람처럼) — 부하가 큰 상세(fetchDetail) 총 수집량(신규+임박재수집) 기준. 증분 스윕에서 대부분 메타만
        // 갱신(상세 skip)이면 잘 안 늘어 큰 휴식이 거의 안 뜸(불필요한 대기 방지). 비증분(전량 상세)에선 사실상 종전과 동일.
        const nDetail = nNewDetail + nRefreshDetail + nPriorityRefresh;
        if (nDetail >= nextBreakAt && nResults < maxItems) {
          const br = rnd(BREAK_DWELL_MIN_MS, BREAK_DWELL_MAX_MS);
          console.log(`[courtauction] ☕ 휴식 ${Math.round(br / 1000)}s...`);
          await wait(br);
          nextBreakAt = nDetail + Math.round(rnd(BREAK_EVERY_MIN, BREAK_EVERY_MAX));
        } else {
          await wait(rnd(PAGE_DWELL_MIN_MS, PAGE_DWELL_MAX_MS)); // 다음 페이지 전 텀
        }
      }
    }

    if (blocked) {
      console.error('[courtauction] IP 차단 — 수집 중단. 로컬 PC/RPi에서 재시도 필요.');
      sink?.onBlocked?.();
    }
    console.log(`[courtauction] 완료: ${nResults}건${filter.photosOnly ? ` (사진 상세 ${nPhotoDetail}/${filter.maxPhotoDetails ?? '∞'} · 사진 보유 스킵 ${nKnownSkip})` : filter.incremental ? ` (증분: 신규 상세 ${nNewDetail} · 명세서 공개 후 재수집 ${nPriorityRefresh}/${filter.refreshKeys?.size ?? 0} · 임박 재수집 ${nRefreshDetail} · 기존 메타갱신 ${nKnownSkip}${nDeferred ? ` · 상세 이월 ${nDeferred}` : ''})` : ''}`);
    return results;
  }
}
