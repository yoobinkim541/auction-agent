/**
 * 신탁사 누리집 공매 게시판 첫 쪽의 공고 — 제목·상태·게시일·원문 주소(온비드 목록과 겹치는지는 가리지 않는다).
 * 서버가 목록을 그대로 내려 주고 robots.txt 가 막지 않는 4곳의 첫 쪽만 읽는다(2026-12-04 확인).
 * 가격·입찰일은 공고문(PDF)에만 있어 읽지 않는다. 적재는 scripts/collect-trust-notices.ts.
 */
import { TRUST_SOURCE_META, type TrustSource } from '../../shared/trust-sources.ts';

export type { TrustSource };
export type TrustRegion = '서울' | '경기' | '인천' | 'other';

export interface TrustNotice {
  source: TrustSource;
  /** 게시글 고유번호(상세 주소의 글 번호). */
  key: string;
  title: string;
  status: string;
  /** 게시일 YYYY-MM-DD. 읽지 못하면 null. */
  postedOn: string | null;
  url: string;
  region: TrustRegion;
}

interface SourceDef {
  name: string;
  listUrl: string;
  /** 목록 HTML → 공고. 목록 틀을 찾지 못하면 null(화면이 바뀜). */
  parse: (html: string) => TrustNotice[] | null;
}

const ENTITIES: Record<string, string> = { amp: '&', lt: '<', gt: '>', quot: '"', apos: "'", nbsp: ' ' };

