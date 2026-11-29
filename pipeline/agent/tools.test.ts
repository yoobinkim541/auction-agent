import { describe, it, expect } from 'vitest';
import {
  simulateWhatIf, explainCounterfactual, generateFieldworkScript, parseFieldworkMemo,
} from './tools.ts';
import type { Listing, LocationAnalysis, RightsAnalysisResult } from '../../shared/types.ts';

const sampleListing: Listing = {
  caseNo: '2025타경101607', itemNo: '1', court: '수원지방법원',
  address: '경기도 수원시 영통구 매탄동 100 101동 502호',
  propertyType: 'apartment', appraisalValue: 500_000_000, minBidPrice: 350_000_000,
  failCount: 1, areaM2: 84, isCollectiveBuilding: true, source: 'courtauction',
  crawledAt: '2026-11-28T00:00:00.000Z',
};

const sampleRights: RightsAnalysisResult = {
  caseNo: sampleListing.caseNo,
  malsoBasis: { entry: null, date: '2020-01-01', note: '근저당권 (2020-01-01)' },
  classified: [], tenants: [], distribution: [], assumedAmount: 0, assumedBreakdown: [],
  maxSafeBid: 410_000_000, redFlags: [], riskGrade: 'clean', isClean: true, warnings: [], engineVersion: '0.2.0',
};

const sampleLocation: LocationAnalysis = {
  caseNo: sampleListing.caseNo,
  marketPrice: 520_000_000, marketConfidence: 'high', comps: [], safetyMargin: 0.32,
  expectedBidPrice: 390_000_000,
  eviction: {
    occupantLabel: '소유자·채무자 점유', remedy: 'WRIT', remedyLabel: '인도명령', writEligible: true,
    difficulty: 'easy', costLow: 2_000_000, costBase: 2_800_000, costHigh: 3_800_000,
    monthsLow: 1, monthsHigh: 3, reason: '', negotiationBrief: '', laws: [], notes: [],
  },
};

describe('simulateWhatIf', () => {
  it('조정지역 2주택자 오버라이드 시 취득세 8.4% 중과와 세후 순익 감소를 정확히 계산한다', () => {
    const base = simulateWhatIf({ listing: sampleListing, rights: sampleRights, location: sampleLocation, overrides: { bidPrice: 380_000_000 } });
    const multi = simulateWhatIf({
      listing: sampleListing, rights: sampleRights, location: sampleLocation,
      overrides: { bidPrice: 380_000_000, profile: { homeCountAfter: 2, isRegulatedArea: true, targetHoldYears: 2 } },
    });
    expect(multi.breakdown.acqTax).toBeGreaterThan(base.breakdown.acqTax * 5);
    expect(multi.breakdown.netAfterTaxProfit).toBeLessThan(base.breakdown.netAfterTaxProfit);
    expect(multi.summaryLines.length).toBeGreaterThanOrEqual(4);
  });
});

describe('explainCounterfactual', () => {
  it('EMPTY_REGISTRY와 MIN_BID_ABOVE_HARD_CAP 사유에 대해 구체적 해소 조건과 다음 회차 저감가를 안내한다', () => {
    const res = explainCounterfactual({
      listing: { ...sampleListing, minBidPrice: 450_000_000 },
      rights: sampleRights,
      location: sampleLocation,
      trust: { status: 'hold', score: 70, reasonCodes: ['EMPTY_REGISTRY'], checks: {}, evaluatorVersion: 'listing-trust-v4' },
      precision: {
        status: 'rejected', confidence: 'low', conservativeValue: 480_000_000,
        recommendedBid: null, hardCapBid: 390_000_000,
        reasonCodes: ['MIN_BID_ABOVE_HARD_CAP'], strengths: [], risks: [], requiredChecks: [], evaluatorVersion: 'precision-v3',
      },
    });
    expect(res.blockers.some((b) => b.code === 'EMPTY_REGISTRY')).toBe(true);
    const capBlocker = res.blockers.find((b) => b.code === 'MIN_BID_ABOVE_HARD_CAP')!;
    expect(capBlocker.actionToUnlock).toContain('30%'); // 수원지방법원 30% 저감
  });
});

describe('generateFieldworkScript & parseFieldworkMemo', () => {
  it('관리사무소·중개소·현장 질문 스크립트를 생성한다', () => {
    const scripts = generateFieldworkScript(sampleListing, sampleRights, sampleLocation);
    expect(scripts.map((s) => s.target)).toEqual(['관리사무소', '중개소', '현장·점유자']);
  });

  it('임장 메모 자연어에서 급매가·수리비·체납관리비·점유상태를 구조화 추출한다', () => {
    const parsed = parseFieldworkMemo('중개소 급매가 4.1억, 수리비 1500만원, 관리비 체납 320만원, 공실 확인');
    expect(parsed.askingPriceCap).toBe(410_000_000);
    expect(parsed.capExOverride).toBe(15_000_000);
    expect(parsed.unpaidMgmtFeeOverride).toBe(3_200_000);
    expect(parsed.occupantNote).toContain('공실');
    expect(parsed.evictionMonthsOverride).toBe(1);
  });
});
