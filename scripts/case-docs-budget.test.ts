import { describe, expect, it } from 'vitest';
import { CASE_DOCS_HARD_LIMIT, readCaseDocsOptions } from './case-docs-budget.ts';

describe('scripts/case-docs-budget', () => {
  it('기본값은 하루 120건', () => {
    expect(readCaseDocsOptions({})).toEqual({
      limit: 120, trackedRefreshHours: 20, candidateRefreshDays: 3, generalRefreshDays: 7, generalHorizonDays: 14,
    });
  });

  it('환경변수로 올려도 상한을 넘지 않고, 재수집 주기는 하한 아래로 내려가지 않는다', () => {
    const o = readCaseDocsOptions({ CASE_DOCS_LIMIT: '99999', CASE_DOCS_TRACKED_REFRESH_HOURS: '1', CASE_DOCS_GENERAL_REFRESH_DAYS: '0' });
    expect(o.limit).toBe(CASE_DOCS_HARD_LIMIT);
    expect(o.trackedRefreshHours).toBe(12);
    expect(o.generalRefreshDays).toBe(3);
  });

  it('0 은 수집을 끄고, 숫자가 아닌 값은 기본값으로 돌아간다', () => {
    expect(readCaseDocsOptions({ CASE_DOCS_LIMIT: '0' }).limit).toBe(0);
    expect(readCaseDocsOptions({ CASE_DOCS_LIMIT: 'abc' }).limit).toBe(120);
    expect(readCaseDocsOptions({ CASE_DOCS_LIMIT: '-5' }).limit).toBe(0);
  });
});
