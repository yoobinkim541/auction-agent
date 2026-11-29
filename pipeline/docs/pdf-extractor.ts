/**
 * 등기부등본·매각물건명세서·현황조사서 PDF/텍스트 구조화 추출 → 결정형 엔진 즉시 재판정 파이프라인.
 *
 * 설계 원칙:
 *  1) LLM(Claude CLI)은 비정형 원문 → 정형 JSON(RegistryEntry[] / Tenant[] / 특이사항) 추출만 수행한다.
 *  2) 모든 추출 항목은 원문 인용 스팬(evidenceQuote)을 강제하며, 정규식 파서와 교차 검증한다.
 *     금액/날짜 불일치 시 fail-closed(depositParseFailed / extractionWarnings)로 격리한다.
 *  3) 최종 인수·소멸·신뢰·정밀판정·세후순차익은 100% 결정형 엔진이 재계산하고 Before/After Diff를 반환한다.
 */
import { spawn } from 'node:child_process';
import { readFile } from 'node:fs/promises';
import { CLAUDE_PRINT_ARGS } from '../../shared/claude-cli.ts';
import type {
  Listing, LocationAnalysis, RegistryEntry, RightsAnalysisResult, RightsInput, Tenant,
} from '../../shared/types.ts';
import { mapRightKind, parseKoreanDate, parseKoreanMoney } from '../../crawler/normalize.ts';
import { analyzeRights, solveBidAwareMaxSafeBid } from '../rights/engine.ts';
import { buildListingTrustInput, buildPrecisionInput } from '../precision/input.ts';
import { evaluatePrecision, type PrecisionEvaluation } from '../precision/evaluate.ts';
import { evaluateListingTrust, type ListingTrustResult } from '../../shared/data-trust.ts';
import { acquisitionTaxRate, computeAcquisitionCost } from '../cost/acquisition.ts';
import { analyzeProfitAndBids, DEFAULT_INVESTOR_PROFILE } from '../cost/profit-engine.ts';
import { analyzeEviction } from '../eviction/index.ts';
import { buildReport } from '../report/build.ts';

export type ExtractableDocType = 'registry_pdf' | 'sale_statement' | 'survey_report';

export interface ExtractedLegalDoc {
  docType: ExtractableDocType;
  registry: RegistryEntry[];
  tenants: Tenant[];
  statementSeniorDate?: string;
  demandDeadline?: string;
  specialConditions: string[];
  unpaidMgmtFeeWon?: number | null;
  notes: string[];
  extractionWarnings: string[];
  modelVersion: string;
}

const MAX_REASONABLE_AMOUNT = 100_000_000_000;

/** PDF 파일에서 텍스트 추출(pdftotext 우선, 텍스트 파일이면 UTF-8 직접 읽기). */
export async function extractTextFromPdfFile(filePath: string): Promise<string> {
  if (/\.txt$|\.md$/i.test(filePath)) {
    return readFile(filePath, 'utf8');
  }
  const pdftotext = await new Promise<string | null>((resolve) => {
    const cp = spawn('pdftotext', ['-layout', filePath, '-'], { stdio: ['ignore', 'pipe', 'pipe'] });
    let out = '';
    const timer = setTimeout(() => { cp.kill('SIGKILL'); resolve(null); }, 30_000);
    cp.stdout.on('data', (d) => (out += d));
    cp.on('error', () => { clearTimeout(timer); resolve(null); });
    cp.on('close', (code) => { clearTimeout(timer); resolve(code === 0 && out.trim() ? out : null); });
  });
  if (pdftotext) return pdftotext;
  const raw = await readFile(filePath);
  // 텍스트 레이어가 직접 노출된 경우만 최소 폴백
  const str = raw.toString('utf8');
  if (/[가-힣]{10,}/.test(str)) return str;
  throw new Error('PDF 텍스트 추출 실패 — pdftotext(poppler-utils)를 설치하거나 텍스트를 직접 전달하세요.');
}

