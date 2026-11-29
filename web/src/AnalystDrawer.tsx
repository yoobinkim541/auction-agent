import { useState } from 'react';
import { Section } from './ui.tsx';
import {
  analyzeDocumentText, askAnalyst, runWhatIf,
  type AnalystApiResponse, type DocReanalysisApiResponse,
} from './api.ts';

type Tab = 'whatif' | 'doc' | 'ask';

/**
 * 매물 상세 내 인터랙티브 경매 코파일럿 패널:
 *  - What-If 세후 시뮬레이터(세무 프로파일·입찰가·급매가·수리비)
 *  - 등기부등본·매각물건명세서 원문 구조화 추출 → 결정형 엔진 즉시 재판정(Diff)
 *  - Tool-Use 대화형 AI 애널리스트 질의
 */
export function AnalystPanel({ listingId, caseNo, defaultBid }: {
  listingId: number;
  caseNo: string;
  defaultBid: number | null | undefined;
}) {
  const [tab, setTab] = useState<Tab>('whatif');
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState<string | null>(null);

  // What-If 상태
  const [bidManwon, setBidManwon] = useState(defaultBid ? String(Math.round(defaultBid / 10_000)) : '');
  const [homes, setHomes] = useState('1');
  const [regulated, setRegulated] = useState(false);
  const [corp, setCorp] = useState(false);
  const [holdYears, setHoldYears] = useState('2');
  const [askingManwon, setAskingManwon] = useState('');
  const [capExManwon, setCapExManwon] = useState('');
  const [mgmtManwon, setMgmtManwon] = useState('');
  const [whatIfRes, setWhatIfRes] = useState<AnalystApiResponse | null>(null);

  // 문서 재판정 상태
  const [docType, setDocType] = useState<'registry_pdf' | 'sale_statement' | 'survey_report'>('registry_pdf');
  const [rawText, setRawText] = useState('');
  const [applyDoc, setApplyDoc] = useState(false);
  const [docRes, setDocRes] = useState<DocReanalysisApiResponse | null>(null);

  // AI 애널리스트 질의 상태
  const [question, setQuestion] = useState('');
  const [askRes, setAskRes] = useState<AnalystApiResponse | null>(null);

  const toWon = (manwonText: string): number | undefined => {
    const n = Number(manwonText.replace(/,/g, '').trim());
    return Number.isFinite(n) && n > 0 ? Math.round(n * 10_000) : undefined;
  };

  const handleWhatIf = async () => {
    setBusy(true);
    setErr(null);
    try {
      const res = await runWhatIf(listingId, {
        bidPrice: toWon(bidManwon),
        askingPriceCap: toWon(askingManwon),
        capExOverride: toWon(capExManwon),
        unpaidMgmtFeeOverride: toWon(mgmtManwon),
        homeCountAfter: Math.max(1, Number(homes) || 1),
        isRegulatedArea: regulated,
        isCorporation: corp,
        targetHoldYears: Math.max(1, Number(holdYears) || 2),
      });
      setWhatIfRes(res);
    } catch (e) {
      setErr(e instanceof Error ? e.message : String(e));
    } finally {
      setBusy(false);
    }
  };

  const handleAnalyzeDoc = async () => {
    if (!rawText.trim()) { setErr('등기부등본 또는 매각물건명세서 원문 텍스트를 붙여넣으세요.'); return; }
    setBusy(true);
    setErr(null);
    try {
      const res = await analyzeDocumentText(listingId, { docType, rawText, apply: applyDoc });
      setDocRes(res);
    } catch (e) {
      setErr(e instanceof Error ? e.message : String(e));
    } finally {
      setBusy(false);
    }
  };

  const handleAsk = async (qOverride?: string) => {
    const q = (qOverride ?? question).trim();
    if (!q) return;
    if (qOverride) setQuestion(qOverride);
    setBusy(true);
    setErr(null);
    try {
      const res = await askAnalyst({ question: q, listingId, caseNo });
      setAskRes(res);
    } catch (e) {
      setErr(e instanceof Error ? e.message : String(e));
    } finally {
      setBusy(false);
    }
  };

  return (
    <Section title="AI 애널리스트 · What-If · 문서 재판정">
      <div className="amen" style={{ marginBottom: 8 }}>
        <button type="button" className={tab === 'whatif' ? 'nav-btn active' : 'nav-btn'} onClick={() => setTab('whatif')}>What-If 세후 시뮬</button>
        <button type="button" className={tab === 'doc' ? 'nav-btn active' : 'nav-btn'} onClick={() => setTab('doc')}>등기부·명세서 재판정</button>
        <button type="button" className={tab === 'ask' ? 'nav-btn active' : 'nav-btn'} onClick={() => setTab('ask')}>AI 애널리스트 질의</button>
      </div>

      {err && <p className="danger">{err}</p>}

      {tab === 'whatif' && (
        <div>
          <div className="kv">
            <div><span>입찰가(만원)</span><input type="number" value={bidManwon} onChange={(e) => setBidManwon(e.target.value)} placeholder="예: 35000" /></div>
            <div><span>보유 주택수</span><input type="number" min={1} max={10} value={homes} onChange={(e) => setHomes(e.target.value)} /></div>
            <div><span>보유기간(년)</span><input type="number" min={1} max={15} value={holdYears} onChange={(e) => setHoldYears(e.target.value)} /></div>
            <div><span>현장 급매가(만원)</span><input type="number" value={askingManwon} onChange={(e) => setAskingManwon(e.target.value)} placeholder="선택" /></div>
            <div><span>예상 수리비(만원)</span><input type="number" value={capExManwon} onChange={(e) => setCapExManwon(e.target.value)} placeholder="선택" /></div>
            <div><span>체납 관리비(만원)</span><input type="number" value={mgmtManwon} onChange={(e) => setMgmtManwon(e.target.value)} placeholder="선택" /></div>
          </div>
          <div className="amen" style={{ marginTop: 6 }}>
            <label><input type="checkbox" checked={regulated} onChange={(e) => setRegulated(e.target.checked)} /> 조정대상지역</label>
            <label><input type="checkbox" checked={corp} onChange={(e) => setCorp(e.target.checked)} /> 법인 취득</label>
            <button type="button" className="nav-btn" disabled={busy} onClick={handleWhatIf}>
              {busy ? '계산 중…' : '세후 순차익 계산'}
            </button>
          </div>
          {whatIfRes && <pre className="memo-body" style={{ whiteSpace: 'pre-wrap', marginTop: 8 }}>{whatIfRes.answer}</pre>}
        </div>
      )}

      {tab === 'doc' && (
        <div>
          <div className="amen" style={{ marginBottom: 6 }}>
            <select value={docType} onChange={(e) => setDocType(e.target.value as 'registry_pdf' | 'sale_statement' | 'survey_report')}>
              <option value="registry_pdf">등기사항전부증명서 (갑구/을구)</option>
              <option value="sale_statement">매각물건명세서</option>
              <option value="survey_report">현황조사서</option>
            </select>
            <label><input type="checkbox" checked={applyDoc} onChange={(e) => setApplyDoc(e.target.checked)} /> DB 반영(미체크=미리보기)</label>
          </div>
          <textarea
            className="fw-note"
            rows={5}
            value={rawText}
            onChange={(e) => setRawText(e.target.value)}
            placeholder="인터넷등기소 등기부등본 또는 법원 매각물건명세서 원문을 붙여넣으면 권리·임차인을 구조화 추출해 결정형 엔진으로 즉시 재판정합니다."
          />
          <button type="button" className="nav-btn" disabled={busy} onClick={handleAnalyzeDoc} style={{ marginTop: 6 }}>
            {busy ? '구조화 추출·재판정 중…' : '결정형 엔진 즉시 재판정'}
          </button>
          {docRes && (
            <div style={{ marginTop: 8 }}>
              <p className="report-head">재판정 Diff ({docRes.applied ? 'DB 반영됨' : '미리보기'} · 추출기 {docRes.extracted.modelVersion})</p>
              <ul className="report-sum">{docRes.diff.summaryLines.map((ln, i) => <li key={i}>{ln}</li>)}</ul>
              {docRes.extracted.extractionWarnings.length > 0 && (
                <ul className="warns">{docRes.extracted.extractionWarnings.map((w, i) => <li key={i}>⚠️ {w}</li>)}</ul>
              )}
            </div>
          )}
        </div>
      )}

      {tab === 'ask' && (
        <div>
          <div className="amen" style={{ marginBottom: 6 }}>
            <button type="button" className="nav-btn" disabled={busy} onClick={() => handleAsk(`${caseNo} 왜 보류/거절인지 어떻게 하면 추천이 되는지 알려줘`)}>왜 보류/거절?</button>
            <button type="button" className="nav-btn" disabled={busy} onClick={() => handleAsk(`${caseNo} 임장 가서 관리사무소와 중개소에 물어볼 질문 스크립트 정리해줘`)}>임장 스크립트</button>
            <button type="button" className="nav-btn" disabled={busy} onClick={() => handleAsk(`${caseNo} 조정지역 2주택자로 2년 보유 후 매도 시 세후 순익 시뮬레이션해줘`)}>2주택 세후 시뮬</button>
          </div>
          <textarea
            className="fw-note"
            rows={2}
            value={question}
            onChange={(e) => setQuestion(e.target.value)}
            placeholder="예: 3.3억에 낙찰받아 수리비 1,500만원 쓰면 2년 뒤 세후 얼마 남아?"
          />
          <button type="button" className="nav-btn" disabled={busy} onClick={() => handleAsk()} style={{ marginTop: 6 }}>
            {busy ? '도구 실행·분석 중…' : '애널리스트에게 질문'}
          </button>
          {askRes && (
            <div style={{ marginTop: 8 }}>
              <p className="muted">실행 도구: {askRes.toolsUsed.join(', ') || '-'} · 모델: {askRes.model}</p>
              <pre className="memo-body" style={{ whiteSpace: 'pre-wrap' }}>{askRes.answer}</pre>
            </div>
          )}
        </div>
      )}
    </Section>
  );
}
