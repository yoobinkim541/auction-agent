import { describe, expect, it } from 'vitest';
import { UPCOMING_HARD_REQUEST_LIMIT, readUpcomingOptions } from './upcoming-budget.ts';

describe('scripts/upcoming-budget', () => {
  it('기본값', () => {
    expect(readUpcomingOptions({})).toEqual({ requestLimit: 60, sweepDays: 7, geocodeLimit: 1500, watchRadiusM: 1000 });
  });

  it('요청 상한은 올려도 고정 한도를 넘지 않고, 0 은 끄기다', () => {
    expect(readUpcomingOptions({ UPCOMING_REQUEST_LIMIT: '99999' }).requestLimit).toBe(UPCOMING_HARD_REQUEST_LIMIT);
    expect(readUpcomingOptions({ UPCOMING_REQUEST_LIMIT: '0' }).requestLimit).toBe(0);
    expect(readUpcomingOptions({ UPCOMING_REQUEST_LIMIT: '-5' }).requestLimit).toBe(0);
  });

  it('잘못된 값은 기본값, 범위를 벗어난 값은 경계로', () => {
    expect(readUpcomingOptions({ UPCOMING_REQUEST_LIMIT: 'abc', UPCOMING_SWEEP_DAYS: ' ' })).toMatchObject({ requestLimit: 60, sweepDays: 7 });
    expect(readUpcomingOptions({ UPCOMING_SWEEP_DAYS: '1', UPCOMING_GEOCODE_LIMIT: '999999', UPCOMING_WATCH_RADIUS_M: '10' }))
      .toEqual({ requestLimit: 60, sweepDays: 3, geocodeLimit: 5000, watchRadiusM: 100 });
  });
});