/** 구조화 추출 프롬프트 생성(순수). */
export function buildDocExtractionPrompt(docType: ExtractableDocType, rawText: string): string {
  const label = docType === 'registry_pdf'
    ? '등기사항전부증명서(갑구/을구)'
    : docType === 'sale_statement'
      ? '매각물건명세서'
      : '현황조사서';
  return [
    `당신은 대한민국 법원 경매 ${label} 원문에서 권리·임차인 데이터를 정형 JSON으로 추출하는 파서입니다.`,
    '[엄격 원칙]',
    '1) 절대 법적 결론(인수/소멸/대항력 유무)을 단정하지 말고 원문에 기재된 사실(권리종류, 접수일, 금액, 전입일, 확정일자, 배당요구, 점유여부)만 추출하라.',
    '2) 모든 registry 및 tenants 항목에 원문 문장 그대로인 evidenceQuote 를 반드시 포함하라.',
    '3) 날짜는 YYYY-MM-DD, 금액은 정수 원(예: 1억5천만원 → 150000000). 불명확하거나 숫자를 확신할 수 없으면 null로 두고 extractionWarnings에 남겨라.',
    '4) 갑구 소유권이전(soyugwon) 이전의 전 소유자 (가)압류는 isPreviousOwner:true 로 표기하라.',
    '5) 임차권등기명령 임차인은 hasLeaseRegistration:true, 상가 임차인은 isCommercial:true 로 표기하라.',
    '',
    '## 원문 텍스트',
    rawText.slice(0, 14_000),
    '',
    '아래 JSON 객체 **하나만** 출력하라(마크다운/코드펜스/설명 금지):',
    '{"registry":[{"section":"gabgu"|"eulgu","rankNo":1,"kind":"근저당권 등 원문표기","holder":"권리자","amount":150000000,"receiptDate":"2020-01-15","receiptNo":1234,"demandedDistribution":false,"isPreviousOwner":false,"evidenceQuote":"원문발췌"}],"tenants":[{"name":"임차인명","occupancyDate":"2019-01-01","moveInDate":"2019-01-01","fixedDate":"2019-01-02","deposit":100000000,"monthlyRent":0,"demandedDistribution":true,"demandDate":"2025-02-01","occupied":true,"hasLeaseRegistration":false,"isCommercial":false,"evidenceQuote":"원문발췌"}],"statementSeniorDate":"YYYY-MM-DD or null","demandDeadline":"YYYY-MM-DD or null","specialConditions":["특별매각조건"],"unpaidMgmtFeeWon":null,"notes":["핵심 비고"],"extractionWarnings":[]}',
  ].join('\n');
}

/**
 * 추출 결과 이중 교차 검증(순수, fail-closed).
 * - 날짜는 parseKoreanDate 검증
 * - 금액은 evidenceQuote 내 원문 금액(parseKoreanMoney)과 교차 대조
 * - 비정상 금액/불일치 시 depositParseFailed=true + extractionWarnings 기록
 */
