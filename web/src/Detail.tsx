import { useState, useEffect, useRef } from 'react';
import { eok, won, pct, type DecisionEvent, type ListingItem, type RightsObj, type LocationObj } from './api.ts';
import { RISK, TYPE_LABEL, KIND_LABEL, AMENITY_LABEL } from './labels.ts';
import { resolveRound } from './listing-utils.ts';
import { Section } from './ui.tsx';
import {
  EvictionBlock, IncomeBlock, PhotoInspectionBlock,
  ProfitBlock, ReportBlock, ValuationBlock, FieldVisitChecklist,
} from './detail-blocks.tsx';
import { AnalystPanel } from './AnalystDrawer.tsx';
import { CostCalculator, LoanEstimate } from './CostCalculator.tsx';
import { PostWinPanel } from './PostWinPanel.tsx';
import { NearbyPanel } from './NearbyPanel.tsx';
import { DistributionPanel } from './DistributionPanel.tsx';
import { CaseDocsPanel } from './CaseDocsPanel.tsx';
import { ZonePanel } from './ZonePanel.tsx';
import { PrecisionVerdict } from './PrecisionVerdict.tsx';
import { DecisionActions } from './DecisionActions.tsx';
import { canShowBid, shouldShowLegacyBid } from './precision.ts';
import { shouldIgnoreDrawerShortcut } from './detail-keyboard.ts';
import { drawerFocusTrapDecision } from './drawer-focus.ts';
import { buildNavigationLinks } from './navigation.ts';
import { MarketLinks } from './MarketLinks.tsx';
import { prefersReducedMotion } from './motion.tsx';
const CONF: Record<string, string> = { high: '높음', medium: '보통', low: '낮음' };
const DRAWER_FOCUSABLE_SELECTOR = 'a[href], button, input, select, textarea, [contenteditable], [tabindex]:not([tabindex="-1"])';

function visibleFocusableControls(drawer: HTMLElement): HTMLElement[] {
  return Array.from(drawer.querySelectorAll<HTMLElement>(DRAWER_FOCUSABLE_SELECTOR)).filter((control) => {
    if (control.matches(':disabled') || control.closest('[aria-hidden="true"], [inert]')) return false;
    const style = window.getComputedStyle(control);
    return style.display !== 'none' && style.visibility !== 'hidden' && control.getClientRects().length > 0;
  });
}

