import { useState } from 'react';
import { eok, won, type ListingItem } from './api.ts';
import { CONSERVATIVE_EXEC_COST_PCT, distributionView } from './distribution.ts';
import { canShowBid, shouldShowLegacyBid } from './precision.ts';
import { Section } from './ui.tsx';

/**
 * 예상배당표 — 입찰가를 넣으면 순위별 배당과 임차인 미배당액, 매수인이 떠안을 금액을 보여 준다.
 * 저장된 권리분석으로 브라우저에서 계산하는 참고 표시다. 추천가·정밀 평가 계산에 쓰지 않는다.
 */
export function DistributionPanel({ row }: { row: ListingItem }) {
  const rights = row.rights;
  // 정밀 평가가 있는 매물은 상세 화면과 같은 규칙으로 입찰가 바로가기를 고른다: 추천일 때만 권장 입찰가, 평가 전 매물만 예전 예상낙찰가.
  const presets: [string, number | null | undefined][] = [
    ['최저가', row.min_bid_price],
    row.precision && canShowBid(row.precision) ? ['권장 입찰가', row.precision.recommended_bid] : ['예상낙찰', shouldShowLegacyBid(row.precision) ? row.location?.expected_bid_price : null],
    ['감정가', row.appraisal_value],
  ];
  const [bid, setBid] = useState<number>(row.min_bid_price ?? 0);
  const [conservative, setConservative] = useState(false);
  const view = distributionView(rights, bid, row.min_bid_price, conservative);

  if (view.state === 'no_analysis') return null;
  if (view.state !== 'ready') {
    return (
      <Section title="예상배당표">
        <p className="muted">
          {view.state === 'nothing_to_distribute'
            ? '수집한 자료에 임차인도, 순위 배당을 받을 담보권(근저당·저당·배당요구 전세권)도 없어 배당표를 만들지 않았습니다.'
            : view.state === 'amounts_unknown'
              ? `담보권 ${view.claims}건의 채권액이 수집한 자료에 없어 배당표를 만들지 않았습니다. 채권최고액은 등기부에서 확인하세요.`
              : '임차인 보증금을 읽지 못해 배당표를 만들지 않았습니다. 틀린 금액으로 계산될 수 있어 매각물건명세서 원문 확인이 먼저입니다.'}
        </p>
        {view.state !== 'deposit_unreadable' && (
          <>
            <p className="muted">
              수집한 자료에 임차인이 없다는 것이지, 임차인이 없다고 확인한 것이 아닙니다. 법원경매 자료에서는 임차인 표가 빠지는 경우가 있습니다.
              매각물건명세서·현황조사서와 등기부를 함께 확인하세요.
            </p>
            {(view.storedRisk.assumed > 0 || view.storedRisk.seniorTenant) && (
              <p className="danger">
                위 권리분석은 이 매물에{' '}
                {view.storedRisk.assumed > 0 ? `인수금액 ${won(view.storedRisk.assumed)}` : ''}
                {view.storedRisk.assumed > 0 && view.storedRisk.seniorTenant ? '과 ' : ''}
                {view.storedRisk.seniorTenant ? '대항력 임차인 경고를' : '을'} 내고 있습니다. 배당표가 없다고 해서 떠안을 금액이 없는 것이 아닙니다.
              </p>
            )}
          </>
        )}
      </Section>
    );
  }

  const d = view.result;
  const ranged = d.assumedWorst !== d.assumedAmount;
  return (
    <Section title="예상배당표">
      <div className="calc-row">
        <label htmlFor={`dist-bid-${row.id}`}>입찰가</label>
        <input
          id={`dist-bid-${row.id}`} type="number" min={0} step={1000000} value={bid}
          onChange={(e) => { const n = Number(e.target.value); setBid(Number.isFinite(n) ? Math.max(0, Math.floor(n)) : 0); }}
        />
        <span className="muted">{eok(d.bidPrice)}</span>
        <label className="chk">
          <input type="checkbox" checked={conservative} onChange={(e) => setConservative(e.target.checked)} />
          집행비용 {CONSERVATIVE_EXEC_COST_PCT * 100}% 먼저 공제(가정)
        </label>
      </div>
      <div className="calc-presets">
        {presets.map(([label, v]) => v ? <button key={label} type="button" className="mini-btn" onClick={() => setBid(v)}>{label} {eok(v)}</button> : null)}
      </div>

      <p>
        이 입찰가에서 매수인 인수 예상{' '}
        <b className={d.assumedWorst > 0 ? 'danger' : ''}>{won(d.assumedAmount)}{ranged ? ` ~ ${won(d.assumedWorst)}` : ''}</b>
        {' '}· 입찰가와 합치면 <b>{eok(d.bidPrice + d.assumedAmount)}{ranged ? ` ~ ${eok(d.bidPrice + d.assumedWorst)}` : ''}</b>
      </p>
      {d.breakdown.length > 0 && (
        <ul className="list">
          {d.breakdown.map((b, i) => <li key={i}><b className="danger">{won(b.amount)}</b> — {b.label}: {b.reason}</li>)}
        </ul>
      )}
      {view.storedMismatch && (
        <p className={view.storedMismatch.stored > view.storedMismatch.recomputed ? 'danger' : 'muted'}>
          위 권리분석의 총 인수금액({won(view.storedMismatch.stored)})은 최저가 기준 이 표의 값({won(view.storedMismatch.recomputed)})과 다릅니다.
          유찰로 최저가가 바뀐 뒤 아직 다시 분석하지 않았거나, 분석 뒤 문서가 추가됐거나, 다른 출처의 값을 쓴 경우입니다. 더 큰 쪽을 기준으로 보세요.
        </p>
      )}
      {view.noRegistry && (
        <p className="danger">
          등기 권리가 하나도 수집되지 않은 매물입니다. 임차인보다 앞선 근저당이 빠져 있으면 임차인 배당이 줄고 인수금액이 늘어납니다. 등기부를 먼저 확인하세요.
        </p>
      )}
      {view.unreflectedSeniorTenant && (
        <p className="danger">
          위 권리분석에 대항력 임차인 경고가 있으나 수집한 임차인 내역에는 반영되지 않았습니다. 이 표의 인수금액은 실제보다 적게 나올 수 있습니다.
          매각물건명세서에서 임차인 보증금과 전입일을 확인하세요.
        </p>
      )}
      {d.unknownAmountClaims > 0 && (
        <p className={ranged ? 'danger' : 'muted'}>
          채권액을 모르는 담보권이 {d.unknownAmountClaims}건 있습니다. 아래 표는 그 채권을 0원으로 본 것이라 임차인 배당이 실제보다 많게 나올 수 있습니다.
          {ranged
            ? ' 뒤쪽 금액은 그 담보권이 순위대로 배당재원을 모두 가져간다고 본 경우입니다.'
            : ' 이 입찰가에서는 그 담보권이 순위대로 모두 가져가도 매수인 인수 예상액은 같습니다.'}
          {' '}등기부의 채권최고액을 확인하세요.
        </p>
      )}

      {d.lines.length > 0 ? (
        <div className="table-scroll">
          <table className="mini dist-table">
            <thead><tr><th className="num">순위</th><th>구분</th><th>권리자</th><th className="num">배당액</th><th>근거</th></tr></thead>
            <tbody>
              {d.lines.map((l) => (
                <tr key={l.rank}>
                  <td className="num">{l.rank}</td><td>{l.label}</td><td>{l.claimant ?? '-'}</td>
                  <td className="num">{won(l.amount)}</td><td className="muted">{l.basis}</td>
                </tr>
              ))}
              <tr className="total">
                <td /><td colSpan={2}>남는 금액 <span className="muted">((가)압류·일반채권·소유자 몫 — 순위 계산 안 함)</span></td>
                <td className="num">{won(d.surplus)}</td><td />
              </tr>
            </tbody>
          </table>
        </div>
      ) : (
        <p className="muted">이 입찰가에서 순위 배당을 받는 채권이 없습니다{d.unknownAmountClaims > 0 ? ' (채권액을 아는 담보권이 없음)' : ''}.</p>
      )}

      {d.tenants.length > 0 && (
        <div className="table-scroll">
          <table className="mini dist-table">
            <thead><tr><th>임차인</th><th className="num">보증금</th><th className="num">배당</th><th className="num">못 받는 금액</th><th>매수인 부담</th></tr></thead>
            <tbody>
              {d.tenants.map((t, i) => {
                const unpaid = t.deposit - t.paid;
                const unpaidWorst = t.deposit - t.paidWorst;
                return (
                  <tr key={i}>
                    <td>
                      {t.name ?? '임차인'}
                      {!t.validDemand && <span className="muted"> · {t.demandedDistribution ? '배당요구 종기 도과' : '배당요구 없음'}</span>}
                      {t.notes.map((n) => <div key={n} className="muted">{n}</div>)}
                    </td>
                    <td className="num">{won(t.deposit)}</td>
                    <td className="num">{won(t.paid)}{t.paidWorst !== t.paid ? ` ~ ${won(t.paidWorst)}` : ''}</td>
                    <td className="num">{won(unpaid)}{unpaidWorst !== unpaid ? ` ~ ${won(unpaidWorst)}` : ''}</td>
                    <td>
                      {unpaidWorst <= 0 ? '없음'
                        : t.hasOpposition ? <span className="danger">인수 (대항력 있음으로 판정)</span>
                          : '인수 아님 (대항력 없음으로 판정)'}
                    </td>
                  </tr>
                );
              })}
            </tbody>
          </table>
        </div>
      )}

      <p className="muted">
        법원이 실제로 작성하는 배당표가 아닙니다. 수집한 등기 요약과 매각물건명세서만으로 계산했고,
        당해세·임금채권·(가)압류 안분과 집행비용 실제 금액은 반영하지 않았습니다. 대항력·배당요구 판정이 틀리면 결과도 틀립니다.
      </p>
    </Section>
  );
}