export function crossValidateExtraction(
  docType: ExtractableDocType,
  rawObj: unknown,
  modelVersion: string,
): ExtractedLegalDoc {
  const o = (rawObj && typeof rawObj === 'object' ? rawObj : {}) as Record<string, unknown>;
  const warnings: string[] = Array.isArray(o.extractionWarnings)
    ? o.extractionWarnings.map((x) => String(x ?? '').trim()).filter(Boolean)
    : [];

  const registry: RegistryEntry[] = [];
  if (Array.isArray(o.registry)) {
    for (const item of o.registry) {
      if (!item || typeof item !== 'object') continue;
      const r = item as Record<string, unknown>;
      const receiptDate = parseKoreanDate(typeof r.receiptDate === 'string' ? r.receiptDate : undefined);
      if (!receiptDate) {
        warnings.push(`등기 항목 접수일 파싱 실패: ${String(r.evidenceQuote ?? r.kind ?? '').slice(0, 80)}`);
        continue;
      }
      const rawKind = String(r.kind ?? '').trim();
      const kind = mapRightKind(rawKind);
      const quote = typeof r.evidenceQuote === 'string' ? r.evidenceQuote.trim().slice(0, 300) : undefined;
      let amount = typeof r.amount === 'number' && Number.isSafeInteger(r.amount) && r.amount >= 0 && r.amount <= MAX_REASONABLE_AMOUNT
        ? r.amount
        : undefined;
      if (amount != null && quote) {
        const quotedMoney = parseKoreanMoney(quote);
        if (quotedMoney != null && quotedMoney > 0 && Math.abs(quotedMoney - amount) / Math.max(quotedMoney, amount) > 0.15) {
          warnings.push(`등기 금액 교차검증 불일치(LLM ${amount.toLocaleString('ko-KR')}원 vs 원문 ${quotedMoney.toLocaleString('ko-KR')}원) — 원문 확인 필요`);
          amount = Math.max(amount, quotedMoney); // 보수적으로 큰 값
        }
      }
      registry.push({
        rankNo: typeof r.rankNo === 'number' && Number.isFinite(r.rankNo) ? r.rankNo : undefined,
        section: r.section === 'gabgu' || r.section === 'eulgu' ? r.section : undefined,
        kind,
        holder: typeof r.holder === 'string' ? r.holder.trim() || undefined : undefined,
        amount,
        receiptDate,
        receiptNo: typeof r.receiptNo === 'number' && Number.isFinite(r.receiptNo) ? r.receiptNo : undefined,
        demandedDistribution: r.demandedDistribution === true,
        isPreviousOwner: r.isPreviousOwner === true ? true : undefined,
        evidenceQuote: quote,
        raw: quote ?? rawKind,
      });
    }
  }

  const tenants: Tenant[] = [];
  if (Array.isArray(o.tenants)) {
    for (const item of o.tenants) {
      if (!item || typeof item !== 'object') continue;
      const t = item as Record<string, unknown>;
      const quote = typeof t.evidenceQuote === 'string' ? t.evidenceQuote.trim().slice(0, 300) : undefined;
      const rawDep = typeof t.deposit === 'number' ? t.deposit : null;
      let deposit = rawDep != null && Number.isSafeInteger(rawDep) && rawDep >= 0 && rawDep <= MAX_REASONABLE_AMOUNT ? rawDep : 0;
      let depositParseFailed = rawDep == null || !Number.isSafeInteger(rawDep) || rawDep < 0 || rawDep > MAX_REASONABLE_AMOUNT;

      // 원문 인용에 보증금 금액이 명시되어 있으면 교차 검증
      if (quote && !depositParseFailed && deposit > 0) {
        const moneyMatches = [...quote.matchAll(/(?:보증금|전세금)\s*[:：]?\s*([0-9억만천,\s]+원?)/g)];
        if (moneyMatches.length > 0) {
          const parsedQuoteAmt = parseKoreanMoney(moneyMatches[0]![1]);
          if (parsedQuoteAmt != null && parsedQuoteAmt > 0 && Math.abs(parsedQuoteAmt - deposit) / Math.max(parsedQuoteAmt, deposit) > 0.1) {
            warnings.push(`임차인 보증금 교차검증 불일치(LLM ${deposit.toLocaleString('ko-KR')}원 vs 원문 ${parsedQuoteAmt.toLocaleString('ko-KR')}원) — 파싱 실패로 보수 격리`);
            depositParseFailed = true;
            deposit = 0;
          }
        }
      }
      if (depositParseFailed && quote && /보증금\s*(?:없음|0원|해당\s*없음)/.test(quote)) {
        depositParseFailed = false;
        deposit = 0;
      }

      tenants.push({
        name: typeof t.name === 'string' ? t.name.trim() || undefined : undefined,
        occupancyDate: parseKoreanDate(typeof t.occupancyDate === 'string' ? t.occupancyDate : undefined),
        moveInDate: parseKoreanDate(typeof t.moveInDate === 'string' ? t.moveInDate : undefined),
        fixedDate: parseKoreanDate(typeof t.fixedDate === 'string' ? t.fixedDate : undefined),
        deposit,
        depositParseFailed,
        monthlyRent: typeof t.monthlyRent === 'number' && Number.isFinite(t.monthlyRent) && t.monthlyRent > 0 ? Math.round(t.monthlyRent) : undefined,
        demandedDistribution: t.demandedDistribution === true,
        demandDate: parseKoreanDate(typeof t.demandDate === 'string' ? t.demandDate : undefined),
        occupied: t.occupied !== false,
        hasLeaseRegistration: t.hasLeaseRegistration === true ? true : undefined,
        isCommercial: t.isCommercial === true ? true : undefined,
        evidenceQuote: quote,
        raw: quote,
      });
    }
  }

  const specialConditions = Array.isArray(o.specialConditions)
    ? o.specialConditions.map((x) => String(x ?? '').trim()).filter(Boolean)
    : [];
  const notes = Array.isArray(o.notes)
    ? o.notes.map((x) => String(x ?? '').trim()).filter(Boolean)
    : [];
  const unpaidMgmtFeeWon = typeof o.unpaidMgmtFeeWon === 'number' && Number.isFinite(o.unpaidMgmtFeeWon) && o.unpaidMgmtFeeWon >= 0
    ? Math.round(o.unpaidMgmtFeeWon)
    : null;

  return {
    docType,
    registry,
    tenants,
    statementSeniorDate: parseKoreanDate(typeof o.statementSeniorDate === 'string' ? o.statementSeniorDate : undefined),
    demandDeadline: parseKoreanDate(typeof o.demandDeadline === 'string' ? o.demandDeadline : undefined),
    specialConditions,
    unpaidMgmtFeeWon,
    notes: [...specialConditions, ...notes],
    extractionWarnings: [...new Set(warnings)],
    modelVersion,
  };
}

