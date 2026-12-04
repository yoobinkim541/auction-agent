/** Spring 백엔드(REST API) 클라이언트. Supabase 제거. */

import type { ClassifiedRight, TenantAnalysis } from '../../shared/types.ts';
import type { OnbidBidInfo, OnbidDetail, OnbidSeller } from '../../shared/onbid-detail.ts';

// VITE_API_BASE 미설정 시 상대경로('') → Vercel은 vercel.json의 /api 프록시 사용.
// 로컬 개발/프리뷰는 web/.env 의 VITE_API_BASE 로 지정.
const BASE = (import.meta.env.VITE_API_BASE as string | undefined) || '';
export const apiBase = BASE || '(상대경로 /api → Vercel 프록시)';

export class ApiError extends Error {
  readonly body: unknown;
  constructor(public status: number, message: string, body?: unknown) {
    super(message);
    this.name = 'ApiError';
    this.body = body;
  }
}

async function apiJson<T>(path: string, init: RequestInit = {}): Promise<T> {
  const controller = new AbortController();
  const timeout = globalThis.setTimeout(() => controller.abort(), 15_000);
  const headers = { Accept: 'application/json', ...(init.headers ?? {}) };
  try {
    const res = await fetch(`${BASE}${path}`, { ...init, headers, signal: init.signal ?? controller.signal });
    if (!res.ok) {
      let detail = '';
      let parsed: unknown;
      try {
        parsed = await res.json();
        const body = parsed as { error?: string; message?: string };
        detail = body.error || body.message || '';
      } catch {
        detail = await res.text().catch(() => '');
      }
      throw new ApiError(res.status, `API ${res.status}${detail ? `: ${detail}` : ''}`, parsed);
    }
    return (await res.json()) as T;
  } catch (e) {
    if (e instanceof DOMException && e.name === 'AbortError') throw new Error('API timeout');
    throw e;
  } finally {
    globalThis.clearTimeout(timeout);
  }
}

// Spring /api/listings 가 반환하는 행 형태 (Postgres가 조립한 중첩 JSON)
export interface RightsObj {
  malso_basis?: { note?: string; date?: string | null } | null;
  classified?: ClassifiedRight[];
  tenants?: TenantAnalysis[];
  assumed_amount?: number;
  assumed_breakdown?: { label: string; amount: number; reason: string }[];
  max_safe_bid?: number | null;
  red_flags?: { kind: string; severity: string; message: string }[];
  risk_grade?: 'clean' | 'caution' | 'risky' | 'review_required';
  is_clean?: boolean;
  warnings?: string[];
}
export interface LocationObj {
  market_price?: number | null;
  market_confidence?: 'high' | 'medium' | 'low' | null;
  comp_basis?: string | null;
  safety_margin?: number | null;
  transit?: { nearestStation?: string; walkMinutes?: number; lines?: number; stations?: { line: string; station: string; distanceM: number }[] } | null;
  schools?: { academyCount?: number; schoolCount?: number } | null;
  amenities?: Record<string, number> | null;
  dev_signals?: string[] | null;
  expected_bid_price?: number | null;
  expected_bid_basis?: string | null;
  acquisition_cost?: AcquisitionCostObj | null;
  site_comps?: SiteCompObj[] | null;
  sale_rounds?: SaleRoundObj[] | null;
  building?: BuildingObj | null;
  land_use_flags?: LandUseFlagObj[] | null;
  admin_offices?: Record<string, string> | null;
  photos?: string[] | null;
  income?: IncomeObj | null;
  eviction?: EvictionObj | null;
  report?: ReportObj | null;
}
export interface AcquisitionCostObj {
  bidPrice: number; bidBasis: string;
  acqTax: number; acqTaxRatePct: number;
  moveOutCost: number; bondCost: number; assumedAmount: number; etcCost: number;
  totalCost: number; trueSafetyMargin: number | null; notes: string[];
}
export interface LandUseFlagObj {
  keyword: string; label: string;
  kind: 'risk' | 'opportunity' | 'info'; severity: 'high' | 'medium' | 'low'; impact?: string;
}
export interface SiteCompObj { name: string; areaM2: number; pyeong?: number; dealYm: string; dealManwon: number; floor?: number }
export interface SaleRoundObj { round: number; date: string; minPrice: number; ratioPct?: number }
export interface BuildingObj { mainUse?: string; households?: number; units?: number; approvalDate?: string; floorsAbove?: number; floorsBelow?: number; far?: number; bcr?: number }
export interface PreBidItemObj {
  id: string; label: string;
  category: '등기인수' | '임차인배당' | '물건하자' | '공법규제' | '절차비용';
  severity: 'danger' | 'warn' | 'info';
  detail: string; source: string; verify?: string;
}
export interface GlossaryObj { term: string; easy: string; why: string; category: string }
export interface LegalRiskFactorObj { label: string; itemRisk: 'manageable' | 'caution' | 'severe'; laws: { name: string; article?: string; gist: string }[]; action?: string }
export interface LegalRiskObj {
  grade: 'manageable' | 'caution' | 'severe' | 'avoid';
  manageable: boolean; headline: string; reasoning: string;
  factors: LegalRiskFactorObj[];
}
export interface SaleScenarioObj { holdYears: number; yangdoTax: number; ltdRate: number; netCashProfit: number; effRatePct: number }
export interface IncomeObj {
  rentBasis: string;
  jeonseDeposit: number | null; monthlyDeposit: number | null; monthlyRent: number | null;
  jeonseRatioPct: number | null; gapInvestment: number | null; grossYieldPct: number | null;
  monthlyCashflow: number | null; cashflowNote: string;
  hiddenTenantDeposit: number | null;
  saleScenarios: SaleScenarioObj[];
  notes: string[];
  estimated?: boolean;
  zeroPiCandidate?: boolean;
}
export interface EvictionObj {
  occupantLabel: string; remedy: string; remedyLabel: string; writEligible: boolean;
  difficulty: 'easy' | 'medium' | 'hard';
  costLow: number; costBase: number; costHigh: number; monthsLow: number; monthsHigh: number;
  reason: string; negotiationBrief: string; laws: { name: string; article?: string }[]; notes: string[];
}
export interface FieldworkObj {
  remoteDone: { label: string; ok: boolean }[];
  fieldChecklist: { label: string; why: string }[];
  legworkSavedPct: number;
}
export interface StructuredIcMemoObj {
  verdict: '적극 검토' | '조건부 검토' | '보류' | '회피';
  summaryText: string;
  bullCase: string[];
  bearCase: string[];
  bidStrategy: string;
  legalTraps: { issue: string; quote?: string; mitigation: string }[];
  fieldworkQuestions: { target: string; question: string }[];
  referencedLaws: string[];
  grounding: {
    verified: boolean;
    checkedNumbers: number;
    unmatchedNumbers: string[];
    unmatchedLaws: string[];
    warnings: string[];
  };
}

