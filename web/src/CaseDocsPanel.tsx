import { useEffect, useState } from 'react';
import { fetchCaseDocs, type CaseDocLine, type CaseDocs } from './api.ts';
import { STALE_AFTER_DAYS, caseDocsView } from './case-docs.ts';
import { SIGNAL_META, isCaseSignal, type SignalSeverity } from '../../shared/case-signals.ts';
import { Section } from './ui.tsx';

const SEVERITY_CLASS: Record<SignalSeverity, string> = { danger: 'danger', warn: 'warn', info: 'muted' };
/** 접은 상태에서 보여 줄 문건 수. */
const DOCS_COLLAPSED = 12;

function Lines({ lines, dateLabel, textLabel, resultLabel }: { lines: CaseDocLine[]; dateLabel: string; textLabel: string; resultLabel: string }) {
  return (
    <div className="table-scroll">
      <table className="mini casedoc-table">
        <thead><tr><th>{dateLabel}</th><th>{textLabel}</th><th>{resultLabel}</th></tr></thead>
        <tbody>
          {lines.map((l, i) => {
            const meta = l.signal && isCaseSignal(l.signal) ? SIGNAL_META[l.signal] : null;
            return (
              <tr key={i}>
                <td className="mono">{l.date}</td>
                <td>{l.text}{meta && <span className={`casedoc-tag ${SEVERITY_CLASS[meta.severity]}`}>{meta.label}</span>}</td>
                <td className="muted">{l.result || '-'}</td>
              </tr>
            );
          })}
        </tbody>
      </table>
    </div>
  );
}

/** 받아 온 문건·송달 내역을 그린다(조회 없음 — 테스트용으로 분리). */
export function CaseDocsBody({ data, hasLienFlag, tenantCount, now }: { data: CaseDocs; hasLienFlag: boolean; tenantCount: number | null; now: Date }) {
  const [showAll, setShowAll] = useState(false);
  const view = caseDocsView(data, { hasLienFlag, tenantCount, now });
  const docs = showAll ? data.docs : data.docs.slice(0, DOCS_COLLAPSED);

  return (
    <>
      {view.notes.map((n) => <p key={n.text} className={SEVERITY_CLASS[n.severity]}>{n.text}</p>)}

      {view.notFetched ? (
        <p className="muted">
          이 사건의 문건·송달 내역은 아직 수집하지 않았습니다. 문건이 없다는 뜻이 아닙니다. 법원경매정보 호출량을 하루 120건으로 묶어 두어
          관심 표시한 물건, 추천 후보, 매각기일이 가까운 사건 순으로 수집합니다. 유치권 신고·공유자 우선매수 신고 여부는
          법원경매정보 사건검색의 문건/송달내역에서 직접 확인하세요.
        </p>
      ) : (
        <>
          <p className={view.stale ? 'warn' : 'muted'}>
            {view.ageDays === 0 ? '오늘' : `${view.ageDays}일 전`} 수집한 내역입니다
            {view.stale ? ` — ${STALE_AFTER_DAYS}일이 넘어 그 뒤 접수된 문건은 빠져 있습니다. 입찰 전에 법원경매정보에서 다시 확인하세요.` : '. 그 뒤 접수된 문건은 빠져 있습니다.'}
          </p>
          {view.signals.length > 0 ? (
            <ul className="list">
              {view.signals.map((s) => {
                const meta = SIGNAL_META[s.signal];
                return (
                  <li key={s.signal}>
                    <b className={SEVERITY_CLASS[meta.severity]}>{meta.label}</b> {s.count}건 · 최근 {s.latest} “{s.latestText}”
                    <div className="muted">{meta.advice}</div>
                  </li>
                );
              })}
            </ul>
          ) : (
            <p className="muted">
              수집한 문건 제목에서 유치권 신고·공유자 우선매수·농지취득자격증명·집행정지·취하·이의 관련 문구를 찾지 못했습니다.
              제목만 본 것이라 문건 내용에 든 사정은 알 수 없습니다.
            </p>
          )}
          <p className="muted">
            문건 제목만으로 고른 표시입니다. 신고가 접수됐다는 것까지만 알 수 있고 받아들여졌는지는 알 수 없습니다. 추천·점수 계산에는 쓰지 않습니다.
          </p>

          <h4>문건 접수 {data.docs.length}건</h4>
          {data.docs.length > 0 && <Lines lines={docs} dateLabel="접수일" textLabel="접수내역" resultLabel="결과" />}
          {data.docs.length > DOCS_COLLAPSED && (
            <button type="button" className="mini-btn" aria-expanded={showAll} onClick={() => setShowAll((v) => !v)}>
              {showAll ? '최근 것만 보기' : `전체 ${data.docs.length}건 보기`}
            </button>
          )}
          {data.deliveries.length > 0 && (
            <details className="casedoc-deliveries">
              <summary>송달 내역 {data.deliveries.length}건</summary>
              <Lines lines={data.deliveries} dateLabel="발송일" textLabel="송달내역" resultLabel="송달결과" />
            </details>
          )}
        </>
      )}
    </>
  );
}

/** 사건 문건·송달 — 유치권 신고·공유자 우선매수·재매각 같은 사건 진행 신호. 참고 표시이며 추천 계산에 쓰지 않는다. */
export function CaseDocsPanel({ listingId, hasLienFlag, tenantCount }: { listingId: number; hasLienFlag: boolean; tenantCount: number | null }) {
  const [data, setData] = useState<CaseDocs | null>(null);
  const [error, setError] = useState('');

  useEffect(() => {
    let alive = true;
    setData(null);
    setError('');
    fetchCaseDocs(listingId)
      .then((d) => { if (alive) setData(d); })
      .catch((e: unknown) => { if (alive) { setData(null); setError(e instanceof Error ? e.message : String(e)); } });
    return () => { alive = false; };
  }, [listingId]);

  return (
    <Section title="사건 문건·송달">
      {error && <p className="muted">문건·송달 내역을 불러오지 못했습니다: {error}</p>}
      {!error && !data && <p className="muted">불러오는 중…</p>}
      {data && <CaseDocsBody data={data} hasLienFlag={hasLienFlag} tenantCount={tenantCount} now={new Date()} />}
    </Section>
  );
}
