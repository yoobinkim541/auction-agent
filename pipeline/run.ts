/**
 * 분석 오케스트레이터.
 *   npm run analyze              # 미분석 매물에 대해 권리분석→입지분석→점수화 실행
 *   npm run analyze -- --verify  # 권리분석에 Claude 2차 검증 추가(ANTHROPIC_API_KEY 필요)
 *
 * 파이프라인: 매물 로드 → (등기/임차인 문서로) RightsInput 구성 → analyzeRights
 *   → analyzeLocation(실거래가/POI) → maxSafeBid 산정 → scoreListing → 저장.
 */
import 'dotenv/config';
import { pathToFileURL } from 'node:url';
import {
  activeListingPhotoUrls,
  fetchListingsForAnalysis, fetchListingDocs, type ListingRow, query,
  fetchDeonakTenants, fetchListingsByIds,
  fetchLatestAvmEstimate, fetchMlGoodProbability, fetchDefaultInvestorProfile,
} from '../shared/db.ts';
import type {
  Listing, RightsInput, RegistryEntry, Tenant, SiteMetrics,
  InvestorProfile, StructuredIcMemo, PhotoInspection,
} from '../shared/types.ts';
import { analyzeRights, solveBidAwareMaxSafeBid } from './rights/engine.ts';
import { analyzeLocation, resolveLocality } from './location/index.ts';
import { buildValuationBreakdown } from './location/valuation.ts';
import { enrichListingRecords, mergeBuilding } from './location/public-records.ts';
import { scoreListing, maxSafeBid, DEFAULT_SCORE_CONFIG } from './select/score.ts';
import {
  computeAcquisitionCost, expectedBid, marketFromSiteComps,
  classifyLandUseFlags, decideBidForCost, acquisitionTaxRate,
} from './cost/acquisition.ts';
import { analyzeProfitAndBids, DEFAULT_INVESTOR_PROFILE } from './cost/profit-engine.ts';
import { loadSaleRatioTable } from './cost/sale-ratio-table.ts';
import { buildReport } from './report/build.ts';
import { detectDataGap, DATA_GAP_TEXT } from './report/data-gap.ts';
import { bandLine, compsStats, fetchCompsWithFallback, regionKey, recentSalesLines, winRateGuide, type CompSale } from './predict/comps.ts';
import { attachGlossary } from './report/glossary.ts';
import { assessLegalRisk } from './legal/risk.ts';
import { fetchRentDeals, estimateRent, estimateRentFromSalePrice, type RentEstimate } from './income/rent.ts';
import { analyzeIncome } from './income/yield.ts';
import { analyzeEviction } from './eviction/index.ts';
import { parseKoreanDate, extractLabeledKoreanMoney } from '../crawler/normalize.ts';
import { cacheListingPhotos } from '../shared/listing-photos.ts';
import { claudeCliAvailable } from '../shared/claude-cli.ts';
import { persistPrecisionStages } from './precision/persist.ts';

const num = (v: string | number | null): number => (v == null ? 0 : typeof v === 'number' ? v : parseFloat(v));

/** 시세 대비 현 최저가 안전마진(소수 5자리). 최저가 ≤0이면 null(호출부에서 기존값 유지). */
const marginVsMinBid = (price: number, minBid: number): number | null =>
  minBid > 0 ? Math.round(((price - minBid) / price) * 1e5) / 1e5 : null;

/**
 * 매각물건명세서 비고 노트에서 임차인 정보 추출.
 * 임차권등기 유형의 임차인은 구조화 테이블(임차인현황) 대신 "매각효력"·"인수권리" 등
 * 제목이 다른 자연어 문장(비고란 표기가 사건마다 다름)에 보증금·전입일·확정일이
 * 기재되는 경우가 많음. 이를 보완 파싱하여 엔진에 전달한다.
 * — 출처 표기(raw 필드)로 구분, 크롤러 파싱 결과가 있으면 이 함수는 호출되지 않음.
 * 오탐 방지는 "대항할 수 있는" + 보증금/전입일 중 최소 하나(하단)로 충분해 제목 단어를
 * 요구하지 않는다(제목 요구 시 실제 표기 다양성 때문에 대다수를 놓침).
 */
// 비고란 날짜는 '2020.9.25.' · '2020. 4. 24.' · '전입일자: 2022.12.01.' 처럼 띄어쓰기·콜론이 섞인다.
const NOTE_DATE = String.raw`\d{4}\s*[.년-]\s*\d{1,2}\s*[.월-]\s*\d{1,2}`;
const NOTE_MOVE_IN_RE = new RegExp(String.raw`(?:전입일자|전입일|주민등록일자)\s*:?\s*(${NOTE_DATE})`);
const NOTE_FIXED_DATE_RE = new RegExp(String.raw`확정일자\s*:?\s*(?:\(\s*1차\s*\))?\s*(${NOTE_DATE})`);
// 보증금 상한(1,000억). 넘으면 원문 오기('260,000,000만원')·숫자 결합으로 보고 파싱 실패 처리한다.
const MAX_TENANT_DEPOSIT = 100_000_000_000;

