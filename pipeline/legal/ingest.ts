/**
 * 법률 RAG 인제스트: 법제처 국가법령정보 OpenAPI → 조문 청킹 → 임베딩 → gm_legal_chunks.
 *   npm run ingest:legal
 *
 * 인용 grounding 전용 코퍼스(법령/판례, PII 없음). 임베딩은 OpenAI text-embedding-3-large(1536차원).
 * 법제처 OC 키가 없으면 SEED_CHUNKS(핵심 조문)만 임베딩하여 최소 동작을 보장한다.
 */
import 'dotenv/config';
import { insertLegalChunks, pool } from '../../shared/db.ts';

const EMBED_MODEL = 'text-embedding-3-large';
const EMBED_DIM = 1536;
const LAW_API = 'https://www.law.go.kr/DRF/lawService.do';

/** 우선 수집 법령 — 주거·상가·집합건물·정비사업·공법·세법 핵심 법령 */
export const TARGET_LAWS = [
  '주택임대차보호법',
  '주택임대차보호법 시행령',
  '민사집행법',
  '상가건물 임대차보호법',
  '집합건물의 소유 및 관리에 관한 법률',
  '도시 및 주거환경정비법',
  '가등기담보 등에 관한 법률',
  '농지법',
  '건축법',
  '국세기본법',
];

/** 경매 핵심 대법원 판례 사건번호 (법제처 판례 OpenAPI 수집 대상) */
export const TARGET_PRECEDENTS = [
  '2001다8677',   // 집합건물 공용부분 관리비 특별승계(전용부분·연체료 제외)
  '2005다8682',   // 전소유자 가압류의 소멸/인수
  '2001다84824',  // 소액임차인 기준시점 = 최초 담보물권 설정일
  '2005다22688',  // 경매개시결정 기입등기 후 점유 취득 유치권의 대항 불가
  '2008다41475',  // 관습법상 법정지상권 성립요건
  '2003다23885',  // 대위변제로 선순위 근저당 말소 시 후순위 임차인 대항력 승격
  '2009다40790',  // 대지권 미등기 전유부분 매각 시 대지사용권 일체 취득
];

interface Chunk { source: 'law' | 'precedent'; lawName: string; article: string; content: string }

