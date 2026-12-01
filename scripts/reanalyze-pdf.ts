/**
 * 등기부등본·매각물건명세서·현황조사서 PDF/텍스트 즉시 재판정 CLI.
 *
 * 사용:
 *   npm run reanalyze:pdf -- --listing-id=123 --file=/path/to/registry.pdf --doc-type=registry_pdf [--apply] [--json]
 *   echo "등기부 텍스트..." | npm run reanalyze:pdf -- --listing-id=123 --stdin --doc-type=registry_pdf [--apply] [--json]
 */
import 'dotenv/config';
import { createHash } from 'node:crypto';
import {
  fetchListingsByIds, fetchListingDocs, fetchLatestAvmEstimate, fetchMlGoodProbability,
  query, pool, upsertListingDoc,
} from '../shared/db.ts';
import type { Listing, LocationAnalysis, RegistryEntry, RightsAnalysisResult, RightsInput, Tenant } from '../shared/types.ts';
import {
  extractLegalDocWithLlm, extractTextFromPdfFile, reanalyzeWithExtractedDoc,
  type ExtractableDocType,
} from '../pipeline/docs/pdf-extractor.ts';
import { persistPrecisionStages } from '../pipeline/precision/persist.ts';
import { scoreListing, DEFAULT_SCORE_CONFIG } from '../pipeline/select/score.ts';

async function readStdin(): Promise<string> {
  const chunks: Buffer[] = [];
  for await (const chunk of process.stdin) chunks.push(Buffer.isBuffer(chunk) ? chunk : Buffer.from(String(chunk)));
  return Buffer.concat(chunks).toString('utf8');
}

