import { describe, it, expect } from 'vitest';
import {
  clusterPostmortemPatterns, summarizePersonalPreferences, renderImprovementReportMarkdown,
} from './postmortem-loop.ts';

describe('postmortem-loop', () => {
  it('반복된 서프라이즈 태그를 클러스터링해 대상 모듈과 개선 제안을 우선순위 정렬한다', () => {
    const proposals = clusterPostmortemPatterns([
      { caseNo: '2025타경1', surpriseType: 'passed_but_unsold', propertyType: 'villa', region: '서울 관악구', tags: ['저층기피', '기타'], reason: '반지하' },
      { caseNo: '2025타경2', surpriseType: 'passed_but_unsold', propertyType: 'villa', region: '서울 강서구', tags: ['저층기피'], reason: '반지하' },
      { caseNo: '2025타경3', surpriseType: 'passed_but_unsold', propertyType: 'villa', region: '경기 부천시', tags: ['저층기피'], reason: '1층' },
      { caseNo: '2025타경4', surpriseType: 'overpriced', propertyType: 'apartment', region: '서울 송파구', tags: ['재건축'], reason: '재건축' },
    ], 3);
    expect(proposals).toHaveLength(1);
    expect(proposals[0]!.tag).toBe('저층기피');
    expect(proposals[0]!.targetModule).toContain('valuation.ts');
  });

  it('판단 저널 표본이 50건 미만이면 개인화 미적용(eligibleForPersonalization=false)을 유지한다', () => {
    const pref = summarizePersonalPreferences([
      { decision: 'rejected', reasonCode: 'price', propertyType: 'villa' },
      { decision: 'rejected', reasonCode: 'price', propertyType: 'villa' },
      { decision: 'fieldwork', reasonCode: null, propertyType: 'apartment', targetBid: 300_000_000, hardCapBid: 320_000_000 },
    ]);
    expect(pref.eligibleForPersonalization).toBe(false);
    expect(pref.topRejectReasons[0]?.reason).toBe('price');
    expect(pref.medianBidToCapRatio).toBeCloseTo(0.938, 2);

    const md = renderImprovementReportMarkdown([], pref, '2026-11-29T00:00:00Z');
    expect(md).toContain('개인 투자 선호 프로파일');
  });
});