/**
 * 결정형 휴리스틱 폴백 추출기(LLM 오프라인·실패 시 또는 교차 검증용).
 * 등기부등본 갑구/을구 줄과 명세서 임차인·최선순위설정을 정규식으로 추출한다.
 */
export function extractLegalDocHeuristic(docType: ExtractableDocType, rawText: string): ExtractedLegalDoc {
  const lines = rawText.split(/\r?\n/).map((l) => l.trim()).filter(Boolean);
  const registry: RegistryEntry[] = [];
  const tenants: Tenant[] = [];
  const notes: string[] = [];
  let statementSeniorDate: string | undefined;
  let section: 'gabgu' | 'eulgu' | undefined;

  for (const line of lines) {
    if (/【?\s*갑\s*구\s*】?/.test(line)) { section = 'gabgu'; continue; }
    if (/【?\s*을\s*구\s*】?/.test(line)) { section = 'eulgu'; continue; }

    const seniorM = line.match(/최선순위\s*설정(?:일자)?\s*[:：]?\s*(\d{4}[년.\-\s]+\d{1,2}[월.\-\s]+\d{1,2})/);
    if (seniorM) {
      statementSeniorDate = parseKoreanDate(seniorM[1]) ?? statementSeniorDate;
    }

    const dateM = line.match(/(\d{4}\s*[년.\-]\s*\d{1,2}\s*[월.\-]\s*\d{1,2})/);
    const kind = mapRightKind(line);
    if (dateM && kind !== 'other') {
      const iso = parseKoreanDate(dateM[1]);
      if (iso) {
        const amtM = line.match(/(?:채권최고액|전세금|청구금액|보증금|금)\s*[:：]?\s*([0-9억만천,\s]+원?)/);
        const amount = amtM ? (parseKoreanMoney(amtM[1]) ?? undefined) : undefined;
        registry.push({
          section,
          kind,
          receiptDate: iso,
          amount,
          demandedDistribution: /배당요구/.test(line),
          isPreviousOwner: /전\s*소유자/.test(line) ? true : undefined,
          evidenceQuote: line.slice(0, 260),
          raw: line.slice(0, 260),
        });
      }
    }

    if (/임차인|전입일|보증금/.test(line) && /전입/.test(line)) {
      const moveInM = line.match(/(?:전입일자|전입일)\s*[:：]?\s*(\d{4}[년.\-\s]+\d{1,2}[월.\-\s]+\d{1,2})/);
      const fixedM = line.match(/확정일자\s*[:：]?\s*(\d{4}[년.\-\s]+\d{1,2}[월.\-\s]+\d{1,2})/);
      const depM = line.match(/(?:임대차보증금|임차보증금|보증금)\s*[:：]?\s*([0-9억만천,\s]+원?)/);
      const dep = depM ? parseKoreanMoney(depM[1]) : null;
      const moveIn = moveInM ? parseKoreanDate(moveInM[1]) : undefined;
      if (moveIn || dep != null) {
        tenants.push({
          moveInDate: moveIn,
          occupancyDate: moveIn,
          fixedDate: fixedM ? parseKoreanDate(fixedM[1]) : undefined,
          deposit: dep ?? 0,
          depositParseFailed: dep == null,
          demandedDistribution: /배당요구\s*(?:함|있음|완료|O|○)/.test(line),
          occupied: !/미점유|퇴거/.test(line),
          hasLeaseRegistration: /임차권\s*등기/.test(line) ? true : undefined,
          isCommercial: /상가|점포|사업자등록/.test(line) ? true : undefined,
          evidenceQuote: line.slice(0, 260),
          raw: line.slice(0, 260),
        });
      }
    }

    if (/유치권|법정지상권|대지권\s*미등기|토지별도등기|위반건축물|체납\s*관리비|관리비\s*미납|현금청산|재매각|지분\s*매각/.test(line)) {
      notes.push(line.slice(0, 260));
    }
  }

  return {
    docType,
    registry,
    tenants,
    statementSeniorDate,
    specialConditions: [],
    unpaidMgmtFeeWon: null,
    notes,
    extractionWarnings: [],
    modelVersion: 'heuristic-v1',
  };
}

