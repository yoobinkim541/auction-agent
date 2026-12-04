import { useCallback, useEffect, useRef, useState, type FormEvent } from 'react';
import { TYPE_LABEL } from './labels.ts';
import {
  eok, fetchOnbidItems, fetchOnbidStats, onbidDetailUrl,
  type OnbidItem, type OnbidQuery, type OnbidStatRow, type OnbidStats,
} from './api.ts';
import { ONBID_SELLER_LABEL, type OnbidSeller } from '../../shared/onbid-detail.ts';
import { band, rate } from './AuctionStats.tsx';
import { OnbidDetailPanel } from './OnbidDetail.tsx';
import { TrustNoticesCard } from './TrustNotices.tsx';
import { Notice } from './ui.tsx';

const PAGE = 100;
const SIDOS = ['서울특별시', '경기도', '인천광역시'];
const SORT_LABEL: Record<string, string> = {
  deadline: '입찰 마감 빠른 순', ratio: '최저가율 낮은 순', price: '최저가 낮은 순', fails: '유찰 많은 순',
};
type Filter = Omit<OnbidQuery, 'offset'>;
const SELLERS = Object.keys(ONBID_SELLER_LABEL) as OnbidSeller[];
const COLUMNS = 9;

const shortTime = (s: string | null): string => (s ? s.slice(5) : '-'); // 'MM-DD HH:mm'
const m2 = (n: number | null): string => (n == null ? '' : `${Math.round(n).toLocaleString('ko-KR')}㎡`);

function OnbidStatsCard() {
  const [months, setMonths] = useState(6);
  const [data, setData] = useState<OnbidStats | null>(null);
  const [error, setError] = useState<string | null>(null);
  useEffect(() => {
    let alive = true;
    setData(null);
    fetchOnbidStats(months)
      .then((res) => { if (alive) { setData(res); setError(null); } })
      .catch((e: unknown) => { if (alive) setError(e instanceof Error ? e.message : String(e)); });
    return () => { alive = false; };
  }, [months]);

  const table = (label: string, rows: OnbidStatRow[]) => (rows.length === 0 ? <p className="page-sub">표본 없음</p> : (
    <div className="table-scroll"><table className="mini-table onbid-stat-table">
      <thead><tr><th>{label}</th><th>개찰</th><th>낙찰</th><th>낙찰률</th><th>낙찰가율 중앙</th><th>가운데 50%</th><th>유효 입찰자</th></tr></thead>
      <tbody>
        {rows.map((r) => (
          <tr key={r.bucket}>
            <td>{label === '종류' ? TYPE_LABEL[r.bucket] ?? r.bucket : r.bucket}</td>
            <td>{r.rows.toLocaleString('ko-KR')}</td>
            <td>{r.sold.toLocaleString('ko-KR')}</td>
            <td>{rate(r.sale_rate)}</td>
            <td>{rate(r.median_ratio)}</td>
            <td>{band(r)}</td>
            <td>{r.avg_bidders == null ? '-' : `평균 ${r.avg_bidders.toFixed(1)}명`}</td>
          </tr>
        ))}
      </tbody>
    </table></div>
  ));

  return (
    <div className="review-card">
      <h3>공매 개찰 결과</h3>
      <p className="page-sub">
        온비드 매각 공고의 회차별 개찰 결과. 낙찰률 = 낙찰 ÷ (낙찰·유찰·수의계약가능), 낙찰가율 = 낙찰가 ÷ 감정가. 취소·결과 대기 회차는 세지 않습니다.
      </p>
      <div className="stats-controls">
        <label>기간{' '}
          <select value={months} onChange={(e) => setMonths(Number(e.target.value))}>
            <option value={3}>최근 3개월</option>
            <option value={6}>최근 6개월</option>
            <option value={12}>최근 12개월</option>
          </select>
        </label>
      </div>
      {error && <p className="warn">통계를 불러오지 못했습니다: {error}</p>}
      {!error && !data && <p className="page-sub">불러오는 중…</p>}
      {data?.coverageFrom && <p className="page-sub">수집 시작 {data.coverageFrom} — 그 이전 개찰은 없습니다.</p>}
      {data && (
        <div className="review-grid2">
          <div><h4>종류별</h4>{table('종류', data.byType)}</div>
          <div><h4>시도별</h4>{table('시도', data.bySido)}</div>
          <div><h4>월별</h4>{table('월', data.byMonth)}</div>
        </div>
      )}
    </div>
  );
}

