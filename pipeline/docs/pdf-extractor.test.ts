import { describe, it, expect } from 'vitest';
import {
  crossValidateExtraction, extractLegalDocHeuristic, reanalyzeWithExtractedDoc,
} from './pdf-extractor.ts';
import { analyzeRights } from '../rights/engine.ts';
import type { Listing, LocationAnalysis, RightsInput } from '../../shared/types.ts';

describe('crossValidateExtraction (이중 교차 검증 · fail-closed)', () => {
  it('LLM 금액과 원문 인용 금액이 크게 어긋나면 depositParseFailed=true로 보수 격리한다', () => {
    const res = crossValidateExtraction('sale_statement', {
      registry: [{ kind: '근저당권', receiptDate: '2020-05-01', amount: 200_000_000, evidenceQuote: '2020.05.01 근저당권 채권최고액 2억원' }],
      tenants: [{
        name: '홍길동',
        moveInDate: '2019-01-01',
        deposit: 50_000_000, // 원문은 2억원인데 LLM이 5천만원으로 오추출
        demandedDistribution: false,
        occupied: true,
        evidenceQuote: '임차인 홍길동 전입일 2019.01.01 보증금: 2억원',
      }],
    }, 'claude-cli');
    expect(res.tenants[0]!.depositParseFailed).toBe(true);
    expect(res.tenants[0]!.deposit).toBe(0);
    expect(res.extractionWarnings.some((w) => w.includes('교차검증 불일치'))).toBe(true);
  });
});

describe('extractLegalDocHeuristic & reanalyzeWithExtractedDoc', () => {
  it('EMPTY_REGISTRY로 hold였던 매물에 등기부 텍스트를 넣으면 trusted/recommended로 즉시 재판정하고 Diff를 반환한다', () => {
    const sampleRegistryText = `
【 갑 구 】
1 소유권이전 2018.03.10 매매
【 을 구 】
1 근저당권설정 2020.04.15 채권최고액 2억5천만원 은행
2 경매개시결정 2025.06.01
    `;
    const extracted = extractLegalDocHeuristic('registry_pdf', sampleRegistryText);
    expect(extracted.registry.length).toBeGreaterThanOrEqual(2);

    const listing: Listing = {
      caseNo: '2025타경7777', itemNo: '1', court: '서울중앙지방법원',
      address: '서울특별시 성북구 길음동 123', propertyType: 'apartment',
      appraisalValue: 400_000_000, minBidPrice: 250_000_000, failCount: 1,
      areaM2: 84, isCollectiveBuilding: true, source: 'courtauction',
      crawledAt: '2026-11-28T00:00:00.000Z',
    };
    const emptyInput: RightsInput = {
      listing: {
        caseNo: listing.caseNo, court: listing.court, address: listing.address,
        minBidPrice: listing.minBidPrice, appraisalValue: listing.appraisalValue,
        isCollectiveBuilding: true,
      },
      registry: [], tenants: [], notes: ['소유자 점유'],
    };
    const beforeRights = analyzeRights(emptyInput);
    const location: LocationAnalysis = {
      caseNo: listing.caseNo,
      marketPrice: 400_000_000,
      marketConfidence: 'high',
      comps: [
        { areaM2: 84, dealAmount: 395_000_000, dealDate: '2026-10-01' },
        { areaM2: 84, dealAmount: 400_000_000, dealDate: '2026-10-15' },
        { areaM2: 84, dealAmount: 410_000_000, dealDate: '2026-11-01' },
      ],
      safetyMargin: 0.375,
      expectedBidPrice: 280_000_000,
      acquisitionCost: {
        bidPrice: 280_000_000, bidBasis: '예상낙찰가', acqTax: 3_080_000, acqTaxRatePct: 1.1,
        moveOutCost: 2_500_000, bondCost: 500_000, assumedAmount: 0, etcCost: 0,
        totalCost: 286_080_000, trueSafetyMargin: 0.285, notes: [],
      },
    };

    const outcome = reanalyzeWithExtractedDoc({
      listing,
      existingRightsInput: emptyInput,
      existingRights: beforeRights,
      existingLocation: location,
      existingDocuments: [],
      extracted,
      nowIso: '2026-11-29T00:00:00.000Z',
    });

    expect(outcome.before.trust.status).toBe('hold');
    expect(outcome.before.trust.reasonCodes).toContain('EMPTY_REGISTRY');
    expect(outcome.after.trust.status).toBe('trusted');
    expect(outcome.after.precision.status).toBe('recommended');
    expect(outcome.diff.resolvedReasonCodes).toContain('EMPTY_REGISTRY');
    expect(outcome.diff.precisionChanged).toBe(true);
  });
});