/** Claude CLI를 통한 원문 구조화 추출(실패 시 휴리스틱 폴백). */
export async function extractLegalDocWithLlm(
  docType: ExtractableDocType,
  rawText: string,
  opts: { useLlm?: boolean; timeoutMs?: number } = {},
): Promise<ExtractedLegalDoc> {
  if (opts.useLlm === false) {
    return extractLegalDocHeuristic(docType, rawText);
  }
  const prompt = buildDocExtractionPrompt(docType, rawText);
  try {
    const out = await new Promise<string>((resolve, reject) => {
      const cp = spawn('claude', [...CLAUDE_PRINT_ARGS], { stdio: ['pipe', 'pipe', 'pipe'] });
      let stdout = '', stderr = '';
      const timer = setTimeout(() => { cp.kill('SIGKILL'); reject(new Error('claude CLI 타임아웃')); }, opts.timeoutMs ?? 120_000);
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
    let text = (env.result ?? out).trim().replace(/^```(?:json)?\s*/i, '').replace(/\s*```$/i, '');
    const s = text.indexOf('{');
    const e = text.lastIndexOf('}');
    if (s >= 0 && e > s) text = text.slice(s, e + 1);
    return crossValidateExtraction(docType, JSON.parse(text), 'claude-cli(subscription)');
  } catch (err) {
    const fallback = extractLegalDocHeuristic(docType, rawText);
    fallback.extractionWarnings.push(`LLM 추출 불가로 규칙 폴백 사용: ${err instanceof Error ? err.message : String(err)}`);
    return fallback;
  }
}

export interface ReanalysisDiff {
  trustChanged: boolean;
  precisionChanged: boolean;
  riskGradeChanged: boolean;
  assumedDeltaWon: number;
  hardCapDeltaWon: number | null;
  recommendedBidDeltaWon: number | null;
  resolvedReasonCodes: string[];
  newReasonCodes: string[];
  summaryLines: string[];
}

export interface ReanalysisOutcome {
  extracted: ExtractedLegalDoc;
  before: {
    rights: RightsAnalysisResult;
    trust: ListingTrustResult;
    precision: PrecisionEvaluation;
  };
  after: {
    rights: RightsAnalysisResult;
    trust: ListingTrustResult;
    precision: PrecisionEvaluation;
    location: LocationAnalysis;
  };
  diff: ReanalysisDiff;
}

/**
 * 추출된 법률 문서를 기존 매물 상태에 병합하고 100% 결정형 엔진으로 즉시 재판정 → Before/After Diff 생성(순수).
 */
export function reanalyzeWithExtractedDoc(args: {
  listing: Listing;
  existingRightsInput: RightsInput;
  existingRights: RightsAnalysisResult;
  existingLocation: LocationAnalysis;
  existingDocuments: readonly unknown[];
  extracted: ExtractedLegalDoc;
  avmEstimate?: { value: number | null; valueLow: number | null } | null;
  nowIso?: string;
}): ReanalysisOutcome {
  const nowIso = args.nowIso ?? new Date().toISOString();

  // 1) Before 스냅샷 재계산(동일 기준으로 정확 비교)
  const beforeTrust = evaluateListingTrust(buildListingTrustInput({
    listing: args.listing,
    rights: args.existingRights,
    location: args.existingLocation,
    documents: args.existingDocuments,
    rightsAnalyzedAt: nowIso,
    locationAnalyzedAt: nowIso,
  }), new Date(nowIso));
  const beforePrecision = evaluatePrecision(buildPrecisionInput({
    listing: args.listing,
    rights: args.existingRights,
    location: args.existingLocation,
    trustStatus: beforeTrust.status,
    avmEstimate: args.avmEstimate,
  }));

  // 2) 추출 문서 병합 (신규 등기/임차인이 비어 있지 않으면 우선 대체, 비고는 합집합)
  const mergedRegistry = args.extracted.registry.length > 0
    ? args.extracted.registry
    : args.existingRightsInput.registry;
  const mergedTenants = args.extracted.tenants.length > 0
    ? args.extracted.tenants
    : args.existingRightsInput.tenants;
  const mergedNotes = [...new Set([
    ...(args.existingRightsInput.notes ?? []),
    ...args.extracted.notes,
  ])];
  const mergedInput: RightsInput = {
    listing: {
      ...args.existingRightsInput.listing,
      demandDeadline: args.extracted.demandDeadline ?? args.existingRightsInput.listing.demandDeadline,
    },
    registry: mergedRegistry,
    landRegistry: args.existingRightsInput.landRegistry,
    tenants: mergedTenants,
    statementSeniorDate: args.extracted.statementSeniorDate ?? args.existingRightsInput.statementSeniorDate,
    notes: mergedNotes,
  };

  // 3) 결정형 엔진 재실행
  const afterRights = analyzeRights(mergedInput);
  if (args.extracted.extractionWarnings.length > 0) {
    afterRights.warnings.push(...args.extracted.extractionWarnings.map((w) => `[문서추출] ${w}`));
  }

  const afterLocation: LocationAnalysis = { ...args.existingLocation };
  const bidForCost = afterLocation.acquisitionCost?.bidPrice ?? afterLocation.expectedBidPrice ?? args.listing.minBidPrice;
  const bidBasis = afterLocation.acquisitionCost?.bidBasis ?? '문서 재분석 기준가';
  const tenantParseFailed = afterRights.tenants.some((t) => t.tenant.depositParseFailed);

  if (!tenantParseFailed) {
    afterLocation.acquisitionCost = computeAcquisitionCost({
      propertyType: args.listing.propertyType,
      address: args.listing.address,
      areaM2: args.listing.areaM2,
      bidPrice: bidForCost,
      bidBasis,
      moveOutCost: afterLocation.acquisitionCost?.moveOutCost,
      assumedAmount: afterRights.assumedAmount,
      marketPrice: afterLocation.marketPrice,
      etcCost: args.extracted.unpaidMgmtFeeWon ?? 0,
      taxOptions: { homeCountAfter: DEFAULT_INVESTOR_PROFILE.homeCountAfter, officetelAsHouse: false },
    });
    if (afterLocation.marketPrice && afterLocation.marketPrice > 0) {
      const solved = solveBidAwareMaxSafeBid({
        rightsInput: mergedInput,
        conservativeValue: afterLocation.marketPrice,
        targetMarginPct: 0.1,
        taxRatePctAtBid: (b) => acquisitionTaxRate(args.listing.propertyType, b, args.listing.areaM2 ?? 0, { homeCountAfter: 1 }).totalRatePct,
        fixedNonTaxCosts: afterLocation.acquisitionCost.moveOutCost + afterLocation.acquisitionCost.bondCost + afterLocation.acquisitionCost.etcCost,
      });
      afterRights.maxSafeBid = solved.maxSafeBid;
    }
  } else {
    afterRights.maxSafeBid = null;
  }

  afterLocation.eviction = analyzeEviction(afterRights, args.listing.areaM2, mergedNotes);
  afterLocation.report = buildReport({
    rights: afterRights,
    loc: afterLocation,
    listing: args.listing,
    notes: mergedNotes,
    scanText: mergedNotes.join(' '),
    dataGap: null,
  });

  if (!tenantParseFailed && afterLocation.marketPrice && afterLocation.marketPrice > 0) {
    afterLocation.profitAnalysis = analyzeProfitAndBids({
      propertyType: args.listing.propertyType,
      court: args.listing.court,
      address: args.listing.address,
      areaM2: args.listing.areaM2,
      minBidPrice: args.listing.minBidPrice,
      expectedBidPrice: afterLocation.expectedBidPrice ?? null,
      hardCapBid: afterRights.maxSafeBid,
      exitMarketValue: afterLocation.valuation?.timeWeightedPrice ?? afterLocation.marketPrice,
      worstCaseValue: afterLocation.valuation?.dualAnchorConservativeValue ?? afterLocation.marketPrice,
      evictionMonthsHigh: afterLocation.eviction.monthsHigh,
      notes: mergedNotes,
      liquidityHaircutPct: afterLocation.valuation?.liquidityHaircutPct ?? 0.05,
      rightsInput: mergedInput,
    });
    afterLocation.report.profitAnalysis = afterLocation.profitAnalysis;
  }

  const afterDocs = [...args.existingDocuments, { docType: args.extracted.docType, itemNo: args.listing.itemNo ?? '1' }];
  const afterTrust = evaluateListingTrust(buildListingTrustInput({
    listing: args.listing,
    rights: afterRights,
    location: afterLocation,
    documents: afterDocs,
    rightsAnalyzedAt: nowIso,
    locationAnalyzedAt: nowIso,
  }), new Date(nowIso));
  const afterPrecision = evaluatePrecision(buildPrecisionInput({
    listing: args.listing,
    rights: afterRights,
    location: afterLocation,
    trustStatus: afterTrust.status,
    avmEstimate: args.avmEstimate,
  }));

  // 4) Diff 계산
  const beforeCodes = new Set([...beforeTrust.reasonCodes, ...beforePrecision.reasonCodes]);
  const afterCodes = new Set([...afterTrust.reasonCodes, ...afterPrecision.reasonCodes]);
  const resolvedReasonCodes = [...beforeCodes].filter((c) => !afterCodes.has(c));
  const newReasonCodes = [...afterCodes].filter((c) => !beforeCodes.has(c));
  const assumedDeltaWon = afterRights.assumedAmount - args.existingRights.assumedAmount;
  const hardCapDeltaWon = (afterPrecision.hardCapBid != null && beforePrecision.hardCapBid != null)
    ? afterPrecision.hardCapBid - beforePrecision.hardCapBid
    : null;
  const recommendedBidDeltaWon = (afterPrecision.recommendedBid != null && beforePrecision.recommendedBid != null)
    ? afterPrecision.recommendedBid - beforePrecision.recommendedBid
    : null;

  const summaryLines: string[] = [
    `신뢰상태: ${beforeTrust.status} → ${afterTrust.status} (등기 ${args.existingRights.classified.length}건 → ${afterRights.classified.length}건 · 임차인 ${args.existingRights.tenants.length}명 → ${afterRights.tenants.length}명)`,
    `정밀판정: ${beforePrecision.status} → ${afterPrecision.status} (위험등급 ${args.existingRights.riskGrade} → ${afterRights.riskGrade})`,
    `인수금액: ${args.existingRights.assumedAmount.toLocaleString('ko-KR')}원 → ${afterRights.assumedAmount.toLocaleString('ko-KR')}원 (${assumedDeltaWon >= 0 ? '+' : ''}${assumedDeltaWon.toLocaleString('ko-KR')}원)`,
    `입찰상한: ${beforePrecision.hardCapBid?.toLocaleString('ko-KR') ?? '미산정'}원 → ${afterPrecision.hardCapBid?.toLocaleString('ko-KR') ?? '미산정'}원`,
  ];
  if (resolvedReasonCodes.length > 0) summaryLines.push(`해소된 보류/거절 사유: ${resolvedReasonCodes.join(', ')}`);
  if (newReasonCodes.length > 0) summaryLines.push(`신규 탐지 사유: ${newReasonCodes.join(', ')}`);

  return {
    extracted: args.extracted,
    before: { rights: args.existingRights, trust: beforeTrust, precision: beforePrecision },
    after: { rights: afterRights, trust: afterTrust, precision: afterPrecision, location: afterLocation },
    diff: {
      trustChanged: beforeTrust.status !== afterTrust.status,
      precisionChanged: beforePrecision.status !== afterPrecision.status,
      riskGradeChanged: args.existingRights.riskGrade !== afterRights.riskGrade,
      assumedDeltaWon,
      hardCapDeltaWon,
      recommendedBidDeltaWon,
      resolvedReasonCodes,
      newReasonCodes,
      summaryLines,
    },
  };
}
