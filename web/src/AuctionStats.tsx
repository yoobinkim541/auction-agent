import { useEffect, useState } from 'react';
import { TYPE_LABEL } from './labels.ts';
import { fetchAuctionStats, type AuctionStatRow, type AuctionStats } from './api.ts';

export const rate = (n: number | null): string => (n == null ? '-' : `${(n * 100).toFixed(1)}%`);
export const band = (r: AuctionStatRow): string =>
  r.p25_ratio == null || r.p75_ratio == null ? '-' : `${Math.round(r.p25_ratio * 100)}~${Math.round(r.p75_ratio * 100)}%`;

function StatTable({ label, rows }: { label: string; rows: AuctionStatRow[] }) {
  if (!rows.length) return <p className="page-sub">표본 없음</p>;
  return (
    <table className="mini-table">
      <thead><tr><th>{label}</th><th>진행</th><th>낙찰</th><th>낙찰률</th><th>낙찰가율 중앙</th><th>가운데 50%</th></tr></thead>
      <tbody>
        {rows.map((r) => (
          <tr key={r.bucket}>
            <td>{label === '종류' ? TYPE_LABEL[r.bucket] ?? r.bucket : r.bucket}</td>
            <td>{r.rows.toLocaleString('ko-KR')}</td>
            <td>{r.sold.toLocaleString('ko-KR')}</td>
            <td>{rate(r.sale_rate)}</td>
            <td>{rate(r.median_ratio)}</td>
            <td>{band(r)}</td>
          </tr>
        ))}
      </tbody>
    </table>
  );
}

/** 낙찰 통계 — 결과가 난 매각기일(매각·유찰) 기준 낙찰률과 낙찰가율(낙찰가/감정가). 입찰자 수는 수집하지 않는다. */
export function AuctionStatsCard() {
  const [months, setMonths] = useState(12);
  const [type, setType] = useState('all');
  const [data, setData] = useState<AuctionStats | null>(null);
  const [error, setError] = useState<string | null>(null);
  useEffect(() => {
    let alive = true;
    setData(null);
    fetchAuctionStats(months, type)
      .then((res) => { if (alive) { setData(res); setError(null); } })
      .catch((e: unknown) => { if (alive) setError(e instanceof Error ? e.message : String(e)); });
    return () => { alive = false; };
  }, [months, type]);

  return (
    <div className="review-card">
      <h3>낙찰 통계</h3>
      <p className="page-sub">
        법원 매각기일 결과(매각·유찰) 기준. 낙찰률 = 낙찰 ÷ 진행, 낙찰가율 = 낙찰가 ÷ 감정가. 변경·취하 기일은 세지 않습니다.
      </p>
      <div className="stats-controls">
        <label>기간{' '}
          <select value={months} onChange={(e) => setMonths(Number(e.target.value))}>
            <option value={3}>최근 3개월</option>
            <option value={6}>최근 6개월</option>
            <option value={12}>최근 12개월</option>
            <option value={24}>최근 24개월</option>
          </select>
        </label>
        <label>종류{' '}
          <select value={type} onChange={(e) => setType(e.target.value)}>
            <option value="all">전체</option>
            {Object.entries(TYPE_LABEL).map(([k, v]) => <option key={k} value={k}>{v}</option>)}
          </select>
        </label>
      </div>
      {error && <p className="warn">통계를 불러오지 못했습니다: {error}</p>}
      {!error && !data && <p className="page-sub">불러오는 중…</p>}
      {data && <p className="page-sub">집계 시작 {data.coverageFrom} — 광역 수집 이전 기일은 매각된 사건이 빠져 있어 제외합니다.</p>}
      {data && (
        <div className="review-grid2">
          <div><h4>월별</h4><StatTable label="월" rows={data.byMonth} /></div>
          <div><h4>종류별</h4><StatTable label="종류" rows={data.byType} /></div>
          <div><h4>지역별(진행 20건 이상)</h4><StatTable label="지역" rows={data.byRegion} /></div>
        </div>
      )}
    </div>
  );
}