export interface ValuationBreakdownObj {
  ruleMarketPrice: number | null;
  timeWeightedPrice: number | null;
  floorAdjustmentPct: number;
  floorLabel: string | null;
  avmPoint: number | null;
  avmLow: number | null;
  avmHigh: number | null;
  avmBasis: string | null;
  avmDivergencePct: number | null;
  askingPriceCap: number | null;
  incomeFloorValue: number | null;
  landResidualFloor: number | null;
  dualAnchorConservativeValue: number | null;
  liquidityGrade: 'high' | 'medium' | 'low';
  liquidityHaircutPct: number;
  compCount12m: number;
  notes: string[];
}

export interface BidScenarioObj {
  tier: 'conservative' | 'balanced' | 'aggressive';
  label: string;
  bidPrice: number;
  winProbPct: number;
  totalCost: number;
  netAfterTaxProfit: number;
  netAfterTaxMarginPct: number;
  expectedValue: number;
  worstCaseProfit: number;
}

export interface NextRoundPotentialObj {
  eligible: boolean;
  currentMinBid: number;
  nextMinBid: number;
  discountRatePct: number;
  hardCapBid: number;
  projectedNetMarginPct: number;
  projectedAfterTaxProfit: number;
  reason: string;
}

export interface ProfitAnalysisObj {
  profileSummary: string;
  holdingMonths: number;
  carryCost: number;
  capExEstimate: number;
  unpaidMgmtFeeEstimate: number;
  liquidityDiscount: number;
  exitBrokerFee: number;
  exitYangdoTax: number;
  assumedAtBid: number;
  totalAllInCost: number;
  netAfterTaxProfit: number;
  netAfterTaxMarginPct: number;
  annualizedRoiPct: number | null;
  bidScenarios: BidScenarioObj[];
  nextRound?: NextRoundPotentialObj;
  notes: string[];
}

export interface PhotoInspectionObj {
  exteriorAgeScore: number;
  conditionDiscountPct: number;
  estimatedRepairTier: 'light' | 'standard' | 'full';
  visualRedFlags: string[];
  summary: string;
  modelVersion: string;
  inspectedAt: string;
  photoCount: number;
}

