import { useEffect, useState, type ReactNode } from 'react';
import { ONBID_SELLER_LABEL } from '../../shared/onbid-detail.ts';
import { fetchOnbidDetail, onbidDetailUrl, type OnbidDetailResponse, type OnbidItem } from './api.ts';

const PHOTO_LIMIT = 6;

const won = (n: number | null): string => (n == null ? '-' : `${n.toLocaleString('ko-KR')}원`);
const dash = (s: string | null): string => s ?? '-';
const yesNo = (b: boolean | null): string => (b == null ? '-' : b ? '가능' : '불가');
const price = (r: { minPrice: number | null; minPriceText: string | null }): string => (r.minPrice != null ? won(r.minPrice) : dash(r.minPriceText));
/** 정규화 단계에서 온비드 호스트만 남기지만, 링크·이미지로 쓰기 전에 한 번 더 https 만 받는다. */
const https = (url: string | null): string | null => (url && url.startsWith('https://') ? url : null);

function Table({ head, rows }: { head: string[]; rows: ReactNode[][] }) {
  // 온비드가 늘 비워 주는 칸(배분요구 여부·말소 가능 등)이 있다 — 모든 줄이 빈 열은 그리지 않는다.
  // 전부 빈 표는 열을 그대로 둔다(0열 표를 그리지 않는다).
  const filled = head.map((_, j) => rows.some((r) => r[j] !== '-'));
  const shown = filled.includes(true) ? filled : head.map(() => true);
  return (
    <div className="table-scroll">
      <table className="mini-table onbid-detail-table">
        <thead><tr>{head.map((h, j) => shown[j] && <th key={h}>{h}</th>)}</tr></thead>
        <tbody>{rows.map((r, i) => <tr key={i}>{r.map((c, j) => shown[j] && <td key={j}>{c}</td>)}</tr>)}</tbody>
      </table>
    </div>
  );
}

function Block({ title, children }: { title: string; children: ReactNode }) {
  return <div className="onbid-block"><h4>{title}</h4>{children}</div>;
}

/** 글 칸 — 온비드가 준 줄바꿈을 살린다. 비었으면 그리지 않는다. */
function Text({ label, value }: { label: string; value: string | null }) {
  return value ? <div className="onbid-text"><b>{label}</b><p>{value}</p></div> : null;
}

const TRUST_NOTE = '신탁 공매는 신탁원부와 공고문이 기준입니다. 수탁자 동의 없는 임대차, 점유자 명도, 체납 관리비·공과금, 부가가치세를 매수인이 '
  + '떠안는 조건이 흔하고, 온비드는 신탁 물건의 임대차·권리 목록을 주지 않습니다. 입찰 전 공고문 전문과 신탁원부를 확인하세요.';

