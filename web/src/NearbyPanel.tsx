import { useEffect, useState } from 'react';
import { eok, fetchNearby, type Nearby } from './api.ts';
import { TYPE_LABEL } from './labels.ts';
import { MIN_QUARTILE_CASES, SAME_SITE_M, distanceLabel, summarizeNearby, upcomingExtra } from './nearby.ts';
import { Section } from './ui.tsx';

const RADII = [300, 1000, 3000];
const PERIODS = [6, 12, 24];

const pct0 = (ratio: number): string => `${Math.round(ratio * 100)}%`;

/** 반경 안 경매 예정 사건(배당요구종기 공고). 공급 참고용이며 추천 계산에 쓰지 않는다. */
export function NearbyUpcomingBlock({ data }: { data: Pick<Nearby, 'upcoming' | 'upcomingTotal' | 'upcomingSweptAt'> }) {
  return (
    <>
      <h4>반경 안 경매 예정 {data.upcomingTotal}건</h4>
      {data.upcomingSweptAt == null && (
        <p className="muted">이 법원의 배당요구종기 공고는 아직 수집하지 않았습니다. 예정 사건이 없다는 뜻이 아닙니다.</p>
      )}
      {data.upcoming.length > 0 && (
        <div className="table-scroll">
          <table className="mini nearby-table">
            <thead>
              <tr><th>배당요구종기</th><th>사건 · 소재지</th><th className="num">거리</th><th>개시결정</th></tr>
            </thead>
            <tbody>
              {data.upcoming.map((u) => (
                <tr key={`${u.court} ${u.case_no}`}>
                  <td className="mono">{u.claim_deadline ?? '-'}</td>
                  <td>
                    {u.court} {u.case_no}
                    {u.distance_m <= SAME_SITE_M && <span className="nearby-same">같은 자리</span>}
                    <div>{u.address}{upcomingExtra(u)}</div>
                  </td>
                  <td className="num">{distanceLabel(u.distance_m)}</td>
                  <td className="mono">{u.decided_on ?? '-'}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}
      {data.upcomingTotal > data.upcoming.length && <p className="muted">가까운 순 {data.upcoming.length}건만 표시합니다.</p>}
      {(data.upcomingSweptAt != null || data.upcomingTotal > 0) && (
        <p className="muted">
          경매개시결정이 나서 배당요구종기 공고에 올라온 사건 가운데 아직 매각공고가 없는 것입니다
          {data.upcomingSweptAt ? ` (이 법원 공고 수집 ${data.upcomingSweptAt.slice(0, 10)}, 법원마다 7일에 한 번)` : ''}.
          취하·기각·정지로 매각까지 가지 않을 수 있고, 매각기일은 보통 종기 뒤 몇 달 지나 잡힙니다.
          소재지는 사건의 대표 목적물 1건이며 물건 종류·감정가는 공고에 없습니다. "같은 유형만"과 기간 조건은 이 목록에 적용되지 않습니다.
          수도권 법원 16곳만 수집하고, 주소로 좌표를 못 찾은 사건은 빠집니다.
        </p>
      )}
    </>
  );
}

/** 주변 낙찰 사례 — 반경 안 과거 낙찰가율과 지금 진행 중인 경매 물건(공급). 참고 표시이며 추천 계산에 쓰지 않는다. */
export function NearbyPanel({ listingId, appraisal }: { listingId: number; appraisal: number | null }) {
  const [radius, setRadius] = useState(1000);
  const [months, setMonths] = useState(24);
  const [sameType, setSameType] = useState(true);
  const [data, setData] = useState<Nearby | null>(null);
  const [error, setError] = useState('');

  useEffect(() => {
    let alive = true;
    setError('');
    fetchNearby(listingId, radius, months, sameType)
      .then((d) => { if (alive) setData(d); })
      .catch((e: unknown) => { if (alive) { setData(null); setError(e instanceof Error ? e.message : String(e)); } });
    return () => { alive = false; };
  }, [listingId, radius, months, sameType]);

  const summary = data ? summarizeNearby(data.sold, appraisal) : null;
  // 문구는 응답 기준 — 조건을 바꾼 직후에는 이전 응답이 잠시 남아 있다.
  const typeLabel = data?.sameType ? (TYPE_LABEL[data.propertyType] ?? data.propertyType) : '전체 유형';

  return (
    <Section title="주변 낙찰 사례">
      {(!data || data.geocoded) && <div className="nearby-controls">
        <div className="nearby-radii" role="group" aria-label="반경">
          {RADII.map((r) => (
            <button key={r} type="button" className={r === radius ? 'chip on' : 'chip'} aria-pressed={r === radius} onClick={() => setRadius(r)}>
              {distanceLabel(r)}
            </button>
          ))}
        </div>
        <div className="nearby-radii" role="group" aria-label="기간">
          {PERIODS.map((m) => (
            <button key={m} type="button" className={m === months ? 'chip on' : 'chip'} aria-pressed={m === months} onClick={() => setMonths(m)}>
              {m}개월
            </button>
          ))}
        </div>
        <label className="nearby-check">
          <input type="checkbox" checked={sameType} onChange={(e) => setSameType(e.target.checked)} /> 같은 유형만
        </label>
      </div>}

      {error && <p className="muted">주변 사례를 불러오지 못했습니다: {error}</p>}
      {!error && !data && <p className="muted">불러오는 중…</p>}
      {data && !data.geocoded && <p className="muted">이 매물에 좌표가 없어 주변 사례를 찾지 못했습니다.</p>}

      {data?.geocoded && summary && (
        <>
          <p>
            반경 {distanceLabel(data.radius)} · 최근 {data.months}개월 · {typeLabel} <b>{data.soldTotal}건</b>
            {summary.quartiles && (
              <> · 낙찰가율 중앙 <b>{pct0(summary.quartiles.median)}</b> (25~75%: {pct0(summary.quartiles.p25)}~{pct0(summary.quartiles.p75)})</>
            )}
          </p>
          {summary.implied && (
            <p className="muted">
              이 매물 감정가에 위 낙찰가율을 곱하면 {eok(summary.implied.low)} ~ {eok(summary.implied.high)} (중앙 {eok(summary.implied.mid)}).
              단순 환산값이며 권장 입찰가가 아닙니다 — 이 매물의 권리·인수금액, 면적·층, 감정 시점 차이는 반영하지 않았습니다.
            </p>
          )}
          {data.coverageFrom && (
            <p className="muted">
              낙찰 결과는 수도권 법원 16곳 것만, {data.coverageFrom}부터 넓게 모았습니다. 그 전 기일의 사례는 대부분 빠져 있어, 기간을 길게 잡아도 이 날짜 이후 사례가 중심입니다.
            </p>
          )}
          {data.soldExcluded > 0 && (
            <p className="muted">낙찰가율이 20% 미만·150% 초과이거나 중복·일괄매각으로 의심되는 {data.soldExcluded}건은 뺐습니다.</p>
          )}
          {data.soldTotal > 0 && !summary.quartiles && (
            <p className="muted">사례가 {MIN_QUARTILE_CASES}건 미만이라 범위를 내지 않습니다. 반경을 넓히거나 유형 제한을 풀어 보세요.</p>
          )}
          {data.soldTotal === 0 && <p className="muted">조건에 맞는 낙찰 사례가 없습니다.</p>}
          {data.soldTotal > data.sold.length && (
            <p className="muted">최근 {data.sold.length}건만 표시하며, 낙찰가율도 이 {data.sold.length}건 기준입니다.</p>
          )}

          {data.sold.length > 0 && (
            <div className="table-scroll">
              <table className="mini nearby-table">
                <thead>
                  <tr><th>기일</th><th>사건 · 주소</th><th className="num">거리</th><th className="num">감정가</th><th className="num">낙찰가</th><th className="num">낙찰가율</th><th className="num">유찰</th></tr>
                </thead>
                <tbody>
                  {data.sold.map((s) => (
                    <tr key={s.listing_id}>
                      <td className="mono">{s.sold_on}</td>
                      <td>
                        <a href={`#listing=${s.listing_id}`} target="_blank" rel="noreferrer">{s.case_no}{s.item_no !== '1' ? `(${s.item_no})` : ''}</a>
                        {s.distance_m <= SAME_SITE_M && <span className="nearby-same">같은 자리</span>}
                        <div>{s.address}{!data.sameType ? ` · ${TYPE_LABEL[s.property_type] ?? s.property_type}` : ''}</div>
                      </td>
                      <td className="num">{distanceLabel(s.distance_m)}</td>
                      <td className="num">{eok(s.appraisal_value)}</td>
                      <td className="num">{eok(s.sold_amount)}</td>
                      <td className="num">{pct0(s.sold_amount / s.appraisal_value)}</td>
                      <td className="num">{s.fail_count}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          )}

          <h4>반경 안 진행 중 {data.activeTotal}건</h4>
          {data.active.length > 0 && (
            <div className="table-scroll">
              <table className="mini nearby-table">
                <thead>
                  <tr><th>매각기일</th><th>사건 · 주소</th><th className="num">거리</th><th className="num">최저가</th><th className="num">최저가율</th><th className="num">유찰</th></tr>
                </thead>
                <tbody>
                  {data.active.map((a) => (
                    <tr key={a.listing_id}>
                      <td className="mono">{a.sale_date}</td>
                      <td>
                        <a href={`#listing=${a.listing_id}`} target="_blank" rel="noreferrer">{a.case_no}{a.item_no !== '1' ? `(${a.item_no})` : ''}</a>
                        {a.distance_m <= SAME_SITE_M && <span className="nearby-same">같은 자리</span>}
                        <div>{a.address}{!data.sameType ? ` · ${TYPE_LABEL[a.property_type] ?? a.property_type}` : ''}</div>
                      </td>
                      <td className="num">{distanceLabel(a.distance_m)}</td>
                      <td className="num">{eok(a.min_bid_price)}</td>
                      <td className="num">{a.min_bid_price != null && a.appraisal_value ? pct0(a.min_bid_price / a.appraisal_value) : '-'}</td>
                      <td className="num">{a.fail_count ?? '-'}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          )}
          {data.activeTotal > data.active.length && <p className="muted">가까운 순 {data.active.length}건만 표시합니다.</p>}
          <NearbyUpcomingBlock data={data} />
          <p className="muted">법원이 준 물건 좌표를 먼저 쓰고, 없는 매물은 주소로 찾은 좌표를 씁니다(주소 좌표는 실제 위치와 어긋날 수 있습니다). 온비드 공매 물건은 좌표가 없어 포함하지 않습니다. "같은 자리"는 같은 건물·번지를 뜻하며 같은 호수가 아닐 수 있습니다. 응찰자 수는 법원 자료에 없어 표시하지 않습니다.</p>
        </>
      )}
    </Section>
  );
}