export interface ReportObj {
  headline: string;
  recommendation: 'consider' | 'caution' | 'avoid';
  summary: string[];
  rightsSummary: string; locationSummary: string; costSummary: string;
  checklist: PreBidItemObj[];
  dangerCount: number; warnCount: number;
  sourceUrl?: string;
  glossary?: GlossaryObj[];
  legalRisk?: LegalRiskObj;
  fieldwork?: FieldworkObj;
  memo?: string; // LLM 투자 의견서(통과 상위 후보)
  structuredMemo?: StructuredIcMemoObj;
  valuation?: ValuationBreakdownObj;
  profitAnalysis?: ProfitAnalysisObj;
  photoInspection?: PhotoInspectionObj;
  memoModel?: string;
}
export interface MlCalibrationObj {
  method: 'group_median_v1';
  status: 'reference_only';
  region: string;
  sample_size: number;
  median_sale_ratio: number | null;
  median_realized_margin: number | null;
  reference_bid_price: number | null;
  delta_vs_expected_bid: number | null;
}
export interface ListingItem {
  id: number;
  case_no: string;
  item_no?: string | null;
  court: string;
  address: string;
  property_type: string;
  appraisal_value: number | null;
  min_bid_price: number | null;
  fail_count: number | null;
  sale_date: string | null;
  area_m2: number | null;
  source: string;
  source_url: string | null;
  cover_photo_url?: string | null;
  court_check_url?: string | null;
  deonakchal_check_url?: string | null;
  ml_calibration?: MlCalibrationObj | null;
  is_favorite: boolean | null;
  crawled_at: string | null;
  lat: number | null;
  lng: number | null;
  field_done: number | null;   // 현장 체크리스트 확인 완료 개수
  field_total: number | null;  // 현장 체크리스트 전체 개수
  field_notes: number | null;  // 현장 메모 작성 개수
  inq_cnt: number | null;      // 조회수(경쟁 신호 — 낮을수록 저경쟁)
  interest_cnt: number | null; // 관심물건 등록수(경쟁 신호)
  rights: RightsObj | null;
  location: LocationObj | null;
  total_score: number | null;
  /** 좋은 매물 모델 자동 반영이 켜졌을 때 매각 전 저장 확률(0~1) — 점수의 실익 낙찰 곡선 자리에 들어간다 */
  ml_good_probability?: number | null;
  passed_filter: boolean | null;
  safety_margin_score: number | null;
  clean_rights_score: number | null;
  reason: string | null;
  precision?: PrecisionObj | null;
  current_decision?: DecisionEvent | null;
}

export type PrecisionStatus = 'recommended' | 'conditional' | 'hold' | 'rejected';
export type PrecisionConfidence = 'high' | 'medium' | 'low';
export type DecisionKind = 'reviewing' | 'favorite' | 'hold' | 'fieldwork' | 'bid_review' | 'rejected';
export type DecisionReason = 'price' | 'rights' | 'location' | 'field' | 'capital' | 'schedule' | 'preference' | 'data_missing';

export interface PrecisionObj {
  status: PrecisionStatus;
  confidence: PrecisionConfidence;
  conservative_value: number | null;
  recommended_bid: number | null;
  hard_cap_bid: number | null;
  reason_codes: string[];
  strengths: string[];
  risks: string[];
  required_checks: string[];
  evaluator_version: string;
  evaluated_at: string;
}

export interface DecisionEvent {
  id: number;
  listing_id: number;
  decision: DecisionKind;
  reason_code: DecisionReason | null;
  note: string;
  target_bid: number | null;
  precision_snapshot?: PrecisionObj | Record<string, unknown>;
  created_at: string;
}

export interface DecisionInput {
  decision: DecisionKind;
  reasonCode?: DecisionReason;
  note?: string;
  targetBid?: number;
}

export interface ListingDetailTarget {
  id?: number;
  caseNo?: string;
  itemNo?: string | null;
  court?: string | null;
}


export type TodayActionType = 'recrawl_needed' | 'rights_enrichment' | 'bid_soon' | 'fieldwork' | 'review_result';
export type TodayActionSeverity = 'danger' | 'warn' | 'info';

export interface TodayAction {
  listing_id: number;
  case_no: string;
  item_no: string;
  action_type: TodayActionType;
  priority: number;
  severity: TodayActionSeverity;
  title: string;
  reason: string;
  due_date: string | null;
  sort_date: string | null;
  source_url: string | null;
}


export interface MlReviewSummary {
  past_snapshots: number;
  matched: number;
  sold: number;
  unsold: number;
  miss_rate: number | null;
  sale_ratio_labels: number;
  expected_bid_mape: number | null;
  current_expected_mae: number | null;
  positive_margin_rate: number | null;
  safe_bid_rows: number;
  safe_bid_hit_rate: number | null;
}
export interface MlGroupMedianRow {
  property_type: string;
  region: string;
  rows: number;
  median_sale_ratio: number | null;
  median_realized_margin: number | null;
}
export interface MlFeatureCoverageRow {
  feature: string;
  non_null_rows: number;
  coverage: number | null;
}
export interface MlSurpriseRow {
  surprise_kind: 'overpriced' | 'avoid_but_sold' | 'passed_but_unsold';
  surprise_score: number | null;
  case_no: string;
  item_no: string;
  sale_date: string | null;
  property_type: string;
  court: string | null;
  address: string;
  expected_bid: number | null;
  sold_amount: number | null;
  sale_ratio: number | null;
  residual_pct: number | null;
  total_score: number | null;
  passed_filter: boolean | null;
  recommendation: string | null;
  true_margin: number | null;
  inq_cnt: number | null;
  interest_cnt: number | null;
  realized_bid_margin: number | null;
}