export function extractTenantsFromNotes(notes: string[]): Tenant[] {
  const tenants: Tenant[] = [];
  for (const note of notes) {
    if (!/대항할\s*수\s*있는/.test(note)) continue;
    // 단일 메모에 복수 임차인이 기재될 수 있으므로 블록 단위로 분리
    // "매수인에게 대항할 수 있는 ..." 또는 "대항할 수 있는 임차인이 있음 ..."
    const blocks = note.split(/(?=매수인에게\s*대항할|대항할\s*수\s*있는\s*임차인)/);
    for (const block of blocks) {
      if (!/대항할\s*수\s*있는/.test(block)) continue;
      const deposit = extractLabeledKoreanMoney(block, '(?:임차보증금|임대차보증금)', ['전입일자', '전입일', '주민등록일자', '확정일자', '배당요구', '점유']);
      const explicitNoDeposit = /(?:임차보증금|임대차보증금)\s*(?:금\s*)?(?:없음|해당\s*없음|0\s*원?)/.test(block);
      const moveInM = block.match(NOTE_MOVE_IN_RE);
      const fixedM = block.match(NOTE_FIXED_DATE_RE);
      if (deposit == null && !moveInM) continue; // 최소 하나 이상의 정량 정보 필요
      tenants.push({
        moveInDate: moveInM ? parseKoreanDate(moveInM[1]) : undefined,
        occupancyDate: moveInM ? parseKoreanDate(moveInM[1]) : undefined,
        fixedDate: fixedM ? parseKoreanDate(fixedM[1]) : undefined,
        deposit: deposit ?? 0,
        depositParseFailed: deposit == null && !explicitNoDeposit,
        demandedDistribution: false, // 임차권등기는 별도 배당요구 없이 우선변제
        occupied: true,
        hasLeaseRegistration: /임차권\s*등기/.test(block) || undefined,
        raw: `(매각효력노트추출) ${block.slice(0, 300)}`,
      });
    }
  }
  return tenants;
}

function rowToListing(r: ListingRow): Listing {
  return {
    caseNo: r.case_no,
    itemNo: r.item_no ?? '1',
    court: r.court,
    address: r.address,
    roadAddress: r.road_address ?? undefined,
    lat: r.lat ?? undefined,
    lng: r.lng ?? undefined,
    propertyType: r.property_type,
    appraisalValue: num(r.appraisal_value),
    minBidPrice: num(r.min_bid_price),
    failCount: r.fail_count ?? 0,
    saleDate: r.sale_date ?? undefined,
    demandDeadline: r.demand_deadline ?? undefined,
    areaM2: r.area_m2 != null ? num(r.area_m2) : undefined,
    isCollectiveBuilding: r.is_collective_building ?? false,
    lotNo: r.lot_no ?? undefined,
    buildingName: r.building_name ?? undefined,
    legalDong: r.legal_dong ?? undefined,
    source: r.source,
    sourceUrl: r.source_url ?? undefined,
    crawledAt: r.crawled_at instanceof Date ? r.crawled_at.toISOString() : r.crawled_at,
  };
}

