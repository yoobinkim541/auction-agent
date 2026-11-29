import { describe, it, expect } from 'vitest';
import {
  memoHash, buildMemoPrompt, parseStructuredMemo, verifyMemoGrounding, type MemoCandidate,
} from './memo.ts';
import type { ListingReport } from '../../shared/types.ts';

const report = (over: Partial<ListingReport> = {}): ListingReport => ({
  headline: '[검토 권장] 시세 5억 · 최저가 3억 · 안전마진 40% · 진짜마진 35% · 인수 없음 · 위험 0/주의 1건',
  recommendation: 'consider', summary: ['감정 5억 → 최저 3억'], rightsSummary: '말소기준 근저당. 인수 0.',
  locationSummary: '최근접 역삼역. 시세근거 인근 실거래.', costSummary: '총취득 3.3억. 진짜마진 35%.',
  checklist: [], dangerCount: 0, warnCount: 1, ...over,
});

const cand = (over: Partial<MemoCandidate> = {}): MemoCandidate => ({
  id: 1, caseNo: '2025타경1', address: '서울 강남구 역삼동', propertyType: 'apartment',
  appraisal: 5e8, minBid: 3e8, safetyMargin: 0.4, totalScore: 88, inq: 3, interest: 1, report: report(), ...over,
});

describe('memoHash', () => {
  it('동일 입력 → 동일 해시(결정적)', () => {
    expect(memoHash(cand())).toBe(memoHash(cand()));
  });
  it('최저가 변하면 해시 변동(재생성 유발)', () => {
    expect(memoHash(cand())).not.toBe(memoHash(cand({ minBid: 2.5e8 })));
  });
  it('결론(recommendation) 변하면 해시 변동', () => {
    expect(memoHash(cand())).not.toBe(memoHash(cand({ report: report({ recommendation: 'avoid' }) })));
  });
});

describe('buildMemoPrompt', () => {
  it('사건·지표·자동결론·권리/입지/비용을 입력에 포함', () => {
    const p = buildMemoPrompt(cand());
    expect(p).toContain('2025타경1');
    expect(p).toContain('서울 강남구 역삼동');
    expect(p).toContain('투자 의견서');
    expect(p).toContain('진짜 안전마진'); // 형식 지시
    expect(p).toContain('역삼역'); // 입지 요약 전달
    expect(p).toContain('조회 3·관심 1'); // 경쟁 신호 전달
  });
  it('경쟁 데이터 없으면 안내 문구', () => {
    expect(buildMemoPrompt(cand({ inq: null, interest: null }))).toContain('경쟁 데이터 없음');
  });
  it('정밀 판정·AVM·세후 순차익 컨텍스트가 있으면 프롬프트에 포함한다', () => {
    const p = buildMemoPrompt(cand({
      precision: {
        status: 'recommended', confidence: 'high',
        conservativeValue: 4.5e8, recommendedBid: 3.4e8, hardCapBid: 3.7e8, reasonCodes: [],
      },
    }));
    expect(p).toContain('정밀 판정');
    expect(p).toContain('4.50억');
    expect(p).toContain('3.70억');
  });
});

describe('parseStructuredMemo & verifyMemoGrounding (환각 검증기)', () => {
  it('입력에 존재하는 수치·법조문만 인용하면 grounding.verified=true', () => {
    const prompt = buildMemoPrompt(cand({
      report: report({
        legalRisk: {
          grade: 'manageable', manageable: true, headline: '양호', reasoning: '양호',
          factors: [{ label: '인수', itemRisk: 'manageable', laws: [{ name: '민사집행법', article: '제91조', gist: '' }] }],
        },
      }),
    }));
    const raw = JSON.stringify({
      verdict: '적극 검토',
      summaryText: '감정 5억 대비 최저 3억으로 진짜 안전마진 35%가 확보된 매물입니다.',
      bullCase: ['권리 인수 0원'],
      bearCase: ['유찰 경쟁 상승'],
      bidStrategy: '최저 3억 부근 보수 접근 권장',
      legalTraps: [],
      fieldworkQuestions: [{ target: '관리사무소', question: '체납 관리비 공용부분 확인' }],
      referencedLaws: ['민사집행법 제91조'],
    });
    const parsed = parseStructuredMemo(raw, prompt);
    expect(parsed.verdict).toBe('적극 검토');
    expect(parsed.grounding.verified).toBe(true);
    expect(parsed.grounding.unmatchedNumbers).toEqual([]);
    expect(parsed.grounding.unmatchedLaws).toEqual([]);
  });

  it('입력에 없는 수치(9.9억)나 법조문(제999조)을 지어내면 verified=false로 적발한다', () => {
    const prompt = buildMemoPrompt(cand());
    const g = verifyMemoGrounding({
      verdict: '조건부 검토',
      summaryText: '인근 시세가 9.9억이고 민법 제999조에 따라 안전합니다.',
      bullCase: [], bearCase: [], bidStrategy: '', legalTraps: [], fieldworkQuestions: [],
      referencedLaws: ['민법 제999조'],
    }, prompt);
    expect(g.verified).toBe(false);
    expect(g.unmatchedNumbers).toContain('9.9억');
    expect(g.unmatchedLaws).toContain('제999조');
  });
});
