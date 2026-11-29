/**
 * 대화형 Tool-Use 경매 애널리스트 오케스트레이터.
 *
 * 흐름:
 *  1) 사용자 질의에서 의도·사건번호·What-If 조건(주택수·조정지역·법인·입찰가·보유기간·임장메모) 파싱
 *  2) DB에서 매물·권리·입지·정밀평가·AVM·유찰대기 레이더를 로드하고 결정형 Tool 실행
 *  3) 결정형 Tool 실행 결과 JSON + 관련 법령/판례 RAG 를 근거로 Claude CLI 가 답변 작성
 *     (Claude CLI 미가용 시 결정형 Tool 출력을 그대로 읽기 좋게 포맷해 반환 — graceful degradation)
 */
import { spawn } from 'node:child_process';
import { CLAUDE_PRINT_ARGS } from '../../shared/claude-cli.ts';
import { query, fetchLatestAvmEstimate } from '../../shared/db.ts';
import { eok } from '../../shared/format.ts';
import type {
  InvestorProfile, Listing, LocationAnalysis, RightsAnalysisResult,
} from '../../shared/types.ts';
import type { ListingTrustResult } from '../../shared/data-trust.ts';
import type { PrecisionEvaluation } from '../precision/evaluate.ts';
import { normalizeCaseNo } from '../../crawler/normalize.ts';
import { searchLegal, searchLegalForListing } from '../legal/search.ts';
import {
  explainCounterfactual, generateFieldworkScript, parseFieldworkMemo,
  parseUserKoreanMoney, simulateWhatIf, type WhatIfOverrides,
} from './tools.ts';

export interface AnalystRequest {
  question: string;
  listingId?: number;
  caseNo?: string;
  overrides?: WhatIfOverrides;
  useLlm?: boolean;
}

export interface AnalystResponse {
  answer: string;
  toolsUsed: string[];
  listingId: number | null;
  caseNo: string | null;
  deterministicData: Record<string, unknown>;
  model: string;
}

/** 자연어 질의에서 사건번호와 What-If 조건(주택수·조정지역·법인·입찰가·보유기간)을 파싱(순수). */
export function parseQuestionIntent(question: string): {
  caseNo?: string;
  wantsWhatIf: boolean;
  wantsCounterfactual: boolean;
  wantsFieldwork: boolean;
  wantsWatchlist: boolean;
  wantsLegal: boolean;
  overrides: WhatIfOverrides;
} {
  const caseM = question.match(/(\d{4})\s*타경\s*(\d+)/);
  const caseNo = caseM ? normalizeCaseNo(`${caseM[1]}타경${caseM[2]}`) : undefined;
  const overrides: WhatIfOverrides = {};
  const profile: Partial<InvestorProfile> = {};

  const bidM = question.match(/(?:입찰가?|낙찰가?|들어가면|써서|쓰면)?\s*([0-9]+(?:\.[0-9]+)?\s*억(?:\s*[0-9,]+\s*만?원?)?)/);
  if (bidM && /입찰|낙찰|들어가|사면|얼마\s*남|세후|수익|마진/.test(question)) {
    const v = parseUserKoreanMoney(bidM[1]);
    if (v && v >= 10_000_000) overrides.bidPrice = v;
  }
  const homesM = question.match(/(\d)\s*주택/);
  if (homesM) profile.homeCountAfter = Math.max(1, parseInt(homesM[1]!, 10));
  if (/조정\s*(?:대상)?\s*지역/.test(question)) profile.isRegulatedArea = true;
  if (/법인/.test(question)) profile.isCorporation = true;
  const holdM = question.match(/(\d{1,2})\s*년\s*(?:뒤|후|보유)/);
  if (holdM) profile.targetHoldYears = Math.max(1, parseInt(holdM[1]!, 10));
  const assumedM = question.match(/(?:인수|대위변제)[^\d]{0,10}([0-9.,]+\s*억(?:\s*[0-9,]+\s*만?원?)?|[0-9,]+\s*만\s*원?)/);
  if (assumedM) {
    const v = parseUserKoreanMoney(assumedM[1]);
    if (v != null && v >= 0) overrides.assumedOverride = v;
  }

  const memo = parseFieldworkMemo(question);
  if (memo.askingPriceCap) overrides.askingPriceCap = memo.askingPriceCap;
  if (memo.capExOverride != null) overrides.capExOverride = memo.capExOverride;
  if (memo.unpaidMgmtFeeOverride != null) overrides.unpaidMgmtFeeOverride = memo.unpaidMgmtFeeOverride;
  if (memo.evictionMonthsOverride != null) overrides.evictionMonthsOverride = memo.evictionMonthsOverride;
  if (Object.keys(profile).length > 0) overrides.profile = profile;

  return {
    caseNo,
    wantsWhatIf: Object.keys(overrides).length > 0 || /얼마\s*남|세후|수익|마진|시뮬|what.?if|들어가면|낙찰받으면/i.test(question),
    wantsCounterfactual: /왜\s*(hold|보류|거절|제외|탈락|안|못)|어떻게\s*하면\s*추천|승격|해소|조건/i.test(question),
    wantsFieldwork: /임장|질문|스크립트|관리사무소|중개소|현장/.test(question),
    wantsWatchlist: /유찰\s*대기|다음\s*회차|예비\s*물건|watchlist/i.test(question),
    wantsLegal: /법|판례|대항력|유치권|전세권|가압류|대위변제|말소기준|현금청산|관리비|임차권/.test(question),
    overrides,
  };
}