function text(html: string | undefined): string {
  return (html ?? '')
    .replace(/<[^>]*>/g, ' ')
    .replace(/&#(\d+);/g, (whole, n: string) => (Number(n) <= 0x10ffff ? String.fromCodePoint(Number(n)) : whole))
    .replace(/&([a-z]+);/g, (whole, name: string) => ENTITIES[name] ?? whole)
    .replace(/\s+/g, ' ')
    .trim();
}

/** '2026. 12. 03'·'2026.10.16'·'2026-11-27' → 'YYYY-MM-DD'. 달력에 없는 날이면 null. */
export function parseNoticeDate(raw: string): string | null {
  const m = raw.match(/(\d{4})\D{1,3}(\d{1,2})\D{1,3}(\d{1,2})/);
  if (!m) return null;
  const iso = `${m[1]}-${m[2]!.padStart(2, '0')}-${m[3]!.padStart(2, '0')}`;
  const d = new Date(`${iso}T00:00:00Z`);
  return Number.isNaN(d.getTime()) || d.toISOString().slice(0, 10) !== iso ? null : iso;
}

const SIDO = /서울|경기|인천|부산|대구|광주|대전|울산|세종|강원|충청?[남북]|전라?[남북]|전북|경상?[남북]|제주/;
const CAPITAL: Record<string, TrustRegion> = { 서울: '서울', 경기: '경기', 인천: '인천' };

/** 제목에 처음 나오는 시도. 수도권이 아니거나 시도가 없으면 other("경기도 광주시"는 경기가 먼저 나온다). */
export function noticeRegion(title: string): TrustRegion {
  return CAPITAL[title.match(SIDO)?.[0] ?? ''] ?? 'other';
}

function notice(source: TrustSource, base: string, href: string | undefined, key: string | undefined, title: string, status: string, date: string): TrustNotice | null {
  if (!href || !key || !title) return null;
  return {
    source, key, title, status, postedOn: parseNoticeDate(date),
    url: new URL(href.replace(/&amp;/g, '&'), base).toString(), region: noticeRegion(title),
  };
}

/** 읽지 못한 줄을 빼고, 같은 글(상단 고정 + 일반 목록)이 두 번 나오면 처음 것만 남긴다 — 한 번의 upsert 에 같은 키가 둘이면 실패한다. */
function kept(rows: (TrustNotice | null)[]): TrustNotice[] {
  const seen = new Set<string>();
  return rows.filter((r): r is TrustNotice => {
    if (r === null || seen.has(r.key)) return false;
    seen.add(r.key);
    return true;
  });
}
const cells = (row: string): string[] => [...row.matchAll(/<td[^>]*>([\s\S]*?)<\/td>/g)].map((m) => m[1] ?? '');

export const TRUST_SOURCES: Record<TrustSource, SourceDef> = {
  woori: {
    ...TRUST_SOURCE_META.woori,
    // 표: 번호 · 진행상황 · 제목(상세 링크) · 파일 · 등록일
    parse(html) {
      const body = html.match(/<caption>공매물건정보 목록<\/caption>[\s\S]*?<tbody[^>]*>([\s\S]*?)<\/tbody>/)?.[1];
      if (body == null) return null;
      return kept(body.split(/<tr[^>]*>/).slice(1).map((row) => {
        const td = cells(row);
        const href = row.match(/href="(\/item\/vendue\/detail\/(\d+))"/);
        return td.length < 5 ? null : notice('woori', this.listUrl, href?.[1], href?.[2], text(td[2]), text(td[1]), text(td[4]));
      }));
    },
  },
  ktrust: {
    ...TRUST_SOURCE_META.ktrust,
    // 표: 번호 · 글제목(상세 링크) · 진행상황 · 등록일
    parse(html) {
      const body = html.match(/class="thing02_list_wrap"[\s\S]*?<tbody[^>]*>([\s\S]*?)<\/tbody>/)?.[1];
      if (body == null) return null;
      return kept(body.split(/<tr[^>]*>/).slice(1).map((row) => {
        const td = cells(row);
        const href = row.match(/href="(\?pages=thing&(?:amp;)?subs=thing02&(?:amp;)?m=view&(?:amp;)?idx=(\d+))[^"]*"/);
        return td.length < 4 ? null : notice('ktrust', this.listUrl, href?.[1], href?.[2], text(td[1]), text(td[2]), text(td[3]));
      }));
    },
  },
  koramco: {
    ...TRUST_SOURCE_META.koramco,
    // 목록: <li><a href="pubsaleView?post_id=N"><p class="num"> <p class="category"> <div class="subject"> <p class="date">
    parse(html) {
      const list = html.match(/<ul class="list">([\s\S]*?)<\/ul>/)?.[1];
      if (list == null) return null;
      return kept(list.split(/<li[^>]*>/).slice(1).map((row) => {
        const href = row.match(/href="(pubsaleView\?post_id=(\d+))"/);
        return notice('koramco', this.listUrl, href?.[1], href?.[2],
          text(row.match(/class="subject">([\s\S]*?)<\/div>/)?.[1]),
          text(row.match(/class="category">([\s\S]*?)<\/p>/)?.[1]),
          text(row.match(/class="date">([\s\S]*?)<\/p>/)?.[1]));
      }));
    },
  },
  hana: {
    ...TRUST_SOURCE_META.hana,
    // 카드: <li class="auction-sale__item"><a href="…/view?seq=N…"> … __position(소재지) · __date · __status
    parse(html) {
      const list = html.match(/<ul class="auction-sale__list[^"]*">([\s\S]*?)<\/ul>/)?.[1];
      if (list == null) return null;
      return kept(list.split(/<li class="auction-sale__item[^"]*">/).slice(1).map((row) => {
        const href = row.match(/href="(\/ko\/publicSale\/goodsForPublicSale\/view\?seq=(\d+))[^"]*"/);
        return notice('hana', this.listUrl, href?.[1], href?.[2],
          text(row.match(/class="auction-sale__position">([\s\S]*?)<\/p>/)?.[1]),
          text(row.match(/class="auction-sale__status[^"]*">([\s\S]*?)<\/span>/)?.[1]),
          text(row.match(/class="auction-sale__date">([\s\S]*?)<\/span>/)?.[1]));
      }));
    },
  },
};

export const TRUST_SOURCE_KEYS = Object.keys(TRUST_SOURCES) as TrustSource[];

const TIMEOUT_MS = 20_000;

/**
 * 한 신탁사의 공매 목록 첫 쪽. 응답이 정상이 아니거나, 목록 틀을 찾지 못했거나, 공고가 한 건도 읽히지 않으면 던진다
 * (게시판에 글이 0건인 신탁사는 없으므로 0건은 화면이 바뀐 것으로 본다).
 */
export async function fetchTrustNotices(source: TrustSource, fetchImpl: typeof fetch = fetch): Promise<TrustNotice[]> {
  const def = TRUST_SOURCES[source];
  const res = await fetchImpl(def.listUrl, {
    headers: { 'User-Agent': 'Mozilla/5.0 (compatible; gyeongmae-agent; personal use)' },
    signal: AbortSignal.timeout(TIMEOUT_MS),
  });
  if (!res.ok) throw new Error(`${def.name} HTTP ${res.status}`);
  const rows = def.parse(await res.text());
  if (rows == null) throw new Error(`${def.name} 목록 틀을 찾지 못함(화면이 바뀜)`);
  if (rows.length === 0) throw new Error(`${def.name} 공고를 한 건도 읽지 못함(화면이 바뀜)`);
  return rows;
}