/** 법제처 접근 불가 시 최소 보장용 핵심 조문·판례 시드. */
export const SEED_CHUNKS: Chunk[] = [
  {
    source: 'law', lawName: '주택임대차보호법', article: '제3조(대항력 등)',
    content: '임대차는 그 등기가 없는 경우에도 임차인이 주택의 인도와 주민등록(전입신고)을 마친 때에는 그 다음 날부터 제3자에 대하여 효력이 생긴다.',
  },
  {
    source: 'law', lawName: '주택임대차보호법', article: '제3조의2(보증금의 우선변제권)',
    content: '대항요건과 임대차계약증서상의 확정일자를 갖춘 임차인은 민사집행법에 따른 경매 또는 공매 시 후순위권리자나 그 밖의 채권자보다 우선하여 보증금을 변제받을 권리가 있다.',
  },
  {
    source: 'law', lawName: '주택임대차보호법', article: '제3조의3(임차권등기명령)',
    content: '임차권등기명령의 집행에 따른 임차권등기가 끝나면 임차인은 대항력과 우선변제권을 취득하며, 이미 취득한 경우에는 등기 이후 점유·주민등록을 상실하더라도 대항력·우선변제권을 유지한다.',
  },
  {
    source: 'law', lawName: '주택임대차보호법', article: '제8조(보증금 중 일정액의 최우선변제)',
    content: '소액임차인은 보증금 중 일정액을 다른 담보물권자보다 우선하여 변제받을 권리가 있다. 보증금 범위와 최우선변제액은 시행령으로 정하며, 그 기준은 담보물권 설정일에 따른다. 다만 최우선변제액의 총액은 주택가액(대지 포함)의 2분의 1을 넘지 못한다.',
  },
  {
    source: 'law', lawName: '민사집행법', article: '제91조(인수주의와 잉여주의)',
    content: '매각부동산 위의 모든 저당권은 매각으로 소멸된다. 지상권·지역권·전세권 및 등기된 임차권은 저당권·압류채권·가압류채권에 대항할 수 없는 경우 매각으로 소멸된다(대항할 수 있는 경우 매수인이 인수). 다만 최선순위 전세권자가 배당요구하면 소멸한다. 유치권자는 매수인에게 그 유치권으로 담보하는 채권의 변제를 청구할 수 있다.',
  },
  {
    source: 'law', lawName: '말소기준권리 정리', article: '소멸기준 권리와 근거 법조문',
    content: '말소(소멸)기준권리: ①최선순위 저당권·근저당권 등기(민사집행법 제91조 제2항, 대원칙), ②최선순위 (가)압류등기(제91조 제3항), ③최선순위 담보가등기(가등기담보 등에 관한 법률 제12조 제1항), ④최선순위 전세권 중 담보물권성을 가지고 배당요구한 경우(제91조 제4항 후단). 경매개시결정 기입등기는 압류등기이므로 ②와 같이 소멸기준이 될 수 있다. 이 중 등기부상 가장 앞선 것이 말소기준권리가 되며, 그보다 후순위 권리는 매각으로 소멸, 선순위 비담보권리(지상권·지역권·전세권·임차권·가등기 등)는 매수인이 인수한다.',
  },
  {
    source: 'law', lawName: '가등기담보 등에 관한 법률', article: '제12조(경매의 청구)',
    content: '담보가등기권리자는 그 선택에 따라 담보권 실행을 위한 경매를 청구할 수 있으며, 담보가등기는 저당권으로 본다(경매절차에서 담보물권으로 취급). 따라서 최선순위 담보가등기는 말소기준권리가 될 수 있다.',
  },
  {
    source: 'law', lawName: '집합건물의 소유 및 관리에 관한 법률', article: '제18조(공용부분 관리비 승계)·제20조(대지사용권 일체성)',
    content: '공유자가 공용부분에 관하여 다른 공유자에 대하여 가지는 채권은 그 특별승계인(경매 매수인)에 대하여도 행사할 수 있다. 구분소유자의 대지사용권은 전유부분의 처분에 따른다.',
  },
  {
    source: 'law', lawName: '도시 및 주거환경정비법', article: '제39조(조합원 자격)·제77조(권리산정기준일)',
    content: '투기과열지구 내 정비사업은 조합설립인가·관리처분계획인가 후 양수 시 조합원 지위 승계가 제한되어 현금청산 대상이 될 수 있으며, 권리산정기준일 이후 분할·전환 물건은 입주권이 부여되지 않을 수 있다.',
  },
  {
    source: 'precedent', lawName: '대법원 판례', article: '2001다8677 전원합의체(미납관리비 공용부분)',
    content: '집합건물의 전 구분소유자의 특정승계인(경매 매수인)에게 승계되는 체납관리비는 공용부분 관리비에 한하고, 전용부분 관리비와 공용부분 관리비에 대한 연체료는 승계되지 않는다.',
  },
  {
    source: 'precedent', lawName: '대법원 판례', article: '2005다8682(전소유자 가압류)',
    content: '종전 소유자를 채무자로 하는 가압류등기가 경료된 부동산이 제3자에게 양도된 후 신소유자의 채권자가 신청한 경매에서 종전 가압류가 소멸하지 않고 매수인에게 인수될 수 있으므로 매각조건과 배당 여부를 확인해야 한다.',
  },
  {
    source: 'precedent', lawName: '대법원 판례', article: '2005다22688(유치권과 압류효력)',
    content: '부동산에 관하여 경매개시결정 기입등기가 경료되어 압류의 효력이 발생한 후에 채무자가 점유를 이전받아 유치권을 취득한 경우에는 그 유치권으로 경매절차의 매수인에게 대항할 수 없다.',
  },
  {
    source: 'precedent', lawName: '대법원 판례', article: '2003다23885(선순위 근저당 말소와 임차인 대항력)',
    content: '선순위 근저당권이 경매절차 진행 중 대위변제 등으로 소멸한 경우 후순위 임차인은 대항력을 취득하여 매수인에게 대항할 수 있으며, 매수인은 중대한 권리변동을 이유로 매각불허가 또는 매각허가결정 취소를 구할 수 있다.',
  },
  {
    source: 'precedent', lawName: '대법원 판례', article: '2009다40790(대지권 미등기 일체 취득)',
    content: '집합건물의 전유부분에 대한 경매절차에서 대지권 등기가 미료된 경우라도 구분소유자가 대지사용권을 보유하고 있고 감정평가에 반영된 경우 전유부분과 함께 대지사용권도 매수인에게 이전된다.',
  },
];