/** 매물 상세 드로어 — 권리/입지/취득비용·현장모드·키보드 내비게이션(←/→/o/c/f/Esc). */
export function Detail({ row, onClose, onFav, loading, closing, onPrev, onNext, position, onDecisionSaved }: {
  row: ListingItem; onClose: () => void; onFav: () => void;
  loading?: boolean; closing?: boolean; onPrev?: () => void; onNext?: () => void; position?: string;
  onDecisionSaved: (event: DecisionEvent) => void;
}) {
  const rights: RightsObj | null = row.rights;
  const loc: LocationObj | null = row.location;
  const risk = RISK[rights?.risk_grade ?? ''] ?? { label: '-', cls: '' };

  const [copied, setCopied] = useState(false);
  const [fieldMode, setFieldMode] = useState(false);
  const drawerRef = useRef<HTMLElement>(null);
  const priorFocusRef = useRef<HTMLElement | null>(null);
  const fieldwork = loc?.report?.fieldwork;
  const courtCheckUrl = row.court_check_url ?? (row.source === 'courtauction' ? row.source_url : null) ?? 'https://www.courtauction.go.kr/pgj/index.on';
  const deonakchalCheckUrl = row.deonakchal_check_url ?? (row.source === 'deonakchal' ? row.source_url : null) ?? 'https://www.xn--b20bu5cuwtpue8ui.com/auction/list.html';
  const itemHint = row.item_no && row.item_no !== '1' ? ` · 물건 ${row.item_no}` : '';
  useEffect(() => { setFieldMode(false); }, [row.case_no]); // 매물 바뀌면 현장모드 해제
  useEffect(() => {
    priorFocusRef.current = document.activeElement instanceof HTMLElement ? document.activeElement : null;
    return () => { priorFocusRef.current?.focus(); };
  }, []);
  const shownIdRef = useRef(row.id);
  useEffect(() => {
    const drawer = drawerRef.current;
    if (drawer && !drawer.contains(document.activeElement)) drawer.focus();
    // 이전·다음 매물로 넘어갈 때 본문만 살짝 올라오며 바뀐다(첫 열림은 드로어 슬라이드가 담당).
    if (!drawer || shownIdRef.current === row.id) return;
    shownIdRef.current = row.id;
    if (prefersReducedMotion()) return;
    for (const el of Array.from(drawer.children)) {
      if (el.classList.contains('drawer-topbar')) continue;
      el.animate(
        [{ opacity: 0, transform: 'translateY(8px)' }, { opacity: 1, transform: 'none' }],
        { duration: 260, easing: 'cubic-bezier(.2, .8, .2, 1)' },
      );
    }
  }, [row.id]);
  const copyCase = () => {
    navigator.clipboard.writeText(row.case_no).then(() => {
      setCopied(true);
      setTimeout(() => setCopied(false), 1800);
    }).catch(() => {});
  };

  useEffect(() => {
    const h = (e: KeyboardEvent) => {
      if (e.key === 'Tab') {
        const drawer = drawerRef.current;
        if (!drawer) return;
        const controls = visibleFocusableControls(drawer);
        const activeElement = document.activeElement instanceof HTMLElement ? document.activeElement : null;
        const decision = drawerFocusTrapDecision({
          focusableCount: controls.length,
          activeIndex: activeElement ? controls.indexOf(activeElement) : -1,
          focusInsideDrawer: activeElement ? drawer.contains(activeElement) : false,
          shiftKey: e.shiftKey,
        });
        if (decision.kind === 'none') return;
        e.preventDefault();
        if (decision.kind === 'container') drawer.focus();
        else controls[decision.index]?.focus();
        return;
      }
      if (e.key === 'Escape') onClose();
      if (e.key === 'ArrowLeft' && onPrev && !shouldIgnoreDrawerShortcut(e.target)) { e.preventDefault(); onPrev(); }
      if (e.key === 'ArrowRight' && onNext && !shouldIgnoreDrawerShortcut(e.target)) { e.preventDefault(); onNext(); }
      if (e.key === 'o' && courtCheckUrl && !shouldIgnoreDrawerShortcut(e.target)) {
        e.preventDefault();
        window.open(courtCheckUrl, '_blank', 'noopener,noreferrer');
      }
      if (e.key === 'd' && deonakchalCheckUrl && !shouldIgnoreDrawerShortcut(e.target)) {
        e.preventDefault();
        window.open(deonakchalCheckUrl, '_blank', 'noopener,noreferrer');
      }
      if (e.key === 'c' && !e.metaKey && !e.ctrlKey && !shouldIgnoreDrawerShortcut(e.target)) {
        e.preventDefault();
        copyCase();
      }
      if (e.key === 'f' && !e.metaKey && !e.ctrlKey && !shouldIgnoreDrawerShortcut(e.target)) {
        e.preventDefault();
        onFav();
      }
    };
    document.addEventListener('keydown', h);
    return () => document.removeEventListener('keydown', h);
  }, [onClose, onPrev, onNext, courtCheckUrl, deonakchalCheckUrl, row.case_no, onFav]);

  const detailRounds = loc?.sale_rounds ?? [];
  const detailResolvedRound = resolveRound(detailRounds, row.sale_date, row.fail_count);
  const currentRound = detailResolvedRound?.n ?? null;
  const showLegacyBid = !loading && shouldShowLegacyBid(row.precision);

  return (
    <div className={`drawer-bg${closing ? ' is-closing' : ''}`} onClick={onClose}>
      <aside ref={drawerRef} className={`drawer${fieldMode ? ' drawer-fieldmode' : ''}`} role="dialog" aria-modal="true" aria-labelledby="detail-dialog-title" tabIndex={-1} onClick={(e) => e.stopPropagation()}>
        <div className="drawer-topbar">
          <div className="drawer-nav">
            <button className="nav-btn" disabled={!onPrev} onClick={onPrev} title="이전 (←)" aria-label="이전 매물">‹</button>
            {position && <span className="nav-pos">{position}</span>}
            <button className="nav-btn" disabled={!onNext} onClick={onNext} title="다음 (→)" aria-label="다음 매물">›</button>
          </div>
          {fieldwork && (
            <button className={`fieldmode-btn${fieldMode ? ' on' : ''}`} onClick={() => setFieldMode((v) => !v)} title="현장에서 체크리스트만 크게 보기">
              {fieldMode ? '분석 보기' : '현장 모드'}
            </button>
          )}
          <button className="close" onClick={onClose} aria-label="상세 닫기">✕</button>
        </div>

        {fieldMode && fieldwork && (
          <div className="fieldmode">
            <h2><button type="button" className="star" onClick={onFav} aria-label="관심 매물 토글">{row.is_favorite ? '★' : '☆'}</button> {row.case_no}</h2>
            <p className="addr">{row.address} · {TYPE_LABEL[row.property_type]}</p>
            {(() => {
              const nav = buildNavigationLinks(row.address, row.lat, row.lng);
              return (
                <div className="nav-links">
                  <a href={nav.tmap} className="nav-btn">티맵 길안내</a>
                  <a href={nav.kakao} target="_blank" rel="noopener noreferrer" className="nav-btn">카카오맵</a>
                  <a href={nav.naver} target="_blank" rel="noopener noreferrer" className="nav-btn">네이버지도</a>
                </div>
              );
            })()}
            <div className="srclinks">
              <p className="srclink"><a href={courtCheckUrl} target="_blank" rel="noopener noreferrer">법원경매에서 확인{itemHint}</a></p>
              <p className="srclink"><a href={deonakchalCheckUrl} target="_blank" rel="noopener noreferrer">더낙찰에서 확인{itemHint}</a></p>
            </div>
            <FieldVisitChecklist listingId={row.id} items={fieldwork.fieldChecklist} big />
          </div>
        )}
        {loading && <p className="detail-loading">상세 분석 불러오는 중…</p>}
        <h2 id="detail-dialog-title">
          <button type="button" className="star" onClick={onFav} title="관심 (단축키: f)" aria-label="관심 매물 토글">{row.is_favorite ? '★' : '☆'}</button>{' '}
          {row.case_no}{' '}
          <button className="copy-btn" onClick={copyCase} title="사건번호 복사 (단축키: c)">{copied ? '복사됨' : '복사'}</button>{' '}
          <span className={`badge ${risk.cls}`}>{risk.label}</span>
        </h2>
        <p className="addr">{row.address} · {TYPE_LABEL[row.property_type]} · {row.court}</p>
        <PrecisionVerdict precision={row.precision} />
        <DecisionActions key={row.id} listingId={row.id} onSaved={onDecisionSaved} />
        <div className="srclinks">
          <p className="srclink"><a href={courtCheckUrl} target="_blank" rel="noopener noreferrer" title="사건번호를 복사한 뒤 법원경매정보에서 검색">법원경매에서 확인{itemHint}</a> <span className="key-hint" title="단축키">o</span></p>
          <p className="srclink"><a href={deonakchalCheckUrl} target="_blank" rel="noopener noreferrer">더낙찰에서 확인{itemHint}</a> <span className="key-hint" title="단축키">d</span></p>
        </div>
        <MarketLinks key={`market-${row.id}`} address={row.address} propertyType={row.property_type} lat={row.lat} lng={row.lng} />
        {row.source === 'courtauction' && (
          (!loc?.report?.headline?.startsWith('[데이터 불완전]') && (rights?.malso_basis || (rights?.classified && rights.classified.length > 0))) ? (
            <div className="court-notice court-notice-soft" role="note">
              <strong>법원 매각물건명세서 기반</strong> 최선순위설정·비고로 권리분석했습니다. 등기부 원본·임차인 상세는 입찰 전 <a href="https://www.courtauction.go.kr" target="_blank" rel="noopener noreferrer">법원경매정보</a>에서 직접 확인 권장.
            </div>
          ) : (
            <div className="court-notice" role="alert">
              <strong>권리분석 보류</strong> {loc?.report?.rightsSummary && loc.report.headline?.startsWith('[데이터 불완전]')
                ? loc.report.rightsSummary
                : '매각물건명세서에서 말소기준(최선순위설정)을 확인하지 못했습니다.'} 입찰 전 반드시 <a href="https://www.courtauction.go.kr" target="_blank" rel="noopener noreferrer">법원경매정보</a>에서 직접 확인하세요.
            </div>
          )
        )}
        {loc?.photos && loc.photos.length > 0 ? (
          <div className="gallery">
            {loc.photos.map((src, i) => (
              <a key={i} href={src} target="_blank" rel="noopener noreferrer" className="gphoto">
                <img src={src} loading="lazy" alt={`매물 사진 ${i + 1}`} />
              </a>
            ))}
          </div>
        ) : (
          <div className="no-photos-hint">
            등록된 사진이 없습니다. <a href={courtCheckUrl} target="_blank" rel="noopener noreferrer">법원경매 원본 페이지</a>에서 사진을 확인하세요.
          </div>
        )}

        <div className="kv">
          <div><span>감정가</span><b>{eok(row.appraisal_value)}</b></div>
          {showLegacyBid && <div><span>일반 최저매각가 <small className="muted">(정밀 추천 아님)</small></span><b>{eok(row.min_bid_price)}</b></div>}
          {row.area_m2 != null && <div><span>전용면적</span><b>{row.area_m2.toFixed(2)}㎡{` (${(row.area_m2 / 3.3058).toFixed(1)}평)`}</b></div>}
          <div><span>매각기일</span><b>{row.sale_date ?? '-'}</b></div>
          {(row.inq_cnt != null || row.interest_cnt != null) && (
            <div><span title="법원경매 조회수·관심물건 등록수 — 낮을수록 저경쟁(남들이 덜 본 매물)">경쟁(조회·관심)</span><b>{row.inq_cnt ?? '?'} · {row.interest_cnt ?? 0}</b></div>
          )}
          {currentRound != null && (
            <div><span>현재 차수</span><b className={currentRound > 1 ? 'danger' : ''} title={detailResolvedRound?.est ? '분석 후 재매각기일 갱신 — 차수 추정값' : ''}>{currentRound}차{detailResolvedRound?.est ? '+' : ''}{currentRound > 1 ? ` · 유찰 ${currentRound - 1}회${detailResolvedRound?.est ? '~' : ''}` : ''}</b></div>
          )}
          <div><span>추정시세</span><b>{loc?.market_price == null ? <span className="muted">미확보 — 안전마진 산정 불가</span> : <>{eok(loc.market_price)}{loc.market_confidence ? ` · 신뢰도 ${CONF[loc.market_confidence]}` : ''}</>}</b></div>
          {showLegacyBid && <div><span>일반 예상낙찰가 <small className="muted">(정밀 추천 아님)</small></span><b>{eok(loc?.expected_bid_price)}</b></div>}
          {showLegacyBid && row.ml_calibration?.reference_bid_price != null && (
            <div><span title="지역×종류 과거 낙찰 중앙값 기반 — 운영 반영 전 참고용">일반 ML 참고 보정가 <small className="muted">(정밀 추천 아님)</small></span><b>{eok(row.ml_calibration.reference_bid_price)} <small className="muted">({row.ml_calibration.region} · n={row.ml_calibration.sample_size})</small></b></div>
          )}
          <div><span>안전마진(최저가)</span><b>{pct(loc?.safety_margin)}</b></div>
          <div><span title="시세 − 총취득비용(취득세·명도비·채권·인수 포함)">진짜 안전마진</span><b className={(loc?.acquisition_cost?.trueSafetyMargin ?? 0) < 0 ? 'danger' : ''}>{pct(loc?.acquisition_cost?.trueSafetyMargin)}</b></div>
          <div><span>총 인수금액</span><b className={rights?.assumed_amount ? 'danger' : ''}>{won(rights?.assumed_amount ?? 0)}</b></div>
          {showLegacyBid && <div><span>일반 최대안전입찰가 <small className="muted">(정밀 추천 아님)</small></span><b>{won(rights?.max_safe_bid)}</b></div>}
        </div>

        {/* 목록(slim) report에는 checklist/fieldwork가 없음 → 풀 상세 로드 후에만 렌더(빈 드로어 크래시 방지) */}
        {loc?.report && Array.isArray(loc.report.checklist) && <ReportBlock report={loc.report} listingId={row.id} />}
        {loc?.report?.valuation && <ValuationBlock val={loc.report.valuation} />}
        {loc?.report?.profitAnalysis && <ProfitBlock profit={loc.report.profitAnalysis} />}
        {loc?.report?.photoInspection && <PhotoInspectionBlock photo={loc.report.photoInspection} />}
        <AnalystPanel key={`analyst-${row.id}`} listingId={row.id} caseNo={row.case_no} defaultBid={row.precision?.recommended_bid ?? loc?.expected_bid_price ?? row.min_bid_price} />

        <Section title="권리분석">
          <p className="muted">말소기준권리: {rights?.malso_basis?.note ?? '-'}</p>
          {rights?.assumed_breakdown && rights.assumed_breakdown.length > 0 && (
            <ul className="list">
              {rights.assumed_breakdown.map((b, i) => (
                <li key={i}><b className="danger">{won(b.amount)}</b> — {b.label}: {b.reason}</li>
              ))}
            </ul>
          )}
          {rights?.classified && (
            <table className="mini">
              <thead><tr><th>권리</th><th>접수일</th><th>처리</th><th>근거</th></tr></thead>
              <tbody>
                {rights.classified.map((c, i) => (
                  <tr key={i}>
                    <td>{KIND_LABEL[c.entry.kind] ?? c.entry.kind}</td><td className="mono">{c.entry.receiptDate}</td>
                    <td>{c.disposition === 'assumed' ? <span className="danger">인수</span> : '소멸'}</td>
                    <td className="muted">{c.reason}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          )}
          {rights?.tenants && rights.tenants.length > 0 && (
            <div className="tenants">
              <h4>임차인</h4>
              {rights.tenants.map((t, i) => (
                <div key={i} className="tenant">
                  {t.tenant.name ?? '임차인'} · 보증금 {won(t.tenant.deposit)} ·
                  {t.hasOpposition ? <span className="danger"> 대항력 있음</span> : ' 대항력 없음'}
                  {t.isSmallTenant ? ' · 소액임차인' : ''}
                </div>
              ))}
            </div>
          )}
          {rights?.red_flags && rights.red_flags.length > 0 && (
            <div className="flags">
              {rights.red_flags.map((f, i) => <span key={i} className={`flag flag-${f.severity}`}>{f.message}</span>)}
            </div>
          )}
          {rights?.warnings && rights.warnings.length > 0 && (
            <ul className="warns">{rights.warnings.map((w, i) => <li key={i}>{w}</li>)}</ul>
          )}
        </Section>
        <DistributionPanel key={`dist-${row.id}`} row={row} />
        <CaseDocsPanel
          key={`docs-${row.id}`} listingId={row.id}
          hasLienFlag={rights?.red_flags?.some((f) => f.kind === 'yuchigwon') ?? false}
          tenantCount={rights?.tenants?.length ?? null}
        />

        {showLegacyBid && loc?.acquisition_cost?.bidPrice && <div><p className="muted">일반 취득비용 계산기 (정밀 추천 아님)</p><CostCalculator row={row} loc={loc} /></div>}
        {row.precision && canShowBid(row.precision) && row.precision.recommended_bid != null && (
          <Section title="경락잔금대출 · 권장 입찰가 기준">
            <LoanEstimate row={row} market={loc?.market_price ?? null} bid={row.precision.recommended_bid}
              cashBase={row.precision.recommended_bid} cashLabel="낙찰가 중 자기자금" cashNote="권장 입찰가 − 대출, 취득세·명도비 별도" />
          </Section>
        )}
        <PostWinPanel key={`postwin-${row.id}`} row={row} market={loc?.market_price ?? null} />
        {loc?.income && <IncomeBlock income={loc.income} />}
        {loc?.eviction && <EvictionBlock ev={loc.eviction} />}

        <ZonePanel key={`zones-${row.id}`} listingId={row.id} address={row.address} />
        {loc?.land_use_flags && loc.land_use_flags.length > 0 && (
          <Section title="토지이용 규제 · 이슈">
            <div className="flags">
              {loc.land_use_flags.map((f, i) => (
                <span key={i} className={`flag flag-luf-${f.kind}`} title={f.impact}>
                  {f.label}
                </span>
              ))}
            </div>
            <ul className="warns">
              {loc.land_use_flags.filter((f) => f.kind !== 'info' && f.impact).map((f, i) => (
                <li key={i}><b>{f.label}</b>: {f.impact}</li>
              ))}
            </ul>
          </Section>
        )}

        <NearbyPanel key={`nearby-${row.id}`} listingId={row.id} appraisal={row.appraisal_value} />

        <Section title="입지분석">
          {loc?.comp_basis && <p className="muted">시세 비교군: {loc.comp_basis}</p>}
          <div className="kv">
            <div><span>최근접역</span><b>{loc?.transit?.nearestStation ?? '-'}{loc?.transit?.walkMinutes ? ` (도보 ${loc.transit.walkMinutes}분)` : ''}</b></div>
            <div><span>학교/학원</span><b>{loc?.schools?.schoolCount ?? '-'} / {loc?.schools?.academyCount ?? '-'}</b></div>
          </div>
          {loc?.transit?.stations && loc.transit.stations.length > 0 && (
            <div className="amen">{loc.transit.stations.map((s, i) => <span key={i}>{s.line} {s.station} {s.distanceM}m</span>)}</div>
          )}
          {loc?.building && (
            <p className="muted">
              건물: {loc.building.mainUse ?? ''} {loc.building.households ? `${loc.building.households}세대` : loc.building.units ? `${loc.building.units}호` : ''}
              {loc.building.approvalDate ? ` · 사용승인 ${loc.building.approvalDate}` : ''}
              {loc.building.floorsAbove ? ` · 지상${loc.building.floorsAbove}/지하${loc.building.floorsBelow ?? 0}층` : ''}
              {loc.building.far ? ` · 용적률 ${loc.building.far}%` : ''}
            </p>
          )}
          {loc?.site_comps && loc.site_comps.length > 0 && (
            <>
              <h4>동일건물 실거래 (사이트)</h4>
              <table className="mini">
                <thead><tr><th>계약월</th><th>전용</th><th>층</th><th className="num">거래가</th></tr></thead>
                <tbody>
                  {loc.site_comps.slice(0, 8).map((c, i) => (
                    <tr key={i}><td className="mono">{c.dealYm}</td><td>{c.areaM2}㎡{c.pyeong ? `(${c.pyeong}평)` : ''}</td><td>{c.floor ?? '-'}</td><td className="num">{(c.dealManwon / 10000).toFixed(2)}억</td></tr>
                  ))}
                </tbody>
              </table>
            </>
          )}
        {showLegacyBid && loc?.sale_rounds && loc.sale_rounds.length > 0 && (
            <>
              <h4>일반 매각기일 차수 (정밀 추천 아님)</h4>
              <div className="amen">{loc.sale_rounds.map((s, i) => <span key={i} className={i === 0 ? 'flag-high' : ''}>{s.round}차 {s.date} {eok(s.minPrice)}{s.ratioPct ? ` (${s.ratioPct}%↓)` : ''}</span>)}</div>
            </>
          )}
          {showLegacyBid && loc?.expected_bid_basis && <p className="muted">일반 예상낙찰가 근거 (정밀 추천 아님): {loc.expected_bid_basis}</p>}
          {loc?.amenities && (
            <div className="amen">{Object.entries(loc.amenities).map(([k, v]) => <span key={k}>{AMENITY_LABEL[k] ?? k} {v}</span>)}</div>
          )}
          {loc?.dev_signals && loc.dev_signals.length > 0 && (
            <div className="amen">{loc.dev_signals.map((s, i) => <span key={i}>{s}</span>)}</div>
          )}
          {loc?.admin_offices && Object.keys(loc.admin_offices).length > 0 && (
            <p className="muted">관할: {Object.entries(loc.admin_offices).map(([k, v]) => `${k} ${v}`).join(' · ')}</p>
          )}
        </Section>
        <div className="drawer-shortcuts">
          <span title="이전 매물">← 이전</span>
          <span title="다음 매물">→ 다음</span>
          <span title="관심 토글">f 관심</span>
          <span title="원본 페이지 열기">o 원본</span>
          <span title="사건번호 복사">c 복사</span>
          <span title="닫기">Esc 닫기</span>
        </div>
      </aside>
    </div>
  );
}
