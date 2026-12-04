import { useEffect, useState } from 'react';
import { fetchListingZones, type ListingZones } from './api.ts';
import { zoneView } from './zones.ts';
import { Section } from './ui.tsx';

/** 받아 온 정비구역 자료를 그린다(조회 없음 — 테스트용으로 분리). */
export function ZoneBody({ data, address }: { data: ListingZones; address: string }) {
  const view = zoneView(data, address);
  return (
    <>
      {view.state === 'pending' && (
        <p className="muted">
          이 매물의 필지는 아직 조회하지 않았습니다. 정비구역이 아니라는 뜻이 아닙니다. 진행 중인 매물을 매일 저녁
          차례로 국토부 VWorld 토지이용계획에서 조회합니다.
        </p>
      )}
      {view.state === 'unknown' && (
        <p className="warn">정비구역 여부를 확인하지 못했습니다. {view.reason} 정비구역이 아니라는 뜻이 아닙니다.</p>
      )}
      {view.state === 'none' && (
        <p>
          토지이용계획에 <b>정비구역·재정비촉진지구·소규모주택정비 관리지역 등의 지정이 없습니다</b>
          <span className="muted"> ({data.jibun} · {view.checkedOn} 조회)</span>
        </p>
      )}
      {view.state === 'found' && (
        <>
          <p>
            {view.insideAny
              ? <b className="warn">정비사업 관련 구역 안의 필지입니다</b>
              : <b>정비사업 관련 구역에 맞닿은 필지입니다(구역 안은 아님)</b>}
            <span className="muted"> ({data.jibun} · {view.checkedOn} 조회)</span>
          </p>
          <ul className="list">
            {view.zones.map((z) => (
              <li key={z.key}>
                <b>{z.label}</b> · {z.relation}
                <div className="muted">{z.note}</div>
              </li>
            ))}
          </ul>
        </>
      )}
      {(view.state === 'none' || view.state === 'found') && (
        <p className="muted">
          대표 지번 한 필지의 토지이용계획만 본 것입니다. 여러 필지에 걸친 물건, 지정 전 단계(신속통합기획·모아타운 후보지·주민 동의 중),
          최근 지정·해제는 빠질 수 있습니다. 구역 안이라도 분양 자격(권리산정기준일·현금청산)은 따로 확인해야 합니다. 추천·점수 계산에는 쓰지 않습니다.
        </p>
      )}

      {data.projectsCovered ? (
        <>
          <h4>가까운 서울 정비사업장 {view.projects.length}곳</h4>
          {view.projects.length > 0 ? (
            <>
              <div className="table-scroll">
                <table className="mini zone-table">
                  <thead><tr><th>사업장</th><th>사업구분</th><th>진행단계</th><th>대표지번</th><th className="num">거리</th></tr></thead>
                  <tbody>
                    {view.projects.map((p) => (
                      <tr key={`${p.name}|${p.lot}`}>
                        <td>
                          {p.mapUrl ? <a href={p.mapUrl} target="_blank" rel="noopener noreferrer">{p.name}</a> : p.name}
                          {p.sameLot && <span className="casedoc-tag warn">대표지번 일치</span>}
                        </td>
                        <td>{p.kind || '-'}</td>
                        <td>{p.stage}{p.phaseLabel && p.phaseLabel !== p.stage && <span className="muted"> · {p.phaseLabel}</span>}</td>
                        <td>{p.lot}</td>
                        <td className="num">{p.distanceM.toLocaleString()}m</td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
              <p className="muted">
                같은 자치구에서 사업장 대표지번이 {(data.projectRadius / 1000).toLocaleString()}km 안인 곳을 가까운 순으로 5곳까지 보여 줍니다.
                대표지번은 구역 안의 한 필지일 뿐이라, 가깝다고 이 매물이 그 구역에 들어간다는 뜻은 아닙니다. 구역 경계는 사업장 이름을 눌러
                지도에서 확인하세요(지도가 없는 사업장도 있습니다). 진행단계는 서울시 정비사업 정보몽땅
                {data.projectsFetchedAt ? ` ${data.projectsFetchedAt.slice(0, 10)} 기준` : ''}이며 조합이 입력한 값입니다.
              </p>
            </>
          ) : (
            <p className="muted">
              {!data.geocoded
                ? '매물 좌표가 없어 가까운 사업장을 고르지 못했습니다.'
                : data.projectsFetchedAt
                  ? `같은 자치구에서 대표지번이 ${(data.projectRadius / 1000).toLocaleString()}km 안인 사업장이 없습니다(서울시 정비사업 정보몽땅 ${data.projectsFetchedAt.slice(0, 10)} 기준).`
                  : '서울 정비사업장 목록을 아직 받지 않았습니다.'}
            </p>
          )}
        </>
      ) : (
        <p className="muted">
          추진 단계(조합설립·관리처분 등) 자료는 서울만 있습니다. 서울 밖 매물은 구역 지정 여부까지만 보여 주며, 단계는{' '}
          {view.links.some((l) => l.stage) ? '해당 시·군 고시나 아래 정비사업 링크에서 확인하세요.' : '해당 시·군·구 고시에서 확인하세요.'}
        </p>
      )}

      {view.links.length > 0 && (
        <p className="zone-links">
          {view.links.map((l) => <a key={l.url} href={l.url} target="_blank" rel="noopener noreferrer">{l.label} ↗</a>)}
        </p>
      )}
    </>
  );
}

/** 정비구역 — 필지가 정비구역 등에 들어가는지와 가까운 사업장의 추진 단계. 참고 표시이며 추천 계산에 쓰지 않는다. */
export function ZonePanel({ listingId, address }: { listingId: number; address: string }) {
  const [data, setData] = useState<ListingZones | null>(null);
  const [error, setError] = useState('');

  useEffect(() => {
    let alive = true;
    setData(null);
    setError('');
    fetchListingZones(listingId)
      .then((d) => { if (alive) setData(d); })
      .catch((e: unknown) => { if (alive) { setData(null); setError(e instanceof Error ? e.message : String(e)); } });
    return () => { alive = false; };
  }, [listingId]);

  return (
    <Section title="정비구역">
      {error && <p className="muted">정비구역 자료를 불러오지 못했습니다: {error}</p>}
      {!error && !data && <p className="muted">불러오는 중…</p>}
      {data && <ZoneBody data={data} address={address} />}
    </Section>
  );
}
