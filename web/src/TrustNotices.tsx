import { useEffect, useState } from 'react';
import { TRUST_LINK_ONLY, TRUST_SOURCE_META, type TrustSource } from '../../shared/trust-sources.ts';
import { fetchTrustNotices, type TrustNotices } from './api.ts';

const SOURCES = Object.keys(TRUST_SOURCE_META) as TrustSource[];
const isSource = (s: string): s is TrustSource => s in TRUST_SOURCE_META;
const sourceName = (s: string): string => (isSource(s) ? TRUST_SOURCE_META[s].name : s);

/** 신탁사 누리집 공매 게시판의 공고 — 제목과 게시일만 모은 목록(온비드 목록과 겹치는지는 가리지 않는다). */
export function TrustNoticesBody({ data }: { data: TrustNotices }) {
  const seen: Partial<Record<string, string | null>> = Object.fromEntries(data.sources.map((s) => [s.source, s.last_seen_at]));
  return (
    <>
      {data.notices.length === 0 ? (
        <p className="page-sub">최근 90일 안에 올라온 수도권 공고가 없습니다{data.sources.length === 0 ? ' — 아직 수집 전입니다' : ''}.</p>
      ) : (
        <div className="table-scroll">
          <table className="mini-table trust-table">
            <thead><tr><th>신탁사</th><th>상태</th><th>공고 제목</th><th>게시일</th></tr></thead>
            <tbody>
              {data.notices.map((n) => (
                <tr key={`${n.source}|${n.url}`}>
                  <td>{sourceName(n.source)}</td>
                  <td>{n.status || '-'}</td>
                  <td>{n.url.startsWith('https://') ? <a href={n.url} target="_blank" rel="noopener noreferrer">{n.title}</a> : n.title}</td>
                  <td>{n.posted_on ?? '-'}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}
      <p className="tag">
        마지막 수집: {SOURCES.map((s) => `${TRUST_SOURCE_META[s].name} ${seen[s] ?? '아직 없음'}`).join(' · ')}.
        {' '}수집이 멈춘 곳은 날짜가 오래된 채로 남습니다.
      </p>
      <p className="zone-links">
        {SOURCES.map((s) => <a key={s} href={TRUST_SOURCE_META[s].listUrl} target="_blank" rel="noopener noreferrer">{TRUST_SOURCE_META[s].name} 게시판 ↗</a>)}
        {TRUST_LINK_ONLY.map((l) => <a key={l.url} href={l.url} target="_blank" rel="noopener noreferrer">{l.name}(수집 안 함) ↗</a>)}
      </p>
    </>
  );
}

export function TrustNoticesCard() {
  const [data, setData] = useState<TrustNotices | null>(null);
  const [error, setError] = useState<string | null>(null);
  useEffect(() => {
    let alive = true;
    fetchTrustNotices()
      .then((res) => { if (alive) setData(res); })
      .catch((e: unknown) => { if (alive) setError(e instanceof Error ? e.message : String(e)); });
    return () => { alive = false; };
  }, []);

  return (
    <div className="review-card">
      <h3>신탁사 자체 공매 공고</h3>
      <p className="page-sub">
        신탁사 누리집의 공매 게시판에 올라온 공고입니다(온비드 목록과 겹칠 수 있고, 온비드에 없는 공고도 있습니다). 4곳(우리·코리아·코람코·하나) 게시판 첫 쪽의 제목·상태·게시일만 하루 한 번 모으며,
        제목에 서울·경기·인천이 있는 것만 보여 줍니다. 가격·입찰일·조건은 공고문에서 확인하세요. 나머지 신탁사는 수집하지 않습니다.
      </p>
      {error && <p className="warn">신탁사 공고를 불러오지 못했습니다: {error}</p>}
      {!error && !data && <p className="page-sub">불러오는 중…</p>}
      {data && <TrustNoticesBody data={data} />}
    </div>
  );
}