function OnbidRow({ it }: { it: OnbidItem }) {
  const area = it.building_m2 != null ? `건물 ${m2(it.building_m2)}` : it.land_m2 != null ? `토지 ${m2(it.land_m2)}` : '';
  const flags = [it.share_sale && '지분', it.private_contract && '수의계약 가능', it.bundle_sale && '일괄', area].filter(Boolean);
  const [open, setOpen] = useState(false);
  return (
    <>
    <tr>
      <td>
        <a href={onbidDetailUrl(it)} target="_blank" rel="noreferrer">{it.name}</a>
        <div className="tag">
          {it.seller === 'trust' && <span className="onbid-seller">신탁</span>}
          {it.cltr_mng_no} · {it.prpt_div}{it.org_name ? ` · ${it.org_name}` : ''}
        </div>
      </td>
      <td>{TYPE_LABEL[it.property_type] ?? it.property_type}<div className="tag">{it.usage_small ?? ''}</div></td>
      <td>{eok(it.appraisal_value)}</td>
      <td>{it.min_bid_price == null ? '비공개' : eok(it.min_bid_price)}<div className="tag">{it.min_ratio == null ? '' : rate(it.min_ratio)}</div></td>
      <td>{it.fail_count}회</td>
      <td>{shortTime(it.bid_begin_at)}<div className="tag">~ {shortTime(it.bid_end_at)}</div></td>
      <td>{it.eviction_by ?? '-'}</td>
      <td className="tag">{flags.join(' · ')}</td>
      <td>
        <button type="button" className="onbid-toggle" aria-expanded={open} onClick={() => setOpen((v) => !v)}>
          {open ? '접기' : it.has_detail ? '상세' : it.detail_empty ? '상세(자료 없음)' : '상세(미수집)'}
        </button>
      </td>
    </tr>
    {open && <tr className="onbid-detail-row"><td colSpan={COLUMNS}><OnbidDetailPanel it={it} /></td></tr>}
    </>
  );
}

