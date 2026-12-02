import { useEffect, useState } from 'react';
import { deletePostWin, fetchPostWin, savePostWin, won, type ListingItem, type PostWinRecord, type PostWinSave } from './api.ts';
import { POST_WIN_CHECKLIST, postWinTimeline, type StepState } from '../../shared/post-win.ts';
import { Section } from './ui.tsx';
import { LoanEstimate } from './CostCalculator.tsx';

const STATE_LABEL: Record<StepState, string> = {
  done: '완료', overdue: '기한 지남', soon: '임박', upcoming: '예정', waiting: '잔금 후 계산',
};

function today(): string {
  return new Date().toLocaleDateString('sv-SE'); // 로컬 YYYY-MM-DD
}

function toSave(r: PostWinRecord): PostWinSave {
  return {
    wonOn: r.won_on, winningBid: r.winning_bid, balanceDueOn: r.balance_due_on, paidOn: r.paid_on,
    checklist: r.checklist, note: r.note,
  };
}

/** 낙찰 후 관리 — 법정 기한 타임라인 + 대출·잔금·명도 체크리스트(매물별 저장). */
export function PostWinPanel({ row, market }: { row: ListingItem; market: number | null }) {
  const listingId = row.id;
  const saleDate = row.sale_date;
  const [record, setRecord] = useState<PostWinRecord | null>(null);
  const [draft, setDraft] = useState<PostWinSave | null>(null);
  const [loaded, setLoaded] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');

  useEffect(() => {
    let alive = true;
    setLoaded(false);
    fetchPostWin(listingId)
      .then((r) => { if (alive) { setRecord(r); setDraft(r ? toSave(r) : null); } })
      .catch((e: unknown) => { if (alive) setError(e instanceof Error ? e.message : String(e)); })
      .finally(() => { if (alive) setLoaded(true); });
    return () => { alive = false; };
  }, [listingId]);

  async function persist(body: PostWinSave): Promise<void> {
    setBusy(true);
    setError('');
    try {
      const saved = await savePostWin(listingId, body);
      setRecord(saved);
      setDraft(toSave(saved));
    } catch (e) {
      setError(e instanceof Error ? e.message : String(e));
    } finally {
      setBusy(false);
    }
  }

  async function remove(): Promise<void> {
    if (!window.confirm('낙찰 기록을 지울까요? 체크리스트도 함께 지워집니다.')) return;
    setBusy(true);
    try {
      await deletePostWin(listingId);
      setRecord(null);
      setDraft(null);
    } catch (e) {
      setError(e instanceof Error ? e.message : String(e));
    } finally {
      setBusy(false);
    }
  }

  if (!loaded) return null;

  if (!record || !draft) {
    return (
      <Section title="낙찰 후 관리">
        <p className="muted">낙찰받았다면 등록하세요. 대금지급·취득세·인도명령 기한과 대출·명도 할 일을 추적합니다.</p>
        <RegisterForm saleDate={saleDate} busy={busy} onSubmit={(wonOn, bid) => void persist({
          wonOn, winningBid: bid, balanceDueOn: null, paidOn: null, checklist: {}, note: '',
        })} />
        {error && <p className="danger">{error}</p>}
      </Section>
    );
  }

  const steps = postWinTimeline({ wonOn: record.won_on, balanceDueOn: record.balance_due_on, paidOn: record.paid_on }, today());
  const total = POST_WIN_CHECKLIST.reduce((n, g) => n + g.items.length, 0);
  const done = POST_WIN_CHECKLIST.reduce((n, g) => n + g.items.filter((i) => record.checklist[i.key]).length, 0);
  const dirty = JSON.stringify(draft) !== JSON.stringify(toSave(record));

  return (
    <Section title="낙찰 후 관리">
      <p className="muted">낙찰 {record.won_on} · {won(record.winning_bid)} · 할 일 {done}/{total}</p>
      <table className="mini post-win-timeline">
        <thead><tr><th>단계</th><th>날짜</th><th>상태</th><th>근거</th></tr></thead>
        <tbody>
          {steps.map((s) => (
            <tr key={s.key} className={`pw-${s.state}`}>
              <td>{s.label}</td>
              <td className="mono">{s.date ?? '-'}{s.estimated ? ' (추정)' : ''}</td>
              <td className={s.state === 'overdue' ? 'danger' : ''}>
                {STATE_LABEL[s.state]}{s.dDay != null && s.state !== 'done' ? ` D${s.dDay >= 0 ? '-' : '+'}${Math.abs(s.dDay)}` : ''}
              </td>
              <td className="muted">{s.basis}</td>
            </tr>
          ))}
        </tbody>
      </table>
      <div className="pw-row">
        <label>대금지급기한(통지서) <input type="date" value={draft.balanceDueOn ?? ''} onChange={(e) => setDraft({ ...draft, balanceDueOn: e.target.value || null })} /></label>
        <label>잔금 납부일 <input type="date" value={draft.paidOn ?? ''} min={draft.wonOn} onChange={(e) => setDraft({ ...draft, paidOn: e.target.value || null })} /></label>
      </div>
      <h4>경락잔금대출 · 잔금 자기자금</h4>
      <LoanEstimate row={row} market={market} bid={record.winning_bid}
        cashBase={Math.max(0, record.winning_bid - (row.min_bid_price ? Math.round(row.min_bid_price * 0.1) : 0))}
        cashLabel="잔금 중 자기자금" cashNote="잔금(낙찰가 − 보증금 추정) − 대출, 취득세·법무비 별도" />
      {POST_WIN_CHECKLIST.map((g) => (
        <div key={g.title} className="fw-list">
          <h4>{g.title}</h4>
          {g.items.map((i) => (
            <div key={i.key} className={`fw-item fw-check${draft.checklist[i.key] ? ' fw-checked' : ''}`}>
              <label className="fw-row">
                <input
                  type="checkbox"
                  checked={draft.checklist[i.key] === true}
                  onChange={(e) => setDraft({ ...draft, checklist: { ...draft.checklist, [i.key]: e.target.checked } })}
                />
                <span className="fw-label">{i.label}</span>
              </label>
            </div>
          ))}
        </div>
      ))}
      <textarea
        className="fw-note"
        rows={3}
        placeholder="메모 (법무사 연락처, 점유자 면담 내용, 이사 합의 조건 …)"
        value={draft.note}
        onChange={(e) => setDraft({ ...draft, note: e.target.value })}
      />
      <div className="pw-row">
        <button type="button" className="decision-save" disabled={busy || !dirty} onClick={() => void persist(draft)}>저장</button>
        <button type="button" className="mini-btn" disabled={busy} onClick={() => void remove()}>낙찰 기록 삭제</button>
      </div>
      {error && <p className="danger">{error}</p>}
      <p className="muted">추정 날짜는 법정 기간으로 계산한 값입니다. 법원 송달 통지서의 날짜가 우선합니다.</p>
    </Section>
  );
}

// 낙찰가는 추정값으로 미리 채우지 않는다 — 실제 낙찰가만 기록돼야 기한·대출 판단이 맞는다.
function RegisterForm({ saleDate, busy, onSubmit }: {
  saleDate: string | null; busy: boolean; onSubmit: (wonOn: string, bid: number) => void;
}) {
  const [wonOn, setWonOn] = useState(saleDate ?? today());
  const [bid, setBid] = useState('');
  const bidNum = Number(bid);
  const valid = /^\d{4}-\d{2}-\d{2}$/.test(wonOn) && Number.isInteger(bidNum) && bidNum > 0;
  return (
    <div className="pw-row">
      <label>낙찰일 <input type="date" value={wonOn} onChange={(e) => setWonOn(e.target.value)} /></label>
      <label>낙찰가(원) <input type="number" min={1} step={1000} value={bid} onChange={(e) => setBid(e.target.value)} /></label>
      <button type="button" className="decision-save" disabled={busy || !valid} onClick={() => onSubmit(wonOn, bidNum)}>낙찰 등록</button>
    </div>
  );
}