/** 받아 둔 상세·입찰정보를 그대로 옮겨 보여 준다. 권리분석·추천을 하지 않는다. */
export function OnbidDetailBody({ it, data }: { it: OnbidItem; data: OnbidDetailResponse }) {
  const { detail: d, bid: b } = data;
  const link = <a href={onbidDetailUrl(it)} target="_blank" rel="noopener noreferrer">온비드에서 보기 ↗</a>;
  const seized = it.seller === 'seizure';
  const { detailFetchedAt: detailAt, bidFetchedAt: bidAt } = data;
  // 보여 주는 자료를 받은 때. 둘의 시각이 다르면 따로 적는다.
  const shownAt = d && b && detailAt !== bidAt
    ? `물건 상세 ${detailAt ?? '-'} · 입찰정보 ${bidAt ?? '-'}`
    : (d ? detailAt : bidAt) ?? '-';
  /** 받지 못한 쪽(part)의 까닭 — 물어봤는데 온비드가 주지 않았는지, 아직 못 물어봤는지. */
  const absent = (part: string, at: string | null): string => `${part}${at ? `는 온비드가 주지 않았습니다(${at} 조회)` : '는 아직 받지 못했습니다'}`;
  const facts: [string, string | null][] = d ? [
    ['지번 주소', d.jibunAddress], ['도로명 주소', d.roadAddress],
    ['입찰 방식', [d.competition, d.bidMethod, d.bidChannel].filter(Boolean).join(' · ') || null],
    ['명도책임', d.evictionBy], ['배분요구 종기', d.claimDeadlineText], ['온비드 최종 수정', d.modifiedAt],
  ] : [];
  const conditions: [string, string | null][] = b ? [
    ['공고명', b.noticeName], ['입찰보증금', b.deposit], ['잔대금 납부기한', b.balanceTerm], ['잔대금 납부방법', b.balanceMethod],
    ['입찰성립기준', b.validity], ['직전 회차 결과', b.previousResult],
    ['자격 제한', b.qualificationLimit], ['지역 제한', b.regionLimit], ['기타 제한', b.otherLimit],
  ] : [];
  const photos = (d?.photos ?? []).flatMap((p) => https(p) ?? []).slice(0, PHOTO_LIMIT);

  return (
    <div className="onbid-detail">
      {it.seller === 'trust' && <p className="onbid-trust-note">{TRUST_NOTE}</p>}
      {!d && !b && (
        <p className="muted">
          {detailAt && bidAt
            ? `온비드가 이 물건의 상세 자료를 주지 않았습니다(${detailAt} 조회). `
            : !detailAt && !bidAt
              ? '아직 상세를 받지 않았습니다. 매일 아침 입찰 마감이 가까운 물건부터 차례로 받습니다. '
              : `${absent('물건 상세', detailAt)}. ${absent('입찰정보', bidAt)}. 다음 아침에 다시 받습니다. `}
          {link}
        </p>
      )}

      {d && (
        <>
          <dl className="onbid-facts">
            {facts.filter(([, v]) => v).map(([k, v]) => <div key={k}><dt>{k}</dt><dd>{v}</dd></div>)}
          </dl>
          {d.areas.length > 0 && (
            <Block title="면적">
              <Table head={['종별(지목)', '면적', '지분', '비고']} rows={d.areas.map((a) => [dash(a.category), dash(a.area), dash(a.share), dash(a.note)])} />
            </Block>
          )}
          {d.appraisals.length > 0 && (
            <Block title="감정평가">
              <Table
                head={['평가기관', '평가일', '평가금액', '평가서']}
                rows={d.appraisals.map((a) => [
                  dash(a.org), dash(a.date), won(a.amount),
                  https(a.url) ? <a href={https(a.url)!} target="_blank" rel="noopener noreferrer">열기 ↗</a> : '-',
                ])}
              />
            </Block>
          )}

          {seized ? (
            <>
              <p className="muted">
                아래 임대차·점유·등기·배분요구는 온비드가 감정평가서와 배분요구서를 바탕으로 올린 기초 자료입니다. 등기부·전입세대 열람 결과와 다를 수 있고,
                목록이 비었다고 해당 권리나 점유자가 없다는 뜻이 아닙니다. 이름은 첫 글자만 보입니다.
              </p>
              <Block title={`임대차 ${d.leases.length}건`}>
                {d.leases.length === 0 ? <p className="muted">온비드에 올라온 임대차 정보가 없습니다.</p> : (
                  <Table
                    head={['구분', '이름', '보증금', '월세', '환산보증금', '전입일', '확정일자']}
                    rows={d.leases.map((l) => [dash(l.kind), dash(l.name), won(l.deposit), won(l.monthlyRent), won(l.convertedDeposit), dash(l.moveInDate), dash(l.fixedDate)])}
                  />
                )}
              </Block>
              <Block title={`점유관계 ${d.occupants.length}건`}>
                {d.occupants.length === 0 ? <p className="muted">온비드에 올라온 점유관계 정보가 없습니다.</p> : (
                  <Table
                    head={['관계', '이름', '보증금', '차임', '계약일', '전입일', '확정일자', '임차 부분']}
                    rows={d.occupants.map((o) => [dash(o.relation), dash(o.name), won(o.deposit), won(o.rent), dash(o.contractDate), dash(o.moveInDate), dash(o.fixedDate), dash(o.part)])}
                  />
                )}
              </Block>
              <Block title={`등기 주요정보 ${d.registry.length}건`}>
                {d.registry.length === 0 ? <p className="muted">온비드에 올라온 등기 주요정보가 없습니다.</p> : (
                  <Table head={['권리', '권리자', '설정일', '설정금액']} rows={d.registry.map((g) => [dash(g.kind), dash(g.holder), dash(g.date), won(g.amount)])} />
                )}
              </Block>
              <Block title={`배분요구 ${d.claims.length}건`}>
                {d.claims.length === 0 ? <p className="muted">온비드에 올라온 배분요구 사항이 없습니다.</p> : (
                  <Table
                    head={['권리', '권리자', '설정일', '설정금액', '배분요구', '요구일', '요구금액', '말소가능(온비드 표기)', '기타']}
                    rows={d.claims.map((c) => [
                      dash(c.kind), dash(c.holder), dash(c.setDate), won(c.setAmount), c.requested == null ? '-' : c.requested ? '요구함' : '안 함',
                      dash(c.requestDate), won(c.requestAmount), dash(c.erasable), dash(c.note),
                    ])}
                  />
                )}
              </Block>
              {d.statements.map((s, i) => (
                <Block key={i} title="공매재산명세">
                  <dl className="onbid-facts">
                    {([['처분청', s.agency], ['공매공고일', s.announcedOn], ['배분요구 종기', s.claimDeadline], ['현황 조사일', s.surveyedOn]] as [string, string | null][])
                      .filter(([, v]) => v).map(([k, v]) => <div key={k}><dt>{k}</dt><dd>{v}</dd></div>)}
                  </dl>
                  <Text label="말소되지 않는 권리" value={s.keptRights} />
                  <Text label="법정지상권" value={s.statutorySuperficies} />
                  <Text label="명세서 유의사항" value={s.cautions} />
                  <Text label="기타" value={s.summary} />
                </Block>
              ))}
            </>
          ) : (
            <p className="muted">임대차·점유관계·등기 주요정보·배분요구 목록은 온비드가 압류재산에만 제공합니다. 이 물건은 공고문에서 확인해야 합니다.</p>
          )}

          <Text label="매각으로 효력을 잃지 않는 권리" value={d.survivingRights} />
          <Text label="매수인 자격" value={d.buyerQualification} />
          <Text label="유의사항" value={d.cautions} />
          <Text label="위치·부근 현황" value={d.location} />
          <Text label="이용 현황" value={d.usage} />
          <Text label="부대조건" value={d.extraTerms} />
          <Text label="기타" value={d.etc} />
        </>
      )}

      {b && (
        <Block title="입찰 조건">
          <dl className="onbid-facts">
            {conditions.filter(([, v]) => v).map(([k, v]) => <div key={k}><dt>{k}</dt><dd>{v}</dd></div>)}
            <div><dt>공동입찰 · 대리입찰</dt><dd>{yesNo(b.jointBid)} · {yesNo(b.proxyBid)}</dd></div>
            <div><dt>전자보증서 · 차순위 신청</dt><dd>{yesNo(b.eGuarantee)} · {yesNo(b.nextRank)}</dd></div>
            <div><dt>같은 물건 2회 이상 입찰</dt><dd>{yesNo(b.multiBid)}</dd></div>
          </dl>
          {b.rounds.length > 0 && (
            <>
              <h5>회차별 일정</h5>
              <Table
                head={['회차', '방법', '입찰 시작', '입찰 마감', '개찰', '최저입찰가', '매각결정', '개찰 장소']}
                rows={b.rounds.map((r) => [dash(r.round), dash(r.channel), dash(r.beginAt), dash(r.endAt), dash(r.openAt), price(r), dash(r.decisionAt), dash(r.place)])}
              />
            </>
          )}
          <h5>이전 회차 결과</h5>
          {b.previous.length === 0 ? <p className="muted">온비드에 올라온 이전 회차 결과가 없습니다.</p> : (
            <Table
              head={['회차', '개찰', '결과', '최저입찰가', '낙찰가·유찰가', '감정가 대비 낙찰가']}
              rows={[...b.previous].sort((x, y) => (x.openedAt ?? '9').localeCompare(y.openedAt ?? '9')).map((p) => [dash(p.round), dash(p.openedAt), dash(p.result), price(p), won(p.price), p.appraisalRatio == null ? '-' : `${p.appraisalRatio}%`])}
            />
          )}
        </Block>
      )}

      {d && d.corrections.length > 0 && (
        <Block title={`정정내역 ${d.corrections.length}건`}>
          <Table head={['정정일', '항목', '변경 전', '변경 후']} rows={d.corrections.map((c) => [dash(c.date), dash(c.item), dash(c.before), dash(c.after)])} />
        </Block>
      )}

      {photos.length > 0 && (
        <div className="onbid-photos">
          {photos.map((p, i) => (
            <a key={p} href={p} target="_blank" rel="noopener noreferrer">
              <img src={p} alt={`물건 사진 ${i + 1}`} loading="lazy" referrerPolicy="no-referrer" />
            </a>
          ))}
        </div>
      )}

      {(d || b) && (
        <p className="tag">
          온비드가 준 내용을 그대로 옮긴 것이며 권리분석이 아닙니다. {ONBID_SELLER_LABEL[it.seller]} · 받은 때 {shownAt}
          {!d && ` · ${absent('물건 상세', detailAt)}`}{!b && ` · ${absent('입찰정보', bidAt)}`}
          {' · '}{link}
        </p>
      )}
    </div>
  );
}

/** 목록 행 아래에 펼치는 상세. 펼칠 때 한 번 불러온다. */
export function OnbidDetailPanel({ it }: { it: OnbidItem }) {
  const [data, setData] = useState<OnbidDetailResponse | null>(null);
  const [error, setError] = useState<string | null>(null);
  useEffect(() => {
    let alive = true;
    fetchOnbidDetail(it)
      .then((res) => { if (alive) { setData(res); setError(null); } })
      .catch((e: unknown) => { if (alive) setError(e instanceof Error ? e.message : String(e)); });
    return () => { alive = false; };
  }, [it.cltr_mng_no, it.pbct_cdtn_no]);

  if (error) return <p className="warn">상세를 불러오지 못했습니다: {error}</p>;
  if (!data) return <p className="page-sub">불러오는 중…</p>;
  return <OnbidDetailBody it={it} data={data} />;
}