/** 등기/임차인 문서(parsed_json)로 RightsInput을 구성. 없으면 빈 입력(엔진이 경고). */
async function buildRightsInput(listingId: number, listing: Listing): Promise<{ input: RightsInput; siteAssumed: number | null; appraisalHighlights: string[]; siteMetrics: SiteMetrics; gongPrice?: number; scanNotes: string[]; appraisalText: string; documents: unknown[]; docsFetchedAt?: Date }> {
  const data = await fetchListingDocs(listingId);

  let registry: RegistryEntry[] = [];
  let landRegistry: RegistryEntry[] | undefined;
  let tenants: Tenant[] = [];
  let statementSeniorDate: string | undefined;
  let siteAssumed: number | null = null;
  let appraisalHighlights: string[] = [];
  let siteMetrics: SiteMetrics = {};
  let gongPrice: number | undefined;
  let appraisalText = '';
  const notes: string[] = [];
  // 명세서 계열 문서를 마지막으로 받은 시각 — 사진 보강은 site_metrics만 갈아끼우므로 그 시각은 세지 않는다.
  let statementFetchedMs: number | null = null;

  for (const d of data) {
    const p = d.parsed_json ?? {};
    if (d.doc_type === 'registry_summary' || d.doc_type === 'sale_statement') {
      statementFetchedMs = Math.max(statementFetchedMs ?? 0, new Date(d.created_at).getTime());
    }
    if (d.doc_type === 'appraisal_report') {
      if (Array.isArray(p.highlights)) appraisalHighlights = p.highlights as string[];
      if (typeof p.gongPrice === 'number') gongPrice = p.gongPrice;
      if (typeof p.text === 'string') appraisalText = p.text as string;
    }
    if (d.doc_type === 'site_metrics') siteMetrics = p as SiteMetrics;
    if (d.doc_type === 'registry_summary') {
      if (Array.isArray(p.registry)) registry = p.registry as RegistryEntry[];
      if (Array.isArray(p.landRegistry)) landRegistry = p.landRegistry as RegistryEntry[];
      if (typeof p.siteAssumedAmount === 'number') siteAssumed = p.siteAssumedAmount;
      if (typeof p.statementSeniorDate === 'string') statementSeniorDate = p.statementSeniorDate;
    }
    if (d.doc_type === 'sale_statement') {
      if (Array.isArray(p.tenants)) tenants = p.tenants as Tenant[];
      if (typeof p.statementSeniorDate === 'string') statementSeniorDate = p.statementSeniorDate;
    }
    if (d.doc_type === 'survey_report' && Array.isArray(p.tenants) && tenants.length === 0) {
      tenants = p.tenants as Tenant[];
    }
    if (typeof p.notes === 'string') notes.push(p.notes);
    if (Array.isArray(p.notes)) notes.push(...p.notes);
  }

  // 임차인현황 테이블 미탐지(임차권등기 유형 등) → 매각효력 노트에서 보완 추출
  if (tenants.length === 0) {
    const notesTenants = extractTenantsFromNotes(notes);
    if (notesTenants.length > 0) {
      tenants = notesTenants;
    }
  }

  // [교차보강] deonakchal 임차인이 있으면 최우선(courtauction은 임차인 표 미파싱). 별도 테이블이라 courtauction 재크롤로 안 지워짐.
  const deonakTenants = await fetchDeonakTenants(listingId, listing.itemNo ?? '1');
  if (deonakTenants && deonakTenants.length) tenants = deonakTenants as Tenant[];

  tenants = tenants.map((tenant) => {
    const invalidDeposit = tenant.depositParseFailed === true
      || !Number.isSafeInteger(tenant.deposit)
      || tenant.deposit < 0
      || tenant.deposit > MAX_TENANT_DEPOSIT;
    return {
      ...tenant,
      deposit: invalidDeposit ? 0 : tenant.deposit,
      depositParseFailed: invalidDeposit,
    };
  });

  return {
    input: {
      listing: {
        caseNo: listing.caseNo,
        court: listing.court,
        address: listing.address,
        minBidPrice: listing.minBidPrice,
        appraisalValue: listing.appraisalValue,
        demandDeadline: listing.demandDeadline,
        isCollectiveBuilding: listing.isCollectiveBuilding,
      },
      registry,
      landRegistry,
      tenants,
      statementSeniorDate,
      notes,
    },
    siteAssumed,
    appraisalHighlights,
    siteMetrics,
    gongPrice,
    scanNotes: notes,
    appraisalText,
    documents: data.map((document) => document.parsed_json),
    docsFetchedAt: statementFetchedMs == null ? undefined : new Date(statementFetchedMs),
  };
}

