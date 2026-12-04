import { describe, expect, it } from 'vitest';
import { ZONE_HARD_LOOKUP_LIMIT, readZoneOptions } from './zone-budget.ts';

describe('zone-budget', () => {
  it('기본값', () => {
    expect(readZoneOptions({})).toEqual({ lookupLimit: 1500, recheckDays: 90, projectRefreshDays: 7 });
  });

  it('환경변수로 올려도 고정 한도를 넘지 않고, 이상한 값은 기본값으로 돌아간다', () => {
    expect(readZoneOptions({ ZONE_LOOKUP_LIMIT: '999999', ZONE_RECHECK_DAYS: '1', ZONE_PROJECT_REFRESH_DAYS: '365' }))
      .toEqual({ lookupLimit: ZONE_HARD_LOOKUP_LIMIT, recheckDays: 30, projectRefreshDays: 90 });
    expect(readZoneOptions({ ZONE_LOOKUP_LIMIT: 'abc', ZONE_RECHECK_DAYS: ' ', ZONE_PROJECT_REFRESH_DAYS: '-3' }))
      .toEqual({ lookupLimit: 1500, recheckDays: 90, projectRefreshDays: 0 });
  });

  it('0 이면 끈다', () => {
    expect(readZoneOptions({ ZONE_LOOKUP_LIMIT: '0', ZONE_PROJECT_REFRESH_DAYS: '0' })).toMatchObject({ lookupLimit: 0, projectRefreshDays: 0 });
  });
});
