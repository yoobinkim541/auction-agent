/**
 * 법률 RAG 검색: 질의 임베딩 → match_legal_chunks(의미+키워드 하이브리드).
 */
import { matchLegalChunks, matchLegalChunksKeyword } from '../../shared/db.ts';
import type { LegalChunk } from '../rights/claude-verify.ts';
import type { PreBidItem, RightsAnalysisResult } from '../../shared/types.ts';
import { lookup } from './risk.ts';

const EMBED_MODEL = 'text-embedding-3-large';
const EMBED_DIM = 1536;

async function embed(text: string): Promise<number[] | null> {
  const key = process.env.OPENAI_API_KEY;
  if (!key) return null;
  const res = await fetch('https://api.openai.com/v1/embeddings', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${key}` },
    body: JSON.stringify({ model: EMBED_MODEL, input: text, dimensions: EMBED_DIM }),
  });
  if (!res.ok) return null;
  const json = (await res.json()) as { data: { embedding: number[] }[] };
  return json.data[0]?.embedding ?? null;
}

export async function searchLegal(query: string, matchCount = 6): Promise<LegalChunk[]> {
  const emb = await embed(query);
  // 임베딩 가능하면 의미검색, 아니면 키워드(full-text) 검색
  const rows = emb
    ? await matchLegalChunks(emb, query, matchCount)
    : await matchLegalChunksKeyword(query, matchCount);
  return rows.map((r) => ({ lawName: r.law_name, article: r.article, content: r.content }));
}

/**
 * 물건별 동적 법령·판례 검색 질의 생성(순수).
 * 이전의 전 물건 단일 고정 질의 대신 탐지된 레드플래그·인수권리·체크리스트 쟁점별 멀티-쿼리를 구성한다.
 */
export function buildDynamicLegalQueries(
  rights: Pick<RightsAnalysisResult, 'redFlags' | 'classified' | 'tenants' | 'assumedAmount' | 'subrogationRisk'>,
  checklist: readonly PreBidItem[] = [],
  notes: readonly string[] = [],
): string[] {
  const queries: string[] = [];
  const push = (q: string) => {
    const trimmed = q.trim();
    if (trimmed && !queries.includes(trimmed)) queries.push(trimmed);
  };

  // 1) 체크리스트 danger/warn 항목별 LEGAL_MAP 키워드 우선
  for (const item of checklist) {
    if (item.severity === 'info') continue;
    const entry = lookup(item);
    if (entry?.searchKeywords?.length) {
      push(entry.searchKeywords.slice(0, 3).join(' '));
    } else {
      push(item.label);
    }
  }

  // 2) 권리분석 특이 쟁점별 보강 질의
  for (const f of rights.redFlags) {
    if (f.kind === 'yuchigwon') push('유치권 점유 견련성 민사집행법 제91조 2005다22688');
    else if (f.kind === 'beopjeong_jisangwon') push('민법 제366조 법정지상권 관습법상 법정지상권 2008다41475');
    else if (f.kind === 'daejigwon_mideungi') push('집합건물법 제20조 대지권 미등기 2009다40790');
    else if (f.kind === 'toji_byeoldo_deungi') push('토지별도등기 집합건물법 제20조 매각물건명세서 인수');
    else if (f.kind === 'senior_gadeungi') push('선순위 보전가등기 담보가등기 가등기담보법 제12조');
    else if (f.kind === 'cheolgeo_gacheobun') push('건물철거 처분금지가처분 민사집행법 제300조');
    else if (f.kind === 'subrogation_trap') push('대위변제 선순위 근저당 말소 후순위 임차인 대항력 승격 2003다23885');
    else if (f.kind === 'prev_owner_gaapryu') push('전소유자 가압류 인수 소멸 2005다8682');
  }
  if (rights.subrogationRisk) {
    push('대위변제 말소기준권리 변경 후순위 임차인 대항력 2003다23885');
  }
  if (rights.tenants.some((t) => t.tenant.hasLeaseRegistration)) {
    push('주택임대차보호법 제3조의3 임차권등기명령 퇴거 대항력 유지');
  }
  if (rights.tenants.some((t) => t.tenant.isCommercial)) {
    push('상가건물 임대차보호법 환산보증금 대항력 우선변제권 최우선변제');
  }

  const noteText = notes.join(' ');
  if (/관리비\s*(체납|미납|연체)/.test(noteText)) push('집합건물법 제18조 공용부분 관리비 승계 2001다8677');
  if (/현금청산|권리산정기준일|조합원/.test(noteText)) push('도시 및 주거환경정비법 제39조 제77조 조합원 지위 현금청산');
  if (/위반건축물|이행강제금|무단증축/.test(noteText)) push('건축법 제79조 제80조 위반건축물 이행강제금');

  // 3) 기본 권리분석 기준 질의는 항상 1건 유지
  if (queries.length === 0 || rights.tenants.length > 0 || rights.assumedAmount > 0) {
    push('말소기준권리 민사집행법 제91조 주택임대차보호법 제3조 대항력 우선변제 배당');
  }
  return queries.slice(0, 5);
}

/** 물건별 동적 멀티-쿼리 RAG 검색 + 중복 제거 */
export async function searchLegalForListing(
  rights: Pick<RightsAnalysisResult, 'redFlags' | 'classified' | 'tenants' | 'assumedAmount' | 'subrogationRisk'>,
  checklist: readonly PreBidItem[] = [],
  notes: readonly string[] = [],
  maxChunks = 10,
): Promise<LegalChunk[]> {
  const queries = buildDynamicLegalQueries(rights, checklist, notes);
  const perQuery = Math.max(2, Math.ceil(maxChunks / Math.max(1, queries.length)));
  const seen = new Set<string>();
  const out: LegalChunk[] = [];
  for (const q of queries) {
    const hits = await searchLegal(q, perQuery);
    for (const h of hits) {
      const key = `${h.lawName}|${h.article}`;
      if (seen.has(key)) continue;
      seen.add(key);
      out.push(h);
      if (out.length >= maxChunks) return out;
    }
  }
  return out;
}