async function loadListingBundle(listingId?: number, caseNo?: string) {
  if (!listingId && !caseNo) return null;
  const rows = await query<{
    id: number; case_no: string; item_no: string; court: string; address: string;
    property_type: Listing['propertyType']; appraisal_value: number; min_bid_price: number;
    fail_count: number; sale_date: string | null; area_m2: number | null;
    is_collective_building: boolean; source: Listing['source']; crawled_at: Date | string;
    rights_json: RightsAnalysisResult | null;
    loc_json: LocationAnalysis | null;
    trust_json: ListingTrustResult | null;
    precision_json: PrecisionEvaluation | null;
  }>(
    `select l.id, l.case_no, coalesce(nullif(l.item_no,''),'1') as item_no, l.court, l.address,
            l.property_type, coalesce(l.appraisal_value,0)::float8 as appraisal_value,
            coalesce(l.min_bid_price,0)::float8 as min_bid_price, coalesce(l.fail_count,0) as fail_count,
            l.sale_date::text as sale_date, l.area_m2::float8 as area_m2,
            coalesce(l.is_collective_building,false) as is_collective_building,
            l.source, l.crawled_at,
            case when r.id is null then null else jsonb_build_object(
              'caseNo', l.case_no, 'malsoBasis', r.malso_basis, 'classified', r.classified,
              'tenants', r.tenants, 'distribution', r.distribution, 'assumedAmount', coalesce(r.assumed_amount,0),
              'assumedBreakdown', coalesce(r.assumed_breakdown,'[]'::jsonb), 'maxSafeBid', r.max_safe_bid,
              'redFlags', coalesce(r.red_flags,'[]'::jsonb), 'riskGrade', r.risk_grade,
              'isClean', coalesce(r.is_clean,false), 'warnings', coalesce(r.warnings,'[]'::jsonb),
              'engineVersion', coalesce(r.engine_version,'0.2.0')
            ) end as rights_json,
            case when loc.id is null then null else jsonb_build_object(
              'caseNo', l.case_no, 'marketPrice', loc.market_price, 'comps', coalesce(loc.comps,'[]'::jsonb),
              'marketConfidence', loc.market_confidence, 'compBasis', loc.comp_basis,
              'safetyMargin', loc.safety_margin, 'expectedBidPrice', loc.expected_bid_price,
              'expectedBidBasis', loc.expected_bid_basis, 'acquisitionCost', loc.acquisition_cost,
              'building', loc.building, 'landUseFlags', loc.land_use_flags,
              'income', loc.income, 'eviction', loc.eviction, 'report', loc.report,
              'valuation', loc.report->'valuation', 'profitAnalysis', loc.report->'profitAnalysis',
              'photoInspection', loc.report->'photoInspection'
            ) end as loc_json,
            case when t.listing_id is null then null else jsonb_build_object(
              'status', t.status, 'score', t.score, 'reasonCodes', t.reason_codes,
              'checks', t.checks, 'evaluatorVersion', t.evaluator_version
            ) end as trust_json,
            case when p.listing_id is null then null else jsonb_build_object(
              'status', p.status, 'confidence', p.confidence, 'conservativeValue', p.conservative_value,
              'recommendedBid', p.recommended_bid, 'hardCapBid', p.hard_cap_bid,
              'reasonCodes', p.reason_codes, 'strengths', p.strengths, 'risks', p.risks,
              'requiredChecks', p.required_checks, 'evaluatorVersion', p.evaluator_version
            ) end as precision_json
       from gm_listings l
       left join gm_rights_analysis r on r.listing_id = l.id
       left join gm_location_analysis loc on loc.listing_id = l.id
       left join gm_data_trust t on t.listing_id = l.id
       left join gm_precision_evaluations p on p.listing_id = l.id
      where ($1::bigint is not null and l.id = $1)
         or ($1::bigint is null and l.case_no = $2)
      order by l.crawled_at desc nulls last, l.id desc
      limit 1`,
    [listingId ?? null, caseNo ?? null],
  );
  const r = rows[0];
  if (!r) return null;
  const listing: Listing = {
    caseNo: r.case_no, itemNo: r.item_no, court: r.court, address: r.address,
    propertyType: r.property_type, appraisalValue: r.appraisal_value, minBidPrice: r.min_bid_price,
    failCount: r.fail_count, saleDate: r.sale_date ?? undefined, areaM2: r.area_m2 ?? undefined,
    isCollectiveBuilding: r.is_collective_building, source: r.source,
    crawledAt: r.crawled_at instanceof Date ? r.crawled_at.toISOString() : r.crawled_at,
  };
  return {
    id: r.id,
    listing,
    rights: r.rights_json,
    location: r.loc_json,
    trust: r.trust_json,
    precision: r.precision_json,
  };
}