export interface MlRetryQueueRow {
  case_no: string; item_no: string; sale_date: string | null; court: string | null; property_type: string; address: string;
  days_overdue: number; retry_priority: number; total_score: number | null; passed_filter: boolean | null; recommendation: string | null;
  expected_bid: number | null; min_bid_price: number | null; inq_cnt: number | null; interest_cnt: number | null;
}
export interface MlCalibrationPerformance {
  rows: number; reference_mae: number | null; current_mae: number | null; reference_win_rate: number | null;
}
export interface MlRightsRiskRow {
  risk_grade: string; rows: number; matched: number; sold: number; sold_rate: number | null; median_proxy_margin: number | null;
  avg_assumed_amount: number | null; opposition_rows: number; safe_bid_hit_rate: number | null;
}
/** 예상낙찰가 적중률 한 묶음. residual = (실제 − 예상) / 예상. above = 실제가 예상보다 10% 넘게 비쌈. */
export interface BandHitRow {
  bucket: string; rows: number; hit10: number | null; hit20: number | null;
  above_rate: number | null; below_rate: number | null; median_residual: number | null;
}
export interface MlReview {
  summary: MlReviewSummary;
  groupMedian: MlGroupMedianRow[];
  featureCoverage: MlFeatureCoverageRow[];
  surprises: MlSurpriseRow[];
  retryQueue: MlRetryQueueRow[];
  calibrationPerformance: MlCalibrationPerformance;
  rightsRisk: MlRightsRiskRow[];
  bandHitRate: { byMonth: BandHitRow[]; byType: BandHitRow[] };
  reportMarkdown: string;
}

/** 낙찰 통계 한 묶음 — rows = 결과가 난 매각기일(매각+유찰), sale_rate = 매각/rows, *_ratio = 낙찰가/감정가. */
export interface AuctionStatRow {
  bucket: string; rows: number; sold: number; sale_rate: number | null;
  p25_ratio: number | null; median_ratio: number | null; p75_ratio: number | null;
}
export interface AuctionStats {
  months: number; type: string;
  coverageFrom: string; // 이 날짜 이전 기일은 생존 편향 때문에 집계에서 뺀다
  byMonth: AuctionStatRow[]; byType: AuctionStatRow[]; byRegion: AuctionStatRow[];
}

export async function fetchAuctionStats(months: number, type: string): Promise<AuctionStats> {
  const qs = new URLSearchParams({ months: String(months), type });
  return apiJson<AuctionStats>(`/api/stats/auction?${qs.toString()}`);
}

/** 주변 낙찰 사례 한 건(GET /api/listings/{id}/nearby). fail_count = 그 매각 전 유찰 횟수. */
export interface NearbySold {
  listing_id: number; court: string; case_no: string; item_no: string; address: string; property_type: string;
  appraisal_value: number; sold_amount: number; sold_on: string; distance_m: number; fail_count: number;
}
export interface NearbyActive {
  listing_id: number; court: string; case_no: string; item_no: string; address: string; property_type: string;
  appraisal_value: number | null; min_bid_price: number | null; fail_count: number | null; sale_date: string; distance_m: number;
}
/** 경매 예정 사건 한 건. list_kind = 법원 목록 구분 코드, address 는 대표 목적물 1건(object_count 가 전체 수). */
export interface NearbyUpcoming {
  court: string; case_no: string; address: string; list_kind: string; object_count: number;
  decided_on: string | null; claim_deadline: string | null; distance_m: number;
}
export interface Nearby {
  radius: number; months: number; sameType: boolean; propertyType: string;
  geocoded: boolean; // false = 기준 매물에 좌표가 없어 찾지 못함
  coverageFrom: string | null; // 낙찰 결과 광역 수집 시작일
  sold: NearbySold[]; soldTotal: number;
  soldExcluded: number; // 결과 신뢰 판정이 격리라 뺀 낙찰 사례 수
  active: NearbyActive[]; activeTotal: number;
  /** 경매 예정 사건(배당요구종기 공고) — 매물 목록에 아직 없는 사건. "같은 유형만"과 무관하다. */
  upcoming: NearbyUpcoming[]; upcomingTotal: number;
  upcomingSweptAt: string | null; // 이 매물 법원의 공고를 마지막으로 훑은 시각. null = 아직 수집 전
}

export async function fetchNearby(id: number, radius: number, months: number, sameType: boolean): Promise<Nearby> {
  const qs = new URLSearchParams({ radius: String(radius), months: String(months), sameType: String(sameType) });
  return apiJson<Nearby>(`/api/listings/${id}/nearby?${qs.toString()}`);
}

/** 사건 문건 또는 송달 한 줄(GET /api/listings/{id}/case-docs). signal 은 shared/case-signals.ts 의 분류. */
export interface CaseDocLine { date: string; text: string; result: string; signal: string | null }
export interface CaseDocs {
  fetchedAt: string | null; // null = 아직 수집하지 않은 사건(문건이 없다는 뜻이 아니다)
  docs: CaseDocLine[];
  deliveries: CaseDocLine[];
  voidedSales: { date: string; amount: number | null }[]; // 매각된 뒤 다시 매각기일이 잡힌 앞선 매각
  paymentDefaults: string[]; // 대금 미납 날짜
}

export async function fetchCaseDocs(id: number): Promise<CaseDocs> {
  return apiJson<CaseDocs>(`/api/listings/${id}/case-docs`);
}