/** 온비드 공매 — 법원경매 목록과 따로, 입찰 예정·진행 물건과 개찰 결과 통계만 보여 준다. */
export function OnbidPanel() {
  const [filter, setFilter] = useState<Filter>({ sido: '', type: 'all', q: '', seller: '', noShare: false, sort: 'deadline' });
  const [qInput, setQInput] = useState('');
  const [rows, setRows] = useState<OnbidItem[]>([]);
  const [total, setTotal] = useState(0);
  const [syncedAt, setSyncedAt] = useState<string | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const reqId = useRef(0);

  const load = useCallback((f: Filter, offset: number) => {
    const id = ++reqId.current;
    setLoading(true);
    fetchOnbidItems({ ...f, offset }, PAGE)
      .then((res) => {
        if (id !== reqId.current) return;
        setRows((prev) => (offset === 0 ? res.items : [...prev, ...res.items]));
        if (offset === 0) setTotal(res.total);
        setSyncedAt(res.syncedAt);
        setError(null);
      })
      .catch((e: unknown) => { if (id === reqId.current) setError(e instanceof Error ? e.message : String(e)); })
      .finally(() => { if (id === reqId.current) setLoading(false); });
  }, []);
  useEffect(() => { load(filter, 0); }, [filter, load]);

  const set = <K extends keyof Filter>(k: K, v: Filter[K]) => setFilter((f) => ({ ...f, [k]: v }));
  const submitSearch = (e: FormEvent) => { e.preventDefault(); set('q', qInput); };

  return (
    <section aria-label="공매">
      <header className="page-head">
        <div>
          <h1>공매</h1>
          <p className="page-sub">
            온비드(한국자산관리공사) 매각 공고 중 서울·경기·인천 부동산. {syncedAt ? `${syncedAt} 수집.` : '아직 수집 전입니다.'}
          </p>
        </div>
      </header>
      <Notice>
        공매는 법원경매와 절차가 다릅니다. 인도명령 제도가 없어 점유자가 버티면 명도소송이 필요할 수 있고, 명도책임은 공고마다
        다릅니다. 그래서 권리분석·추천·권장 입찰가를 계산하지 않습니다. 입찰 전 온비드 공고문과 감정평가서를 직접 확인하세요.
      </Notice>

      <div className="stats-controls">
        <label>시도{' '}
          <select value={filter.sido} onChange={(e) => set('sido', e.target.value)}>
            <option value="">전체</option>
            {SIDOS.map((s) => <option key={s} value={s}>{s}</option>)}
          </select>
        </label>
        <label>종류{' '}
          <select value={filter.type} onChange={(e) => set('type', e.target.value)}>
            <option value="all">전체</option>
            {Object.entries(TYPE_LABEL).map(([k, v]) => <option key={k} value={k}>{v}</option>)}
          </select>
        </label>
        <label>매각 주체{' '}
          <select value={filter.seller} onChange={(e) => set('seller', SELLERS.find((s) => s === e.target.value) ?? '')}>
            <option value="">전체</option>
            {SELLERS.map((s) => <option key={s} value={s}>{ONBID_SELLER_LABEL[s]}</option>)}
          </select>
        </label>
        <label>정렬{' '}
          <select value={filter.sort} onChange={(e) => set('sort', e.target.value)}>
            {Object.entries(SORT_LABEL).map(([k, v]) => <option key={k} value={k}>{v}</option>)}
          </select>
        </label>
        <label><input type="checkbox" checked={filter.noShare} onChange={(e) => set('noShare', e.target.checked)} /> 지분 물건 빼기</label>
        <form onSubmit={submitSearch}>
          <input type="search" value={qInput} onChange={(e) => setQInput(e.target.value)} placeholder="주소·물건관리번호" aria-label="공매 검색" />
        </form>
      </div>

      {error && <p className="warn">공매 목록을 불러오지 못했습니다: {error}</p>}
      {!error && !loading && rows.length === 0 && <p className="page-sub">조건에 맞는 물건이 없습니다.</p>}
      {rows.length > 0 && (
        <>
          <p className="page-sub">{total.toLocaleString('ko-KR')}건 중 {rows.length.toLocaleString('ko-KR')}건 · 물건명을 누르면 온비드가 새 창으로 열리고, ‘상세’는 받아 둔 권리 기초 정보·입찰 조건을 이 화면에 펼칩니다.</p>
          <div className="table-scroll">
            <table className="mini-table">
              <thead>
                <tr><th>물건</th><th>종류</th><th>감정가</th><th>최저가</th><th>유찰</th><th>입찰 기간</th><th>명도책임</th><th>참고</th><th>상세</th></tr>
              </thead>
              <tbody>{rows.map((it) => <OnbidRow key={`${it.cltr_mng_no}|${it.pbct_cdtn_no}`} it={it} />)}</tbody>
            </table>
          </div>
        </>
      )}
      {loading && <div className="list-more">불러오는 중…</div>}
      {!loading && rows.length < total && (
        <div className="list-more"><button onClick={() => load(filter, rows.length)}>더 보기</button></div>
      )}

      <TrustNoticesCard />
      <OnbidStatsCard />
    </section>
  );
}