/** 다음 회차 유찰 대기 레이더 조회(DB report JSONB 기반). */
export async function fetchNextRoundWatchlist(limit = 10): Promise<{
  id: number; case_no: string; court: string; address: string; property_type: string;
  sale_date: string | null; min_bid_price: number; next_min_bid: number;
  hard_cap_bid: number; projected_margin_pct: number; projected_profit: number; reason: string;
}[]> {
  return query(
    `select l.id, l.case_no, l.court, l.address, l.property_type, l.sale_date::text as sale_date,
            l.min_bid_price::float8 as min_bid_price,
            (loc.report->'profitAnalysis'->'nextRound'->>'nextMinBid')::float8 as next_min_bid,
            (loc.report->'profitAnalysis'->'nextRound'->>'hardCapBid')::float8 as hard_cap_bid,
            (loc.report->'profitAnalysis'->'nextRound'->>'projectedNetMarginPct')::float8 as projected_margin_pct,
            (loc.report->'profitAnalysis'->'nextRound'->>'projectedAfterTaxProfit')::float8 as projected_profit,
            loc.report->'profitAnalysis'->'nextRound'->>'reason' as reason
       from gm_listings l
       join gm_location_analysis loc on loc.listing_id = l.id
       left join gm_rights_analysis r on r.listing_id = l.id
      where (l.sale_date is null or l.sale_date >= current_date)
        and (loc.report->'profitAnalysis'->'nextRound'->>'eligible')::boolean = true
        and coalesce(r.assumed_amount, 0) = 0
        and coalesce(r.risk_grade, '') <> 'risky'
      order by (loc.report->'profitAnalysis'->'nextRound'->>'projectedNetMarginPct')::float8 desc nulls last
      limit $1`,
    [limit],
  );
}