async function embedBatch(texts: string[]): Promise<number[][]> {
  const key = process.env.OPENAI_API_KEY;
  if (!key) throw new Error('OPENAI_API_KEY가 필요합니다(임베딩)');
  const res = await fetch('https://api.openai.com/v1/embeddings', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${key}` },
    body: JSON.stringify({ model: EMBED_MODEL, input: texts, dimensions: EMBED_DIM }),
  });
  if (!res.ok) throw new Error(`임베딩 실패: ${res.status} ${await res.text()}`);
  const j = (await res.json()) as { data: { embedding: number[] }[] };
  return j.data.map((d) => d.embedding);
}

/** 법제처 법령 본문 XML → 조문 청크. OC 없으면 빈 배열. */
async function fetchLawChunks(lawName: string): Promise<Chunk[]> {
  const oc = process.env.LAW_GO_KR_OC;
  if (!oc) return [];
  const url = `${LAW_API}?OC=${encodeURIComponent(oc)}&target=law&type=XML&LM=${encodeURIComponent(lawName)}`;
  try {
    const res = await fetch(url, { headers: { 'User-Agent': 'Mozilla/5.0 (compatible; gyeongmae-agent)' } });
    if (!res.ok) return [];
    const xml = await res.text();
    const stripCdata = (s: string) => s.replace(/<!\[CDATA\[/g, '').replace(/\]\]>/g, '').replace(/\s+/g, ' ').trim();
    // 컨테이너 <조문단위 조문키="..."> (속성 포함)
    const arts = xml.match(/<조문단위[\s>][\s\S]*?<\/조문단위>/g) ?? [];
    const out: Chunk[] = [];
    for (const a of arts) {
      const num = stripCdata(a.match(/<조문번호>([\s\S]*?)<\/조문번호>/)?.[1] ?? '');
      const title = stripCdata(a.match(/<조문제목>([\s\S]*?)<\/조문제목>/)?.[1] ?? '');
      // 법령 본문 태그만 추출(메타데이터 제외): 조문내용/항내용/호내용/목내용
      const content = [...a.matchAll(/<(조문내용|항내용|호내용|목내용)>([\s\S]*?)<\/\1>/g)]
        .map((m) => stripCdata(m[2]!))
        .join(' ')
        .replace(/\s+/g, ' ')
        .trim();
      if (content.length > 15) {
        out.push({ source: 'law', lawName, article: `제${num}조${title ? `(${title})` : ''}`, content: content.slice(0, 4000) });
      }
    }
    return out;
  } catch {
    return [];
  }
}

const LAW_SEARCH_API = 'https://www.law.go.kr/DRF/lawSearch.do';

/** 법제처 판례 OpenAPI(target=prec)로 사건번호 판시사항·판결요지 수집. OC 없으면 빈 배열. */
async function fetchPrecedentChunk(caseNo: string): Promise<Chunk | null> {
  const oc = process.env.LAW_GO_KR_OC;
  if (!oc) return null;
  const stripCdata = (s: string) => s.replace(/<!\[CDATA\[/g, '').replace(/\]\]>/g, '').replace(/<[^>]+>/g, ' ').replace(/\s+/g, ' ').trim();
  try {
    const searchUrl = `${LAW_SEARCH_API}?OC=${encodeURIComponent(oc)}&target=prec&type=XML&query=${encodeURIComponent(caseNo)}&display=3`;
    const sr = await fetch(searchUrl, { headers: { 'User-Agent': 'Mozilla/5.0 (compatible; gyeongmae-agent)' } });
    if (!sr.ok) return null;
    const sxml = await sr.text();
    const id = stripCdata(sxml.match(/<판례일련번호>([\s\S]*?)<\/판례일련번호>/)?.[1] ?? '');
    if (!id) return null;
    const detailUrl = `${LAW_API}?OC=${encodeURIComponent(oc)}&target=prec&type=XML&ID=${encodeURIComponent(id)}`;
    const dr = await fetch(detailUrl, { headers: { 'User-Agent': 'Mozilla/5.0 (compatible; gyeongmae-agent)' } });
    if (!dr.ok) return null;
    const dxml = await dr.text();
    const name = stripCdata(dxml.match(/<사건명>([\s\S]*?)<\/사건명>/)?.[1] ?? '');
    const court = stripCdata(dxml.match(/<법원명>([\s\S]*?)<\/법원명>/)?.[1] ?? '대법원');
    const summary = stripCdata(dxml.match(/<판결요지>([\s\S]*?)<\/판결요지>/)?.[1] ?? '');
    const issue = stripCdata(dxml.match(/<판시사항>([\s\S]*?)<\/판시사항>/)?.[1] ?? '');
    const content = [issue, summary].filter(Boolean).join(' / ').slice(0, 4000);
    if (content.length < 20) return null;
    return { source: 'precedent', lawName: `${court} 판례`, article: `${caseNo}${name ? `(${name})` : ''}`, content };
  } catch {
    return null;
  }
}

async function main() {
  let chunks: Chunk[] = [];
  for (const law of TARGET_LAWS) {
    const cs = await fetchLawChunks(law);
    console.log(`${law}: ${cs.length} 조문`);
    chunks.push(...cs);
  }
  let precCount = 0;
  for (const precNo of TARGET_PRECEDENTS) {
    const pc = await fetchPrecedentChunk(precNo);
    if (pc) { chunks.push(pc); precCount++; }
  }
  console.log(`대법원 판례: ${precCount}건 수집`);
  if (chunks.length === 0) {
    console.warn('법제처 수집 0건 — SEED_CHUNKS(조문+핵심판례)로 대체(LAW_GO_KR_OC 설정 권장)');
    chunks = SEED_CHUNKS;
  } else if (precCount === 0) {
    // 법령만 수집되고 판례가 0건이면 핵심 판례 시드 보강
    chunks.push(...SEED_CHUNKS.filter((c) => c.source === 'precedent'));
  }

  // 임베딩은 선택적: OPENAI_API_KEY 있으면 의미검색용 벡터까지, 없으면 키워드(full-text)만.
  const hasEmbed = !!process.env.OPENAI_API_KEY;
  if (!hasEmbed) console.warn('OPENAI_API_KEY 없음 → 임베딩 생략, 키워드 검색용으로만 적재(content_tsv).');
  const BATCH = 64;
  let inserted = 0;
  for (let i = 0; i < chunks.length; i += BATCH) {
    const batch = chunks.slice(i, i + BATCH);
    const embs = hasEmbed ? await embedBatch(batch.map((c) => c.content)) : null;
    await insertLegalChunks(
      batch.map((c, k) => ({
        source: c.source, lawName: c.lawName, article: c.article, content: c.content,
        embedding: embs ? (embs[k] as number[]) : null,
      })),
    );
    inserted += batch.length;
    console.log(`저장 ${inserted}/${chunks.length}`);
  }
  console.log(`완료: ${inserted} chunks 저장 (${hasEmbed ? '임베딩+키워드' : '키워드 전용'}).`);
}

main()
  .catch((e) => {
    console.error(e);
    process.exitCode = 1;
  })
  .finally(() => pool().end());