/** 정비구역 표시(GET /api/listings/{id}/zones). zones 의 kind·relation 은 shared/zones.ts 의 분류. */
export interface ZoneProject { name: string; kind: string; stage: string; gu: string; lot: string; map_id: string | null; distance_m: number }
export interface ListingZones {
  status: string | null; // null = 아직 조회하지 않음. ok 일 때만 zones 가 빈 것이 "해당 없음"이다.
  checkedAt: string | null;
  jibun: string | null;
  pnu: string | null;
  zones: { code: string; name: string; kind: string; relation: string }[];
  geocoded: boolean;
  projectsCovered: boolean; // 서울 매물만 true(진행단계 자료가 서울만 있다)
  projectsFetchedAt: string | null;
  projectRadius: number;
  projects: ZoneProject[]; // 같은 자치구에서 대표지번이 가까운 순. 매물이 그 구역 안이라는 뜻이 아니다.
}

export async function fetchListingZones(id: number): Promise<ListingZones> {
  return apiJson<ListingZones>(`/api/listings/${id}/zones`);
}

/** 온비드 공매 물건(GET /api/onbid/items). 입찰 일시는 KST 'YYYY-MM-DD HH:mm'. */
export interface OnbidItem {
  cltr_mng_no: string; pbct_cdtn_no: number; onbid_cltr_no: number; pbanc_no: number; pbct_no: number;
  prpt_div_cd: string; prpt_div: string; name: string; sido: string; sgg: string | null;
  usage_mid: string | null; usage_small: string | null; property_type: string;
  appraisal_value: number | null; min_bid_price: number | null; min_ratio: number | null;
  fail_count: number; bid_round: string | null; bid_begin_at: string | null; bid_end_at: string | null;
  status: string | null; private_contract: boolean; share_sale: boolean; bundle_sale: boolean;
  eviction_by: string | null; land_m2: number | null; building_m2: number | null; org_name: string | null;
  /** 매각 주체(압류재산·신탁사·그 밖). */
  seller: OnbidSeller;
  /** 상세나 입찰정보를 받아 둔 물건인지. */
  has_detail: boolean;
  /** 둘 다 물어봤지만 온비드가 자료를 주지 않은 물건인지(아직 안 물어본 것과 다르다). */
  detail_empty: boolean;
}
export interface OnbidItems { total: number; items: OnbidItem[]; syncedAt: string | null }
/** seller 는 '' 이면 전체. */
export interface OnbidQuery { sido: string; type: string; q: string; seller: OnbidSeller | ''; noShare: boolean; sort: string; offset: number }

export async function fetchOnbidItems(f: OnbidQuery, limit = 100): Promise<OnbidItems> {
  const qs = new URLSearchParams({ sort: f.sort, noShare: String(f.noShare), limit: String(limit), offset: String(f.offset) });
  if (f.sido) qs.set('sido', f.sido);
  if (f.type !== 'all') qs.set('type', f.type);
  if (f.q.trim()) qs.set('q', f.q.trim());
  if (f.seller) qs.set('seller', f.seller);
  return apiJson<OnbidItems>(`/api/onbid/items?${qs.toString()}`);
}

/**
 * 공매 물건 상세·입찰정보(GET /api/onbid/items/{물건관리번호}/{공매조건번호}/detail). 하루 한 번 차례로 받아 둔 것이다.
 * 아직 안 받았으면 넷 다 null, 받았는데 온비드가 자료를 주지 않았으면 *FetchedAt 만 있다. 시각은 KST 'YYYY-MM-DD HH:mm'.
 */
export interface OnbidDetailResponse {
  detail: OnbidDetail | null; bid: OnbidBidInfo | null; detailFetchedAt: string | null; bidFetchedAt: string | null;
}

export async function fetchOnbidDetail(it: Pick<OnbidItem, 'cltr_mng_no' | 'pbct_cdtn_no'>): Promise<OnbidDetailResponse> {
  return apiJson<OnbidDetailResponse>(`/api/onbid/items/${encodeURIComponent(it.cltr_mng_no)}/${it.pbct_cdtn_no}/detail`);
}

/** 신탁사 자체 공매 공고(GET /api/onbid/trust-notices) — 수도권, 최근 90일 게시분. */
export interface TrustNoticeRow { source: string; title: string; status: string; posted_on: string | null; url: string; region: string }
export interface TrustNoticeSource { source: string; last_seen_at: string | null; count: number }
export interface TrustNotices { notices: TrustNoticeRow[]; sources: TrustNoticeSource[] }

export async function fetchTrustNotices(): Promise<TrustNotices> {
  return apiJson<TrustNotices>('/api/onbid/trust-notices');
}

export interface OnbidStatRow extends AuctionStatRow { avg_bidders: number | null }
export interface OnbidStats {
  months: number; coverageFrom: string | null;
  byMonth: OnbidStatRow[]; byType: OnbidStatRow[]; bySido: OnbidStatRow[];
}

export async function fetchOnbidStats(months: number): Promise<OnbidStats> {
  return apiJson<OnbidStats>(`/api/onbid/stats?months=${months}`);
}

/** 온비드 물건 상세 페이지 — 목록 API 의 번호 네 개로 열린다(cltrScrnGrpCd 0001 = 부동산). */
export function onbidDetailUrl(it: OnbidItem): string {
  const qs = new URLSearchParams({
    cltrPrptDivCd: it.prpt_div_cd, cltrScrnGrpCd: '0001', onbidCltrno: String(it.onbid_cltr_no),
    onbidPbancNo: String(it.pbanc_no), pbctNo: String(it.pbct_no), pbctCdtnNo: String(it.pbct_cdtn_no),
  });
  return `https://www.onbid.co.kr/op/cltrpbancinf/cltrdtl/CltrDtlController/mvmnCltrDtl.do?${qs.toString()}`;
}