async function main(): Promise<void> {
  const idArg = process.argv.find((a) => a.startsWith('--listing-id='));
  const fileArg = process.argv.find((a) => a.startsWith('--file='));
  const docTypeArg = (process.argv.find((a) => a.startsWith('--doc-type='))?.split('=')[1] ?? 'registry_pdf') as ExtractableDocType;
  const useStdin = process.argv.includes('--stdin');
  const apply = process.argv.includes('--apply');
  const asJson = process.argv.includes('--json');
  const noLlm = process.argv.includes('--no-llm');

  const listingId = Number(idArg?.split('=')[1]);
  if (!Number.isSafeInteger(listingId) || listingId <= 0) {
    throw new Error('--listing-id=<id> 인자가 필요합니다.');
  }
  const rawText = useStdin
    ? await readStdin()
    : fileArg
      ? await extractTextFromPdfFile(fileArg.split('=')[1]!)
      : '';
  if (!rawText.trim()) throw new Error('문서 텍스트가 비어 있습니다 (--file=... 또는 --stdin).');

  const listings = await fetchListingsByIds([listingId]);
  const r = listings[0];
  if (!r) throw new Error(`매물 id=${listingId} 를 찾을 수 없습니다.`);

  const listing: Listing = {
    caseNo: r.case_no, itemNo: r.item_no ?? '1', court: r.court, address: r.address,
    roadAddress: r.road_address ?? undefined, lat: r.lat ?? undefined, lng: r.lng ?? undefined,
    propertyType: r.property_type,
    appraisalValue: Number(r.appraisal_value ?? 0), minBidPrice: Number(r.min_bid_price ?? 0),
    failCount: r.fail_count ?? 0, saleDate: r.sale_date ?? undefined, demandDeadline: r.demand_deadline ?? undefined,
    areaM2: r.area_m2 != null ? Number(r.area_m2) : undefined,
    isCollectiveBuilding: r.is_collective_building ?? false,
    lotNo: r.lot_no ?? undefined, buildingName: r.building_name ?? undefined, legalDong: r.legal_dong ?? undefined,
    source: r.source, sourceUrl: r.source_url ?? undefined,
    crawledAt: r.crawled_at instanceof Date ? r.crawled_at.toISOString() : r.crawled_at,
  };

  const docs = await fetchListingDocs(listingId);
  const rightsRows = await query<{
    malso_basis: RightsAnalysisResult['malsoBasis'];
    classified: RightsAnalysisResult['classified'];
    tenants: RightsAnalysisResult['tenants'];
    distribution: RightsAnalysisResult['distribution'];
    assumed_amount: number;
    assumed_breakdown: RightsAnalysisResult['assumedBreakdown'];
    max_safe_bid: number | null;
    red_flags: RightsAnalysisResult['redFlags'];
    risk_grade: RightsAnalysisResult['riskGrade'];
    is_clean: boolean;
    warnings: string[];
    engine_version: string;
  }>(`select * from gm_rights_analysis where listing_id = $1`, [listingId]);
  const locRows = await query<{
    market_price: number | null; comps: LocationAnalysis['comps']; market_confidence: LocationAnalysis['marketConfidence'];
    comp_basis: string | null; safety_margin: number | null; expected_bid_price: number | null;
    expected_bid_basis: string | null; acquisition_cost: LocationAnalysis['acquisitionCost'];
    site_comps: LocationAnalysis['siteComps']; sale_rounds: LocationAnalysis['saleRounds'];
    building: LocationAnalysis['building']; land_use_flags: LocationAnalysis['landUseFlags'];
    income: LocationAnalysis['income']; eviction: LocationAnalysis['eviction'];
    report: LocationAnalysis['report'];
  }>(`select * from gm_location_analysis where listing_id = $1`, [listingId]);

  const rr = rightsRows[0];
  const lr = locRows[0];
  const existingRights: RightsAnalysisResult = rr
    ? {
      caseNo: listing.caseNo, malsoBasis: rr.malso_basis ?? { entry: null, date: null, note: '' },
      classified: rr.classified ?? [], tenants: rr.tenants ?? [], distribution: rr.distribution ?? [],
      assumedAmount: Number(rr.assumed_amount ?? 0), assumedBreakdown: rr.assumed_breakdown ?? [],
      maxSafeBid: rr.max_safe_bid != null ? Number(rr.max_safe_bid) : null,
      redFlags: rr.red_flags ?? [], riskGrade: rr.risk_grade ?? 'review_required',
      isClean: rr.is_clean ?? false, warnings: rr.warnings ?? [], engineVersion: rr.engine_version ?? '0.2.0',
    }
    : {
      caseNo: listing.caseNo, malsoBasis: { entry: null, date: null, note: '말소기준권리 없음' },
      classified: [], tenants: [], distribution: [], assumedAmount: 0, assumedBreakdown: [],
      maxSafeBid: null, redFlags: [], riskGrade: 'review_required', isClean: false, warnings: [], engineVersion: '0.2.0',
    };

  const existingLocation: LocationAnalysis = lr
    ? {
      caseNo: listing.caseNo,
      marketPrice: lr.market_price != null ? Number(lr.market_price) : null,
      comps: lr.comps ?? [], marketConfidence: lr.market_confidence,
      compBasis: lr.comp_basis ?? undefined,
      safetyMargin: lr.safety_margin != null ? Number(lr.safety_margin) : null,
      expectedBidPrice: lr.expected_bid_price != null ? Number(lr.expected_bid_price) : null,
      expectedBidBasis: lr.expected_bid_basis ?? undefined,
      acquisitionCost: lr.acquisition_cost ?? undefined,
      siteComps: lr.site_comps ?? undefined, saleRounds: lr.sale_rounds ?? undefined,
      building: lr.building ?? undefined, landUseFlags: lr.land_use_flags ?? undefined,
      income: lr.income ?? undefined, eviction: lr.eviction ?? undefined,
      valuation: lr.report?.valuation,
      profitAnalysis: lr.report?.profitAnalysis,
      report: lr.report ?? undefined,
    }
    : { caseNo: listing.caseNo, marketPrice: null, comps: [], safetyMargin: null };

  const existingInput: RightsInput = {
    listing: {
      caseNo: listing.caseNo, court: listing.court, address: listing.address,
      minBidPrice: listing.minBidPrice, appraisalValue: listing.appraisalValue,
      demandDeadline: listing.demandDeadline, isCollectiveBuilding: listing.isCollectiveBuilding,
    },
    registry: existingRights.classified.map((c) => c.entry) as RegistryEntry[],
    tenants: existingRights.tenants.map((t) => t.tenant) as Tenant[],
    notes: docs.flatMap((d) => {
      const n = (d.parsed_json as Record<string, unknown> | null)?.notes;
      return typeof n === 'string' ? [n] : Array.isArray(n) ? n.map(String) : [];
    }),
  };

  const extracted = await extractLegalDocWithLlm(docTypeArg, rawText, { useLlm: !noLlm });
  const avmRow = await fetchLatestAvmEstimate(listing.court, listing.caseNo, listing.itemNo ?? '1', listing.saleDate);
  const outcome = reanalyzeWithExtractedDoc({
    listing,
    existingRightsInput: existingInput,
    existingRights,
    existingLocation,
    existingDocuments: docs.map((d) => d.parsed_json),
    extracted,
    avmEstimate: avmRow ? { value: avmRow.value, valueLow: avmRow.value_low } : null,
  });

  if (apply) {
    await upsertListingDoc(listingId, {
      caseNo: listing.caseNo,
      itemNo: listing.itemNo ?? '1',
      docType: docTypeArg === 'registry_pdf' ? 'registry_summary' : docTypeArg,
      parsedJson: {
        itemNo: listing.itemNo ?? '1',
        registry: extracted.registry,
        tenants: extracted.tenants,
        statementSeniorDate: extracted.statementSeniorDate,
        notes: extracted.notes,
        source: 'user_upload',
      },
      pdfPath: fileArg?.split('=')[1],
    });
    const textHash = createHash('sha256').update(rawText).digest('hex').slice(0, 32);
    await query(
      `insert into gm_document_extractions
         (listing_id, doc_type, source_hash, extracted_json, diff_json, model_version, applied, created_at)
       values ($1,$2,$3,$4::jsonb,$5::jsonb,$6,true,now())`,
      [listingId, docTypeArg, textHash, JSON.stringify(extracted), JSON.stringify(outcome.diff), extracted.modelVersion],
    ).catch(() => { /* 마이그레이션 전이면 gm_listing_docs 만 반영 */ });

    const mlGoodProbability = await fetchMlGoodProbability(listing.court, listing.caseNo, listing.itemNo ?? '1', listing.saleDate);
    const score = scoreListing(listing, outcome.after.rights, outcome.after.location, DEFAULT_SCORE_CONFIG, mlGoodProbability);
    await persistPrecisionStages({
      listingId,
      listing,
      rights: outcome.after.rights,
      location: outcome.after.location,
      documents: [...docs.map((d) => d.parsed_json), { itemNo: listing.itemNo ?? '1' }],
      analysisAt: new Date().toISOString(),
      score,
      avmEstimate: avmRow ? { value: avmRow.value, valueLow: avmRow.value_low } : null,
    });
  }

  if (asJson) {
    console.log(JSON.stringify({
      listingId,
      caseNo: listing.caseNo,
      applied: apply,
      extracted,
      before: { trust: outcome.before.trust, precision: outcome.before.precision, riskGrade: outcome.before.rights.riskGrade, assumedAmount: outcome.before.rights.assumedAmount },
      after: { trust: outcome.after.trust, precision: outcome.after.precision, riskGrade: outcome.after.rights.riskGrade, assumedAmount: outcome.after.rights.assumedAmount, profitAnalysis: outcome.after.location.profitAnalysis },
      diff: outcome.diff,
    }));
  } else {
    console.log(`=== [${listing.caseNo}] 문서 구조화 재판정 결과 (${apply ? 'DB 반영 완료' : '미리보기'}) ===`);
    for (const ln of outcome.diff.summaryLines) console.log(`- ${ln}`);
    if (extracted.extractionWarnings.length) {
      console.log('⚠️ 추출 경고:');
      for (const w of extracted.extractionWarnings) console.log(`  · ${w}`);
    }
  }
  await pool().end();
}

main().catch((err) => {
  console.error(err instanceof Error ? err.message : String(err));
  process.exitCode = 1;
});