async function runClaudeSynthesis(prompt: string): Promise<string> {
  const out = await new Promise<string>((resolve, reject) => {
    const cp = spawn('claude', [...CLAUDE_PRINT_ARGS], { stdio: ['pipe', 'pipe', 'pipe'] });
    let stdout = '', stderr = '';
    const timer = setTimeout(() => { cp.kill('SIGKILL'); reject(new Error('claude CLI 타임아웃')); }, 90_000);
    cp.stdout.on('data', (d) => (stdout += d));
    cp.stderr.on('data', (d) => (stderr += d));
    cp.on('error', reject);
    cp.on('close', (code) => {
      clearTimeout(timer);
      if (code !== 0) return reject(new Error(`claude exit ${code}: ${stderr.slice(0, 200)}`));
      resolve(stdout);
    });
    cp.stdin.write(prompt);
    cp.stdin.end();
  });
  const env = JSON.parse(out) as { result?: string; is_error?: boolean };
  if (env.is_error) throw new Error('claude envelope error');
  return (env.result ?? out).trim();
}

/** 대화형 Tool-Use 경매 애널리스트 진입점. */
export async function askAuctionAnalyst(req: AnalystRequest): Promise<AnalystResponse> {
  const intent = parseQuestionIntent(req.question);
  const toolsUsed: string[] = [];
  const deterministicData: Record<string, unknown> = {};
  const fallbackLines: string[] = [];

  const bundle = await loadListingBundle(req.listingId, req.caseNo ?? intent.caseNo);
  if (bundle) {
    toolsUsed.push('get_listing_context');
    const avm = await fetchLatestAvmEstimate(bundle.listing.court, bundle.listing.caseNo, bundle.listing.itemNo ?? '1', bundle.listing.saleDate);
    deterministicData.listing = {
      id: bundle.id,
      caseNo: bundle.listing.caseNo,
      court: bundle.listing.court,
      address: bundle.listing.address,
      propertyType: bundle.listing.propertyType,
      appraisalValue: bundle.listing.appraisalValue,
      minBidPrice: bundle.listing.minBidPrice,
      saleDate: bundle.listing.saleDate,
      marketPrice: bundle.location?.marketPrice,
      avm: avm ? { value: avm.value, valueLow: avm.value_low, basis: avm.basis } : null,
      precision: bundle.precision,
      riskGrade: bundle.rights?.riskGrade,
      assumedAmount: bundle.rights?.assumedAmount,
    };
    fallbackLines.push(`🏛 ${bundle.listing.caseNo} (${bundle.listing.court}) · ${bundle.listing.address}`);

    if (bundle.rights && bundle.location) {
      if (intent.wantsWhatIf || req.overrides) {
        toolsUsed.push('simulate_what_if');
        const mergedOverrides: WhatIfOverrides = {
          ...intent.overrides,
          ...(req.overrides ?? {}),
          profile: { ...(intent.overrides.profile ?? {}), ...(req.overrides?.profile ?? {}) },
        };
        const wf = simulateWhatIf({
          listing: bundle.listing,
          rights: bundle.rights,
          location: bundle.location,
          overrides: mergedOverrides,
        });
        deterministicData.whatIf = wf;
        fallbackLines.push(...wf.summaryLines);
      }

      if (intent.wantsCounterfactual || (!intent.wantsWhatIf && !intent.wantsFieldwork)) {
        toolsUsed.push('explain_counterfactual');
        const cf = explainCounterfactual({
          listing: bundle.listing,
          rights: bundle.rights,
          location: bundle.location,
          trust: bundle.trust,
          precision: bundle.precision,
        });
        deterministicData.counterfactual = cf;
        fallbackLines.push(`📌 판정 분석: ${cf.summary}`);
      }

      if (intent.wantsFieldwork) {
        toolsUsed.push('generate_fieldwork_script');
        const fw = generateFieldworkScript(bundle.listing, bundle.rights, bundle.location);
        deterministicData.fieldworkScript = fw;
        for (const s of fw) {
          fallbackLines.push(`📞 [${s.target}] ${s.title}`);
          for (const q of s.questions) fallbackLines.push(`  · ${q}`);
        }
      }

      if (intent.wantsLegal) {
        toolsUsed.push('search_legal_rag');
        const chunks = await searchLegalForListing(bundle.rights, bundle.location.report?.checklist ?? [], [], 6).catch(() => []);
        deterministicData.legalRag = chunks;
      }
    }
  } else if (intent.wantsLegal) {
    toolsUsed.push('search_legal_rag');
    const chunks = await searchLegal(req.question, 6).catch(() => []);
    deterministicData.legalRag = chunks;
    if (chunks.length) {
      fallbackLines.push('⚖️ 관련 법령·판례:');
      for (const c of chunks.slice(0, 3)) fallbackLines.push(`  · ${c.lawName} ${c.article}: ${c.content.slice(0, 140)}`);
    }
  }

  if (intent.wantsWatchlist || (!bundle && /추천|유찰|후보|뭐\s*볼까/.test(req.question))) {
    toolsUsed.push('find_next_round_watchlist');
    const wl = await fetchNextRoundWatchlist(8).catch(() => []);
    deterministicData.nextRoundWatchlist = wl;
    if (wl.length) {
      fallbackLines.push(`🔭 다음 회차 유찰 대기 후보 (${wl.length}건):`);
      for (const w of wl.slice(0, 5)) {
        fallbackLines.push(`  · ${w.case_no} ${w.address.slice(0, 20)} | 다음 최저 ${eok(w.next_min_bid)} ≤ 상한 ${eok(w.hard_cap_bid)} (예상 세후마진 ${w.projected_margin_pct}%)`);
      }
    } else {
      fallbackLines.push('🔭 현재 조건을 충족하는 다음 회차 유찰 대기 후보가 없습니다.');
    }
  }

  if (req.useLlm !== false) {
    const prompt = [
      '당신은 대한민국 부동산 경매 개인 투자자 전담 AI 애널리스트입니다.',
      '[원칙]',
      '1) 아래 [결정형 도구 실행 결과]의 수치와 법령/판례만 그대로 인용해 답하라. 절대 숫자를 새로 암산하거나 조문을 지어내지 말 것.',
      '2) 법률자문이 아닌 참고용 정보임을 유지하고, 등기부·현장 직접 확인이 필요한 항목을 분명히 구분하라.',
      '3) 한국어로 간결하고 실전적으로(불릿 4~8개 이내) 답하라.',
      '',
      `[사용자 질문] ${req.question}`,
      `[호출된 도구] ${toolsUsed.join(', ') || '없음'}`,
      `[결정형 도구 실행 결과(JSON)]\n${JSON.stringify(deterministicData).slice(0, 12_000)}`,
    ].join('\n');
    try {
      const answer = await runClaudeSynthesis(prompt);
      if (answer) {
        return {
          answer,
          toolsUsed,
          listingId: bundle?.id ?? null,
          caseNo: bundle?.listing.caseNo ?? intent.caseNo ?? null,
          deterministicData,
          model: 'claude-cli(subscription)',
        };
      }
    } catch { /* 결정형 폴백으로 전환 */ }
  }

  return {
    answer: fallbackLines.join('\n') || '조회할 사건번호(예: 2025타경101607)나 조건을 함께 입력해 주세요.',
    toolsUsed,
    listingId: bundle?.id ?? null,
    caseNo: bundle?.listing.caseNo ?? intent.caseNo ?? null,
    deterministicData,
    model: 'deterministic-tools',
  };
}