export interface BackendHealth {
  ok: boolean;
  service?: string;
  version?: string;
  time?: string;
  [key: string]: unknown;
}

export async function fetchBackendHealth(): Promise<BackendHealth> {
  return apiJson<BackendHealth>('/api/health');
}

export async function fetchTodayActions(limit = 20): Promise<TodayAction[]> {
  const qs = new URLSearchParams();
  qs.set('limit', String(limit));
  return apiJson<TodayAction[]>(`/api/actions/today?${qs.toString()}`);
}

export async function fetchMlReview(): Promise<MlReview> {
  return apiJson<MlReview>('/api/review/ml');
}

export async function fetchListings(params: { passedOnly?: boolean; type?: string; q?: string } = {}): Promise<ListingItem[]> {
  const qs = new URLSearchParams();
  if (params.passedOnly) qs.set('passedOnly', 'true');
  if (params.type && params.type !== 'all') qs.set('type', params.type);
  if (params.q) qs.set('q', params.q);
  return apiJson<ListingItem[]>(`/api/listings?${qs.toString()}`);
}

export async function fetchPrecisionRecommendations(limit = 5): Promise<ListingItem[]> {
  const clampedLimit = Math.max(3, Math.min(7, Math.trunc(limit) || 5));
  return apiJson<ListingItem[]>(`/api/recommendations/precision?limit=${clampedLimit}`);
}

export async function fetchDecisions(id: number): Promise<DecisionEvent[]> {
  return apiJson<DecisionEvent[]>(`/api/listings/${id}/decisions`);
}

export async function saveDecision(id: number, input: DecisionInput): Promise<DecisionEvent> {
  return apiJson<DecisionEvent>(`/api/listings/${id}/decisions`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(input),
  });
}

export function detailIdentityKey(target: ListingDetailTarget): string {
  if (target.id != null && Number.isInteger(target.id) && target.id > 0) return `listing:${target.id}`;
  const itemNo = target.itemNo?.trim() || '1';
  return `case:${target.caseNo ?? ''}/item:${itemNo}/court:${target.court ?? ''}`;
}

export function listingDetailTarget(item: Pick<ListingItem, 'id' | 'case_no' | 'item_no' | 'court'>): ListingDetailTarget {
  return { id: item.id, caseNo: item.case_no, itemNo: item.item_no, ...(item.court ? { court: item.court } : {}) };
}