async function main() {
  const withVerify = process.argv.includes('--verify');

  const reanalyzeAll = process.argv.includes('--all');
  const limitArg = process.argv.find((a) => a.startsWith('--limit='));
  const limit = limitArg ? Math.max(1, parseInt(limitArg.split('=')[1] ?? '', 10)) : null;
  // --ids=1,2,3 : 특정 물건만 재분석(교차보강 후 타겟 재분석용).
  const idsArg = process.argv.find((a) => a.startsWith('--ids='));
  const ids = idsArg ? idsArg.split('=')[1]!.split(',').map((x) => parseInt(x, 10)).filter(Number.isFinite) : null;
  let listings = ids && ids.length
    ? await fetchListingsByIds(ids)
    : await fetchListingsForAnalysis(7500, !reanalyzeAll); // --all은 활성 매물 전부 + 남는 자리에 지난 매물(오래 분석 안 된 순). 신규만일 땐 상한.
  if (limit) listings = listings.slice(0, limit); // 소규모 검증/점진 적재용
  const concurrency = Math.max(1, parseInt(process.env.ANALYZE_CONCURRENCY ?? '6', 10));
  console.log(`분석 대상 매물: ${listings.length}건 ${ids ? `[--ids ${ids.length}건]` : reanalyzeAll ? '(전체 재분석)' : '(신규만 — 전체는 --all)'}${limit ? ` [--limit ${limit}]` : ''} | 병렬 ${concurrency}`);

  // 검증 모드 결정: claude CLI(Max 구독, 과금 0) 우선 → API 키 → 생략
  let verifyMode: 'cli' | 'api' | 'none' = 'none';
  if (withVerify) {
    if (await claudeCliAvailable()) verifyMode = 'cli';
    else if (process.env.ANTHROPIC_API_KEY) verifyMode = 'api';
    console.log(`[verify] 모드: ${verifyMode}${verifyMode === 'cli' ? ' (Claude Max 구독, 추가 과금 없음)' : ''}`);
  }

  // 실증 낙찰가율 테이블(우리 낙찰결과 기반) — 실거래 낙찰사례 없는 물건의 예상낙찰가 폴백 근거.
  //   배치 시작 시 1회 로드 → 워커가 재사용(prevMarket과 동일 패턴).
  const saleRatioTable = await loadSaleRatioTable();
  {
    const top = saleRatioTable.summary().slice(0, 6).map((s) => `${s.key}:${s.medianPct}%(${s.n})`).join(' · ');
    console.log(`[analyze] 실증 낙찰가율 테이블 로드 — ${top}`);
  }

  // 마지막 정상 시세 캐시 — MOLIT 쿼터/차단으로 이번 분석이 시세를 못 낼 때 회귀 방지 + 임대 fallback 가동.
  // (query는 상단에서 정적 import — 이전의 중복 동적 import 제거)
  const CARRIED_NOTE = ' (이전 분석값 유지 — 이번 회차 실거래 미조회)';
  const prevMarket = new Map<number, { price: number; conf: string | null; basis: string | null }>();
  for (const row of await query<{ listing_id: number; market_price: number | null; market_confidence: string | null; comp_basis: string | null }>(
    'select listing_id, market_price, market_confidence, comp_basis from gm_location_analysis where market_price is not null',
  )) {
    // 유지 표시는 한 번만 붙인다 — 저장된 근거에 이미 붙은 표시는 떼고 싣는다(매일 덧붙어 1,000자를 넘긴 행이 있었다).
    if (row.market_price) prevMarket.set(row.listing_id, { price: row.market_price, conf: row.market_confidence, basis: row.comp_basis?.split(CARRIED_NOTE).join('') ?? null });
  }

  // 투자자 세무·금융 프로파일 로드(DB 기본 프로파일 우선, 없으면 개인 1주택 기본)
  const dbProfile = await fetchDefaultInvestorProfile();
  const investorProfile: InvestorProfile = dbProfile
    ? {
      name: dbProfile.name,
      homeCountAfter: dbProfile.home_count_after,
      isRegulatedArea: dbProfile.is_regulated_area,
      isCorporation: dbProfile.is_corporation,
      isDealer: dbProfile.is_dealer,
      targetHoldYears: dbProfile.target_hold_years,
      loanLtvPct: dbProfile.loan_ltv_pct,
      loanRatePct: dbProfile.loan_rate_pct,
      targetNetMarginPct: dbProfile.target_net_margin_pct,
      availableCashWon: dbProfile.available_cash_won ?? undefined,
    }
    : DEFAULT_INVESTOR_PROFILE;
  const taxAssumption = {
    homeCountAfter: investorProfile.homeCountAfter,
    isRegulatedArea: investorProfile.isRegulatedArea,
    isCorporation: investorProfile.isCorporation,
    officetelAsHouse: false,
  };

  // 직전 LLM 의견서·사진 VLM 판독 캐시 — report 재생성이 memo/photoInspection을 덮어쓰지 않도록 보존.
  const prevMemo = new Map<number, {
    memo: string; memoHash?: string; memoModel?: string;
    structuredMemo?: StructuredIcMemo; photoInspection?: PhotoInspection;
  }>();
  for (const row of await query<{
    listing_id: number; memo: string | null; memohash: string | null; memomodel: string | null;
    structured_memo: StructuredIcMemo | null; photo_inspection: PhotoInspection | null;
  }>(
    "select listing_id, report->>'memo' memo, report->>'memoHash' memohash, report->>'memoModel' memomodel, report->'structuredMemo' structured_memo, report->'photoInspection' photo_inspection from gm_location_analysis where report->>'memo' is not null or report->'photoInspection' is not null",
  )) {
    if (row.memo || row.photo_inspection) {
      prevMemo.set(row.listing_id, {
        memo: row.memo ?? '',
        memoHash: row.memohash ?? undefined,
        memoModel: row.memomodel ?? undefined,
        structuredMemo: row.structured_memo ?? undefined,
        photoInspection: row.photo_inspection ?? undefined,
      });
    }
  }

  // 유사 낙찰 사례(comps) 캐시 — 같은 시군구·유형은 배치 내 1회만 조회.
  const compsCache = new Map<string, { region: string; sales: CompSale[] }>();

  let cursor = 0;
  let done = 0;
  const worker = async (): Promise<void> => {
   for (;;) {
    const idx = cursor++;
    if (idx >= listings.length) break;
    const r = listings[idx]!;
    const listing = rowToListing(r);
    try {
      // 1) 권리분석 (결정형 엔진) + 사이트 예상 낙찰자인수(권위값) 반영
      const { input, siteAssumed, appraisalHighlights, siteMetrics, gongPrice, scanNotes, appraisalText, documents, docsFetchedAt } = await buildRightsInput(r.id, listing);
      const rights = analyzeRights(input);
      const tenantDepositParseFailed = rights.tenants.some((tenant) => tenant.tenant.depositParseFailed);
      // courtauction 원천: 등기부·임차인 데이터 없음 → 거짓 "클린" 방지
      if (r.source === 'courtauction' && input.registry.length === 0) {
        rights.riskGrade = 'review_required';
        rights.isClean = false;
        rights.warnings.push('[법원경매] 등기부·임차인 데이터 없음 — 입찰 전 법원경매정보시스템에서 직접 확인 필요');
      }
      if (siteAssumed != null) {
        if (siteAssumed !== rights.assumedAmount) {
          rights.warnings.push(`인수금액: 엔진추정 ${rights.assumedAmount.toLocaleString('ko-KR')}원 / 사이트 ${siteAssumed.toLocaleString('ko-KR')}원(예상배당 기준 적용)`);
        }
        rights.assumedAmount = siteAssumed;
        if (siteAssumed > 0) rights.assumedBreakdown = [{ label: '사이트 예상 낙찰자인수', amount: siteAssumed, reason: '더낙찰옥션 예상배당표 기준' }];
        rights.isClean = siteAssumed === 0 && rights.riskGrade !== 'review_required' && !rights.redFlags.some((f) => f.severity === 'danger');
        if (siteAssumed > 0 && (rights.riskGrade === 'clean' || rights.riskGrade === 'caution')) rights.riskGrade = 'risky';
      }

      // 2) 입지분석 (+ 감정평가요항 하이라이트)
      // 공시·대장 보강을 시세 추정보다 먼저 한다 — 사용승인 연도가 동 단위 비교군을 좁히는 데 쓰인다.
      let resolvedGong = gongPrice;
      let landPricePerSqm: number | undefined;
      let recordNotes: string[] = [];
      let building = siteMetrics.building;
      try {
        const extra = await enrichListingRecords(listing, { gongPrice, building });
        if (resolvedGong == null && extra.gongPrice) resolvedGong = extra.gongPrice;
        if (extra.landPricePerSqm) landPricePerSqm = extra.landPricePerSqm;
        building = mergeBuilding(building, extra.building);
        recordNotes = extra.notes;
      } catch (err) {
        console.warn(`[analyze] 공시·대장 보강 실패 ${listing.caseNo}: ${err instanceof Error ? err.message : String(err)}`);
      }
      const approvalYear = Number(building?.approvalDate?.slice(0, 4));
      const loc = await analyzeLocation(listing, { tradeMonths: 12, buildYear: approvalYear > 1900 ? approvalYear : undefined });
      if (appraisalHighlights.length) loc.devSignals = appraisalHighlights;
      if (recordNotes.length) loc.devSignals = [...(loc.devSignals ?? []), ...recordNotes];

      // 2-b) 상세페이지 부가요소 통합 (역세권·표제부·매각기일·규제·동일건물 실거래·예상낙찰가·총취득비용)
      loc.saleRounds = siteMetrics.saleRounds;
      loc.building = building;
      loc.adminOffices = siteMetrics.adminOffices;
      loc.siteComps = siteMetrics.siteComps;
      if (siteMetrics.photos?.length) {
        try {
          loc.photos = await cacheListingPhotos(r.id, listing.caseNo, listing.itemNo ?? '1', siteMetrics.photos);
        } catch (err) {
          console.warn(`[analyze] 사진 캐시 실패 ${listing.caseNo}/${listing.itemNo ?? '1'}: ${err instanceof Error ? err.message : String(err)}`);
        }
      }
      if (!loc.photos?.length) {
        const cached = await activeListingPhotoUrls(r.id).catch(() => []);
        if (cached.length) loc.photos = cached;
      }
      loc.landUseFlags = classifyLandUseFlags(siteMetrics.landUseText);
      if (siteMetrics.transit?.length) {
        const nearest = [...siteMetrics.transit].sort((a, b) => a.distanceM - b.distanceM)[0]!;
        const lines = new Set(siteMetrics.transit.map((t) => t.line)).size;
        loc.transit = { ...loc.transit, nearestStation: `${nearest.line} ${nearest.station} ${nearest.distanceM}m`, lines, stations: siteMetrics.transit };
      }

      // 시세 보강: 사이트 동일건물 실거래(동일면적 ≥2건)는 신뢰도 최상 → 우선 채택, MOLIT는 교차검증으로 남김
      const siteMarket = marketFromSiteComps(siteMetrics.siteComps, listing.areaM2);
      if (siteMarket.price && siteMarket.n >= 2) {
        if (loc.marketPrice && Math.abs(loc.marketPrice - siteMarket.price) / siteMarket.price > 0.05) {
          loc.compBasis = `${siteMarket.basis} ${(siteMarket.price / 1e8).toFixed(2)}억 채택 (MOLIT추정 ${(loc.marketPrice / 1e8).toFixed(2)}억)`;
        } else {
          loc.compBasis = siteMarket.basis;
        }
        loc.marketPrice = siteMarket.price;
        loc.marketConfidence = 'high';
        loc.safetyMargin = marginVsMinBid(siteMarket.price, listing.minBidPrice) ?? loc.safetyMargin;
      }

      // 시세 산출 실패(MOLIT 쿼터/차단 + 사이트 comps 없음) → 마지막 정상 시세 재사용(회귀 방지 + 임대 fallback 가동)
      if (loc.marketPrice == null) {
        const prev = prevMarket.get(r.id);
        if (prev) {
          loc.marketPrice = prev.price;
          loc.marketConfidence = (prev.conf as typeof loc.marketConfidence) ?? loc.marketConfidence;
          loc.compBasis = prev.basis ? `${prev.basis}${CARRIED_NOTE}` : loc.compBasis;
          loc.safetyMargin = marginVsMinBid(prev.price, listing.minBidPrice) ?? loc.safetyMargin;
        }
      }

      // 예상낙찰가(감정가×낙찰가율) — 실거래 낙찰사례 없으면 실증 낙찰가(종류×지역×회차밴드의 최저가 대비 배율) 폴백
      const empRatio = saleRatioTable.lookup(
        listing.propertyType, listing.address, listing.minBidPrice, listing.appraisalValue,
        loc.marketConfidence === 'high' ? loc.marketPrice : null,
      );
      const eb = expectedBid(listing.appraisalValue, siteMetrics.sameBuildingSaleRatios, siteMetrics.nearbySaleRatios, listing.minBidPrice, empRatio);
      loc.expectedBidPrice = eb.price;
      loc.expectedBidBasis = eb.basis;

      // 총취득비용 + 진짜 안전마진
      // 예상낙찰가가 현 최저가 이상이면 그 가격 사용.
      // 예상낙찰가가 없고(sale ratio 미확보) 최저가가 시세의 5% 미만이면 시세×80%로 보수 추정.
      // (극단적으로 낮은 min_bid를 그대로 사용하면 trueSafetyMargin이 허위로 95%+가 됨)
      const { bidForCost, bidBasis } = decideBidForCost(eb.price, eb.basis, listing.minBidPrice, loc.marketPrice);
      if (!tenantDepositParseFailed) {
        loc.acquisitionCost = computeAcquisitionCost({
          propertyType: listing.propertyType,
          address: listing.address,
          areaM2: listing.areaM2,
          bidPrice: bidForCost,
          bidBasis,
          gongPrice: resolvedGong,
          moveOutCost: siteMetrics.moveOutCost,
          assumedAmount: rights.assumedAmount,
          marketPrice: loc.marketPrice,
          taxOptions: taxAssumption,
        });
        if (recordNotes.length) loc.acquisitionCost.notes.push(...recordNotes);
      } else {
        loc.safetyMargin = null;
      }

      // 2-c) 임대수익·출구 엔진 (MOLIT 전월세 → 전세가율·수익률·현금흐름·세후 매도 시나리오)
      let rentEstimate: RentEstimate | undefined;
      try {
        const { lawdCd } = await resolveLocality(listing.address);
        if (lawdCd) {
          let rent = estimateRent(await fetchRentDeals(listing.propertyType, lawdCd, 12), listing.areaM2);
          // 전월세 실거래 미확보(쿼터/표본부족)면 매매시세×전세가율로 전세보증금만 추정(저신뢰 fallback)
          if (rent.n === 0 && loc.marketPrice) rent = estimateRentFromSalePrice(listing.propertyType, loc.marketPrice);
          rentEstimate = rent;
          if (rent.n > 0 || rent.estimated) {
            loc.income = analyzeIncome({
              marketPrice: loc.marketPrice, totalAcqCost: loc.acquisitionCost?.totalCost ?? null,
              bidPrice: loc.acquisitionCost?.bidPrice ?? listing.minBidPrice,
              acqTax: loc.acquisitionCost?.acqTax ?? 0, bondCost: loc.acquisitionCost?.bondCost ?? 0,
              gongPrice: resolvedGong, rent, hasOpposingTenant: rights.tenants.some((t) => t.hasOpposition),
              loanRatePct: investorProfile.loanRatePct,
            });
          }
        }
      } catch { /* 전월세 조회 실패는 무시(임대분석 생략) */ }

      // 2-d) 명도 난이도 엔진 (점유유형·인도명령·비용/기간·협상 브리프)
      loc.eviction = analyzeEviction(rights, listing.areaM2, scanNotes);

      // 2-e) 3중 가치 평가 + AVM 듀얼 앵커 + 환금성 분석
      const avmRow = await fetchLatestAvmEstimate(listing.court, listing.caseNo, listing.itemNo ?? '1', listing.saleDate);
      loc.valuation = buildValuationBreakdown({
        propertyType: listing.propertyType,
        address: listing.address,
        areaM2: listing.areaM2,
        ruleMarketPrice: loc.marketPrice,
        comps: loc.comps,
        building,
        avm: avmRow ? { value: avmRow.value, valueLow: avmRow.value_low, valueHigh: avmRow.value_high, basis: avmRow.basis } : null,
        rent: rentEstimate,
        landPricePerSqm,
      });

      // 3) 최대 안전 입찰가 — 대항력·배당요구 임차인이 있으면 입찰가 연동 배당 시뮬레이션(이분탐색), 없으면 닫힌 식
      const ac = loc.acquisitionCost;
      const hasBidSensitiveTenant = rights.tenants.some((ta) => ta.hasOpposition && ta.validDemand && ta.tenant.deposit > 0) && siteAssumed == null;
      if (tenantDepositParseFailed) {
        rights.maxSafeBid = null;
      } else if (hasBidSensitiveTenant && loc.marketPrice && loc.marketPrice > 0) {
        const solved = solveBidAwareMaxSafeBid({
          rightsInput: input,
          conservativeValue: loc.marketPrice,
          targetMarginPct: 0.1,
          taxRatePctAtBid: (b) => acquisitionTaxRate(listing.propertyType, b, listing.areaM2 ?? 0, taxAssumption).totalRatePct,
          fixedNonTaxCosts: ac ? ac.moveOutCost + ac.bondCost : 0,
        });
        rights.maxSafeBid = solved.maxSafeBid;
      } else {
        rights.maxSafeBid = maxSafeBid(loc.marketPrice, rights.assumedAmount, 0.1,
          ac ? { taxRatePct: ac.acqTaxRatePct, fixedCosts: ac.moveOutCost + ac.bondCost } : undefined);
      }

      // 3-b) 매물별 보고서 + 입찰 전 필수 확인사항(법률문서 스캔)
      const scanText = `${appraisalText} ${siteMetrics.landUseText ?? ''} ${appraisalHighlights.join(' ')}`;
      // 말소기준을 정할 자료(최선순위설정·임차인)가 없으면 분석 보류 — 미수집/공개 전/기재 없음을 구분해 안내
      const dataGap = detectDataGap({
        docCount: documents.length, registryCount: input.registry.length, tenantCount: input.tenants.length,
        siteAssumed, saleDate: listing.saleDate, docsFetchedAt,
      });
      loc.report = buildReport({ rights, loc, listing, notes: scanNotes, scanText, dataGap });
      // 3-b-2) 유사 낙찰 사례 — 같은 시군구·유형 실제 낙찰가율 밴드 + 최근 3건(입찰가 감각, 발품 대체)
      let winDist: { p25: number; p50: number; p75: number; p90: number } | null = null;
      try {
        const ck = `${listing.propertyType}|${regionKey(listing.address)}`;
        let cc = compsCache.get(ck);
        if (!cc) { cc = await fetchCompsWithFallback(listing.propertyType, listing.address); compsCache.set(ck, cc); }
        const cStats = compsStats(cc.sales);
        const band = bandLine(listing.appraisalValue ?? null, cStats);
        if (band) {
          loc.report.summary.push(`${band} — ${cc.region} 유사 낙찰:`);
          for (const line of recentSalesLines(cc.sales)) loc.report.summary.push(`· ${line}`);
        }
        const guide = winRateGuide(listing.appraisalValue ?? null, cc.sales);
        if (guide) loc.report.summary.push(guide);
        if (cStats && listing.appraisalValue > 0) {
          const ratios = cc.sales.filter((s) => s.appraisal > 0 && s.soldAmount > 0).map((s) => s.soldAmount / s.appraisal).sort((a, b) => a - b);
          const q90 = ratios.length >= 5 ? ratios[Math.min(ratios.length - 1, Math.floor(ratios.length * 0.9))]! : cStats.p75 * 1.1;
          winDist = {
            p25: Math.round(listing.appraisalValue * cStats.p25),
            p50: Math.round(listing.appraisalValue * cStats.medianRatio),
            p75: Math.round(listing.appraisalValue * cStats.p75),
            p90: Math.round(listing.appraisalValue * q90),
          };
        }
      } catch { /* comps 실패는 리포트 생략(치명 아님) */ }

      // 직전 LLM 의견서·사진 VLM 판독 보존
      const pm = prevMemo.get(r.id);
      if (pm) {
        if (pm.memo) { loc.report.memo = pm.memo; loc.report.memoHash = pm.memoHash; loc.report.memoModel = pm.memoModel; }
        if (pm.structuredMemo) loc.report.structuredMemo = pm.structuredMemo;
        if (pm.photoInspection) { loc.photoInspection = pm.photoInspection; loc.report.photoInspection = pm.photoInspection; }
      }

      // 3-b-3) 세후 순차익 + 3단 EV 입찰 시나리오 + 다음 회차 유찰 대기 레이더
      const exitVal = loc.valuation.timeWeightedPrice ?? loc.marketPrice;
      const worstVal = loc.valuation.dualAnchorConservativeValue ?? exitVal;
      if (!tenantDepositParseFailed && exitVal && exitVal > 0 && worstVal && worstVal > 0) {
        loc.profitAnalysis = analyzeProfitAndBids({
          propertyType: listing.propertyType,
          court: listing.court,
          address: listing.address,
          areaM2: listing.areaM2,
          minBidPrice: listing.minBidPrice,
          expectedBidPrice: loc.expectedBidPrice ?? null,
          hardCapBid: rights.maxSafeBid,
          exitMarketValue: exitVal,
          worstCaseValue: worstVal,
          gongPrice: resolvedGong,
          moveOutCost: siteMetrics.moveOutCost,
          evictionMonthsHigh: loc.eviction?.monthsHigh ?? 4,
          approvalYear: approvalYear > 1900 ? approvalYear : undefined,
          repairTier: loc.photoInspection?.estimatedRepairTier,
          notes: scanNotes,
          liquidityHaircutPct: loc.valuation.liquidityHaircutPct,
          winDist,
          profile: investorProfile,
          assumedOverride: siteAssumed != null ? siteAssumed : undefined,
          rightsInput: siteAssumed == null ? input : undefined,
        });
      }
      loc.report.valuation = loc.valuation;
      loc.report.profitAnalysis = loc.profitAnalysis;

      // 3-c) 초보자 용어 풀이 + 법령 근거 리스크 평가
      loc.report.glossary = attachGlossary([
        loc.report.headline, loc.report.rightsSummary, loc.report.locationSummary, loc.report.costSummary,
        ...loc.report.summary, ...loc.report.checklist.flatMap((c) => [c.label, c.detail]),
      ]);
      loc.report.legalRisk = await assessLegalRisk(rights, loc, loc.report.checklist);

      // 4) (옵션) Claude 2차 적대적 법적 감사 — 물건별 동적 RAG + 원문 문서(sourceText) 전달
      let citations: unknown;
      let modelVersion: string | undefined;
      if (verifyMode !== 'none') {
        const { searchLegalForListing } = await import('./legal/search.ts');
        try {
          const legalContext = await searchLegalForListing(rights, loc.report.checklist, scanNotes, 10);
          const sourceText = [
            scanNotes.length ? `[명세서/비고]\n${scanNotes.join('\n')}` : '',
            appraisalText ? `[감정평가요항]\n${appraisalText.slice(0, 3000)}` : '',
            siteMetrics.landUseText ? `[토지이용계획]\n${siteMetrics.landUseText.slice(0, 1500)}` : '',
            loc.report.checklist.length
              ? `[체크리스트]\n${loc.report.checklist.filter((c) => c.severity !== 'info').map((c) => `- (${c.severity}) ${c.label}: ${c.detail}`).join('\n')}`
              : '',
          ].filter(Boolean).join('\n\n');
          let v;
          if (verifyMode === 'cli') {
            const m = await import('./rights/claude-verify-cli.ts');
            v = await m.verifyRightsCli({ engineResult: rights, sourceText, legalContext });
            modelVersion = m.VERIFY_CLI_MODEL;
          } else {
            const m = await import('./rights/claude-verify.ts');
            v = await m.verifyRights({ engineResult: rights, sourceText, legalContext });
            modelVersion = m.VERIFY_MODEL;
          }
          citations = v.citations;
          rights.warnings.push(...v.discrepancies.map((d) => `[Claude] ${d.field}: ${d.concern}`));
        } catch (e) {
          console.warn(`[verify] ${listing.caseNo} 검증 실패: ${e}`);
        }
      }

      // 5) 결정형 분석 저장 후 신뢰·정밀 추천을 순차 평가한다.
      const analysisAt = new Date().toISOString();

      // 6) 레거시 점수는 마지막에 저장하고, 정밀 평가 내부 오류가 난 행은 통과시키지 않는다.
      const mlGoodProbability = await fetchMlGoodProbability(listing.court, listing.caseNo, listing.itemNo ?? '1', listing.saleDate);
      let score = scoreListing(listing, rights, loc, DEFAULT_SCORE_CONFIG, mlGoodProbability);
      if (dataGap && score.passedFilter) {
        score.passedFilter = false;
        score.reason = (score.reason ? score.reason + '; ' : '') + `${DATA_GAP_TEXT[dataGap].short} — 권리분석 보류`;
      }
      const useAvmDualAnchor = process.env.AVM_DUAL_ANCHOR !== 'off';
      const persisted = await persistPrecisionStages({
        listingId: r.id,
        listing,
        rights,
        location: loc,
        documents,
        analysisAt,
        score,
        modelVersion,
        citations,
        avmEstimate: useAvmDualAnchor && avmRow ? { value: avmRow.value, valueLow: avmRow.value_low } : null,
      });
      score = persisted.score;
      // 분석 중 지오코딩으로 새로 얻은 좌표를 gm_listings에 캐시
      if (loc.resolvedLat != null && loc.resolvedLng != null && (r.lat == null || r.lng == null)) {
        await query('UPDATE gm_listings SET lat=$2, lng=$3 WHERE id=$1', [r.id, loc.resolvedLat, loc.resolvedLng]);
      }

      done++;
      const tm = loc.acquisitionCost?.trueSafetyMargin;
      if (done % 25 === 0 || done === listings.length) console.log(`[analyze] ${done}/${listings.length}`);
      console.log(
        `✓ ${listing.caseNo} | 위험:${rights.riskGrade} 인수:${rights.assumedAmount.toLocaleString('ko-KR')} ` +
          `안전마진:${loc.safetyMargin !== null ? (loc.safetyMargin * 100).toFixed(1) + '%' : 'N/A'} ` +
          `진짜마진:${tm != null ? (tm * 100).toFixed(1) + '%' : 'N/A'} 점수:${score.totalScore} ${score.passedFilter ? 'PASS' : 'skip'}`,
      );
    } catch (e) {
      console.error(`✗ ${listing.caseNo}: ${e}`);
    }
   }
  };
  await Promise.all(Array.from({ length: Math.min(concurrency, listings.length) || 1 }, () => worker()));

  // 2차 패스 — LLM 투자 의견서(통과 상위 N건, Claude 구독 CLI). 입력 해시 캐시로 재생성 최소화.
  // MEMO=off 로 끄고, MEMO_TOP_N 으로 건수 조절(기본 30). 실패해도 분석 결과엔 영향 없음.
  if (process.env.MEMO !== 'off') {
    const { generateMemosForTopCandidates } = await import('./report/memo.ts');
    if (await claudeCliAvailable()) {
      const topN = Math.max(1, parseInt(process.env.MEMO_TOP_N ?? '30', 10));
      console.log(`[memo] 투자 의견서 생성(통과 상위 ${topN}건, Claude 구독 CLI)…`);
      const m = await generateMemosForTopCandidates(topN);
      console.log(`[memo] 후보 ${m.candidates} · 생성 ${m.generated} · 캐시 ${m.cached} · 실패 ${m.failed}`);
      // deploy/daily-parse.sh 가 이 줄을 찾아 텔레그램으로 알린다.
      if (m.quotaBlocked) console.log(`[memo] ⚠ ${m.quotaBlocked} — 남은 의견서는 다음 실행에서 생성`);
    } else {
      console.log('[memo] claude CLI 미가용 — 의견서 생략');
    }
  }
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  main().catch((e) => {
    console.error(e);
    process.exitCode = 1;
  });
}