export function parseDetailHash(hash: string): ListingDetailTarget | null {
  const params = new URLSearchParams(hash.replace(/^#/, ''));
  const rawId = params.get('listing');
  const id = rawId != null && /^[1-9][0-9]*$/.test(rawId) ? Number(rawId) : undefined;
  const caseNo = params.get('case')?.trim() || undefined;
  const itemNo = params.get('item')?.trim() || undefined;
  const court = params.get('court')?.trim() || undefined;
  const courtPart = court ? { court } : {};
  if (id !== undefined) return { id, ...(caseNo ? { caseNo } : {}), ...(itemNo ? { itemNo } : {}), ...courtPart };
  if (caseNo) return { caseNo, ...(itemNo ? { itemNo } : {}), ...courtPart };
  return null;
}

export function ambiguousCourts(error: unknown): string[] | null {
  if (!(error instanceof ApiError) || error.status !== 409) return null;
  const body = error.body as { error?: string; courts?: unknown } | null;
  if (!body || body.error !== 'ambiguous_court' || !Array.isArray(body.courts)) return null;
  const courts = body.courts.filter((court): court is string => typeof court === 'string' && court.trim().length > 0);
  return courts.length > 1 ? courts : null;
}

export function detailResponseMatches(target: ListingDetailTarget, response: ListingItem): boolean {
  if (target.id != null) return response.id === target.id;
  if (response.case_no !== target.caseNo) return false;
  if (target.court && response.court !== target.court) return false;
  return !target.itemNo || (response.item_no?.trim() || '1') === (target.itemNo.trim() || '1');
}

export function mergeDetailSelection(full: ListingItem, summary?: ListingItem): ListingItem {
  if (!summary || summary.id !== full.id) return full;
  return {
    ...full,
    ...(summary.precision !== undefined ? { precision: summary.precision } : {}),
    ...(summary.current_decision !== undefined ? { current_decision: summary.current_decision } : {}),
  };
}

export async function fetchDetail(target: string | ListingDetailTarget): Promise<ListingItem> {
  if (typeof target === 'string') {
    return apiJson<ListingItem>(`/api/listings/${encodeURIComponent(target)}`);
  }
  if (target.id != null) return apiJson<ListingItem>(`/api/listings/by-id/${target.id}`);
  if (!target.caseNo) throw new Error('상세 조회 식별자가 없습니다');
  const params = new URLSearchParams();
  if (target.itemNo) params.set('itemNo', target.itemNo);
  if (target.court) params.set('court', target.court);
  const query = params.toString();
  return apiJson<ListingItem>(`/api/listings/${encodeURIComponent(target.caseNo)}${query ? `?${query}` : ''}`);
}

export async function triggerJob(job: 'crawl' | 'analyze' | 'eval' | 'ingest-legal'): Promise<void> {
  const initialToken = adminToken() || promptAdminToken();
  let res = await postJob(job, initialToken);
  if (res.status === 401 && typeof window !== 'undefined') {
    localStorage.removeItem(ADMIN_TOKEN_KEY);
    const token = window.prompt('관리자 토큰이 틀렸습니다. 다시 입력하세요');
    if (token?.trim()) {
      localStorage.setItem(ADMIN_TOKEN_KEY, token.trim());
      res = await postJob(job, token.trim());
    }
  }
  if (res.status === 409) return; // 이미 실행 중이면 실패로 보지 않고 상태 polling에 맡긴다.
  if (!res.ok) {
    let detail = '';
    try {
      const body = (await res.json()) as { error?: string };
      detail = body.error ? `: ${body.error}` : '';
    } catch { /* ignore */ }
    throw new Error(`잡 실행 실패 (${res.status})${detail}`);
  }
}

const ADMIN_TOKEN_KEY = 'gyeongmae.adminToken';
function adminToken(): string {
  const envToken = import.meta.env.VITE_ADMIN_TOKEN as string | undefined;
  if (envToken?.trim()) return envToken.trim();
  if (typeof localStorage === 'undefined') return '';
  return localStorage.getItem(ADMIN_TOKEN_KEY)?.trim() ?? '';
}

function promptAdminToken(): string {
  if (typeof window === 'undefined') return '';
  const token = window.prompt('관리자 토큰을 입력하세요');
  const trimmed = token?.trim() ?? '';
  if (trimmed) localStorage.setItem(ADMIN_TOKEN_KEY, trimmed);
  return trimmed;
}

function postJob(job: 'crawl' | 'analyze' | 'eval' | 'ingest-legal', token: string): Promise<Response> {
  const headers = token ? { 'X-Admin-Token': token } : undefined;
  return fetch(`${BASE}/api/jobs/${job}`, { method: 'POST', headers });
}

export interface JobStatus { state: 'idle' | 'running' | 'ok' | 'error'; startedAt?: string; finishedAt?: string; exitCode?: number; error?: string; }
export async function fetchJobStatus(): Promise<Record<string, JobStatus>> {
  return apiJson<Record<string, JobStatus>>('/api/jobs/status');
}

export async function setFavorite(id: number, value: boolean): Promise<void> {
  const res = await fetch(`${BASE}/api/listings/${id}/favorite?value=${value}`, { method: 'POST' });
  if (!res.ok) throw new Error(`즐겨찾기 저장 실패 (${res.status})`);
}

// 현장 임장 체크리스트 메모 (매물별, 재분석에도 보존되는 사용자 입력)
export interface FieldworkNote { item_key: string; checked: boolean; note: string; updated_at?: string }

export async function fetchFieldworkNotes(id: number): Promise<FieldworkNote[]> {
  return apiJson<FieldworkNote[]>(`/api/listings/${id}/fieldwork`);
}

export async function saveFieldworkNote(id: number, itemKey: string, checked: boolean, note: string): Promise<void> {
  const res = await fetch(`${BASE}/api/listings/${id}/fieldwork`, {
    method: 'PUT',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ itemKey, checked, note }),
  });
  if (!res.ok) throw new Error(`저장 실패 (${res.status})`);
}

// 낙찰 후 관리 (매물별 1건) — 기한 계산은 shared/post-win.ts
export interface PostWinRecord {
  listing_id: number;
  won_on: string;
  winning_bid: number;
  balance_due_on: string | null;
  paid_on: string | null;
  checklist: Record<string, boolean>;
  note: string;
  updated_at: string;
}
export interface PostWinSave {
  wonOn: string;
  winningBid: number;
  balanceDueOn: string | null;
  paidOn: string | null;
  checklist: Record<string, boolean>;
  note: string;
}

export async function fetchPostWin(id: number): Promise<PostWinRecord | null> {
  return apiJson<PostWinRecord | null>(`/api/listings/${id}/post-win`);
}

export async function savePostWin(id: number, body: PostWinSave): Promise<PostWinRecord> {
  return apiJson<PostWinRecord>(`/api/listings/${id}/post-win`, {
    method: 'PUT',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(body),
  });
}

export async function deletePostWin(id: number): Promise<void> {
  await apiJson<{ ok: boolean }>(`/api/listings/${id}/post-win`, { method: 'DELETE' });
}

export interface CrawlStatus {
  date: string;        // YYYY-MM-DD
  daysAgo: number;     // 오늘 기준 경과일
  stale: boolean;      // 3일 초과 = 오래됨
  source: string;      // 'deonakchal' | 'courtauction'
  blocked: boolean;    // 최근 실행이 차단으로 끝났는지
}
export async function fetchLastCrawl(): Promise<CrawlStatus | null> {
  try {
    const res = await fetch(`${BASE}/api/crawl-runs`);
    if (!res.ok) return null;
    const runs = (await res.json()) as { started_at: string; status: string; source: string; n_found?: number; error?: string | null }[];
    // 법원경매(courtauction)가 현재 메인 소스 → 신선도·차단은 이 소스 기준으로 판단한다.
    // (더낙찰옥션은 계정 단위 차단으로 사실상 중단된 보조 소스라, 그 실패로 배너를 띄우면 오탐이 된다.)
    const court = runs.filter((r) => r.source === 'courtauction');
    const lastOk = court.find((r) => r.status === 'ok' && (r.n_found ?? 0) > 0) ?? court.find((r) => r.status === 'ok');
    if (!lastOk) {
      // 메인 소스가 최근 기록에서 한 번도 정상 수집한 적이 없음 → 차단/장애로 표시
      return { date: '없음', daysAgo: 999, stale: true, source: 'courtauction', blocked: true };
    }
    const date = lastOk.started_at.slice(0, 10);
    const daysAgo = Math.max(0, Math.floor((Date.now() - new Date(date).getTime()) / 86_400_000));
    // 차단 = 가장 최근에 "종료된" 실행이 실패(error/blocked)거나, status는 ok지만 0건.
    // 실행 중(running)은 시작 직후 n_found=0으로 기록되므로 차단으로 보면 오탐이다.
    const latestFinished = court.find((r) => r.status !== 'running');
    const blocked = latestFinished != null && (latestFinished.status !== 'ok' || (latestFinished.n_found ?? 0) === 0);
    return { date, daysAgo, stale: daysAgo > 3, source: 'courtauction', blocked };
  } catch { return null; }
}

export const won = (n: number | null | undefined): string =>
  n == null ? '-' : n.toLocaleString('ko-KR') + '원';
export const eok = (n: number | null | undefined): string =>
  n == null ? '-' : (n / 1e8).toFixed(2) + '억';
export const pct = (n: number | null | undefined): string =>
  n == null ? '-' : (n * 100).toFixed(1) + '%';

// ── v4 고도화 서비스 API (What-If / 등기부 재판정 / 대화형 애널리스트 / 유찰 대기) ──

export interface WhatIfPayload {
  bidPrice?: number;
  askingPriceCap?: number;
  capExOverride?: number;
  unpaidMgmtFeeOverride?: number;
  assumedOverride?: number;
  homeCountAfter?: number;
  isRegulatedArea?: boolean;
  isCorporation?: boolean;
  targetHoldYears?: number;
  loanLtvPct?: number;
  loanRatePct?: number;
}

export interface AnalystApiResponse {
  answer: string;
  toolsUsed: string[];
  listingId: number | null;
  caseNo: string | null;
  deterministicData: Record<string, unknown>;
  model: string;
}

export interface DocReanalysisApiResponse {
  listingId: number;
  caseNo: string;
  applied: boolean;
  diff: {
    trustChanged: boolean;
    precisionChanged: boolean;
    riskGradeChanged: boolean;
    assumedDeltaWon: number;
    hardCapDeltaWon: number | null;
    recommendedBidDeltaWon: number | null;
    resolvedReasonCodes: string[];
    newReasonCodes: string[];
    summaryLines: string[];
  };
  extracted: {
    docType: string;
    registry: unknown[];
    tenants: unknown[];
    extractionWarnings: string[];
    modelVersion: string;
  };
}

export interface NextRoundWatchlistRow {
  listing_id: number;
  court: string;
  case_no: string;
  item_no: string;
  property_type: string;
  address: string;
  sale_date: string | null;
  appraisal_value: number | null;
  min_bid_price: number | null;
  next_min_bid: number | null;
  discount_rate_pct: number | null;
  hard_cap_bid: number | null;
  projected_net_margin_pct: number | null;
  projected_after_tax_profit: number | null;
  reason: string | null;
  risk_grade: string | null;
}

export async function runWhatIf(listingId: number, payload: WhatIfPayload): Promise<AnalystApiResponse> {
  return apiJson<AnalystApiResponse>(`/api/listings/${listingId}/what-if`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(payload),
    signal: AbortSignal.timeout(45_000),
  });
}

export async function analyzeDocumentText(
  listingId: number,
  body: { docType: 'registry_pdf' | 'sale_statement' | 'survey_report'; rawText: string; apply?: boolean; useLlm?: boolean },
): Promise<DocReanalysisApiResponse> {
  return apiJson<DocReanalysisApiResponse>(`/api/listings/${listingId}/analyze-doc`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(body),
    signal: AbortSignal.timeout(130_000),
  });
}

export async function askAnalyst(body: { question: string; listingId?: number; caseNo?: string; useLlm?: boolean }): Promise<AnalystApiResponse> {
  return apiJson<AnalystApiResponse>('/api/analyst/ask', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(body),
    signal: AbortSignal.timeout(100_000),
  });
}

export async function fetchNextRoundWatchlist(limit = 20): Promise<NextRoundWatchlistRow[]> {
  return apiJson<NextRoundWatchlistRow[]>(`/api/watchlist/next-round?limit=${limit}`);
}
