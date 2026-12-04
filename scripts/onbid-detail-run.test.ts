import { describe, expect, it } from 'vitest';
import type { OnbidBidInfo, OnbidDetail } from '../shared/onbid-detail.ts';
import { OnbidApiError } from '../crawler/adapters/onbid.ts';
import type { OnbidLookup } from '../crawler/adapters/onbid-detail.ts';
import {
  ONBID_DETAIL_HARD_LIMIT, readOnbidDetailOptions, runOnbidDetails,
  type OnbidDetailDeps, type OnbidDetailSave, type OnbidDetailTarget,
} from './onbid-detail-run.ts';

const DETAIL = { jibunAddress: '서울 1' } as OnbidDetail;
const BID = { noticeName: '공고' } as OnbidBidInfo;
const target = (n: number): OnbidDetailTarget => ({ cltrMngNo: `M-${n}`, pbctCdtnNo: n, listMdfcnDt: `2026120${n}` });

type Step<T> = OnbidLookup<T> | Error;
function harness(detail: (t: OnbidDetailTarget) => Step<OnbidDetail>, bid: (t: OnbidDetailTarget) => Step<OnbidBidInfo>) {
  const saved: { key: string; save: OnbidDetailSave }[] = [];
  const warnings: string[] = [];
  let pauses = 0;
  const run = <T>(step: Step<T>): Promise<OnbidLookup<T>> => (step instanceof Error ? Promise.reject(step) : Promise.resolve(step));
  const deps: OnbidDetailDeps = {
    fetchDetail: (t) => run(detail(t)),
    fetchBid: (t) => run(bid(t)),
    save: async (t, s) => { saved.push({ key: t.cltrMngNo, save: s }); },
    pause: async () => { pauses += 1; },
    warn: (m) => warnings.push(m),
  };
  return { deps, saved, warnings, pauses: () => pauses };
}
const okDetail = (): Step<OnbidDetail> => ({ status: 'ok', value: DETAIL });
const okBid = (): Step<OnbidBidInfo> => ({ status: 'ok', value: BID });

describe('readOnbidDetailOptions', () => {
  it('기본값과 범위', () => {
    expect(readOnbidDetailOptions({})).toEqual({ limit: 400, refreshDays: 14 });
    expect(readOnbidDetailOptions({ ONBID_DETAIL_LIMIT: '0', ONBID_DETAIL_REFRESH_DAYS: '1' })).toEqual({ limit: 0, refreshDays: 3 });
    expect(readOnbidDetailOptions({ ONBID_DETAIL_LIMIT: '5000', ONBID_DETAIL_REFRESH_DAYS: '999' })).toEqual({ limit: ONBID_DETAIL_HARD_LIMIT, refreshDays: 60 });
    expect(readOnbidDetailOptions({ ONBID_DETAIL_LIMIT: 'abc', ONBID_DETAIL_REFRESH_DAYS: ' ' })).toEqual({ limit: 400, refreshDays: 14 });
    expect(readOnbidDetailOptions({ ONBID_DETAIL_LIMIT: '-3' }).limit).toBe(0);
  });
});

describe('runOnbidDetails', () => {
  it('물건마다 두 API 를 한 번씩 부르고 양쪽을 저장한다', async () => {
    const h = harness(okDetail, okBid);
    const sum = await runOnbidDetails([target(1), target(2)], h.deps);
    expect(sum).toEqual({ targets: 2, saved: 2, detailSaved: 2, bidSaved: 2, missing: 0, failed: 0, calls: 4, stopped: null, stopMessage: null });
    expect(h.saved).toEqual([
      { key: 'M-1', save: { detail: { value: DETAIL }, bid: { value: BID }, complete: true } },
      { key: 'M-2', save: { detail: { value: DETAIL }, bid: { value: BID }, complete: true } },
    ]);
    expect(h.pauses()).toBe(3); // 첫 호출 앞에서는 쉬지 않는다
  });

  it('온비드가 자료를 주지 않으면 null 로 저장해 받은 것으로 친다', async () => {
    const h = harness(() => ({ status: 'missing' }), okBid);
    const sum = await runOnbidDetails([target(1)], h.deps);
    expect(sum).toMatchObject({ saved: 1, detailSaved: 1, bidSaved: 1, missing: 1, failed: 0, stopped: null });
    expect(h.saved[0]!.save).toEqual({ detail: { value: null }, bid: { value: BID }, complete: true });
  });

  it('한쪽만 실패하면 받은 쪽만 저장하고 complete 는 false', async () => {
    const h = harness(okDetail, (t) => (t.pbctCdtnNo === 1 ? new OnbidApiError('HTTP 500', 'x') : okBid()));
    const sum = await runOnbidDetails([target(1), target(2)], h.deps);
    expect(sum).toMatchObject({ saved: 2, detailSaved: 2, bidSaved: 1, failed: 1, calls: 4, stopped: null });
    expect(h.saved[0]!.save).toEqual({ detail: { value: DETAIL }, bid: undefined, complete: false });
    expect(h.warnings).toEqual(['M-1/1: 온비드 API HTTP 500: x']);
  });

  it('양쪽 다 실패한 물건은 저장하지 않는다', async () => {
    const h = harness(() => new Error('timeout'), () => new Error('timeout'));
    const sum = await runOnbidDetails([target(1)], h.deps);
    expect(sum).toMatchObject({ saved: 0, failed: 1, calls: 2 });
    expect(h.saved).toEqual([]);
  });

  it('물건 기준 연속 5건 실패면 멈추고, 중간에 성공하면 다시 센다', async () => {
    const failing = harness(() => new Error('boom'), okBid);
    const stopped = await runOnbidDetails(Array.from({ length: 9 }, (_, i) => target(i + 1)), failing.deps);
    expect(stopped).toMatchObject({ failed: 5, calls: 10, stopped: 'failures', stopMessage: '연속 5건 실패' });

    const flaky = harness((t) => (t.pbctCdtnNo % 5 === 0 ? okDetail() : new Error('boom')), okBid);
    const done = await runOnbidDetails(Array.from({ length: 9 }, (_, i) => target(i + 1)), flaky.deps);
    expect(done).toMatchObject({ failed: 8, calls: 18, stopped: null });
  });

  it('활용신청 안 된 키는 첫 호출에서 멈춘다 — 호출 1회, 저장 없음', async () => {
    const h = harness(() => new OnbidApiError('SERVICE_KEY_IS_NOT_REGISTERED_ERROR', '등록되지 않은 서비스키'), okBid);
    const sum = await runOnbidDetails([target(1), target(2), target(3)], h.deps);
    expect(sum).toMatchObject({ saved: 0, failed: 0, calls: 1, stopped: 'key' });
    expect(sum.stopMessage).toContain('등록되지 않은 서비스키');
    expect(h.saved).toEqual([]);
  });

  it('한도 초과가 입찰정보에서 나면 받은 상세는 저장하고 멈춘다', async () => {
    const h = harness(okDetail, (t) => (t.pbctCdtnNo === 2 ? new OnbidApiError('22', 'LIMITED_NUMBER_OF_SERVICE_REQUESTS_EXCEEDS_ERROR') : okBid()));
    const sum = await runOnbidDetails([target(1), target(2), target(3)], h.deps);
    expect(sum).toMatchObject({ saved: 2, detailSaved: 2, bidSaved: 1, calls: 4, stopped: 'quota' });
    expect(h.saved[1]!.save).toEqual({ detail: { value: DETAIL }, bid: undefined, complete: false });
  });

  it('대상이 없으면 아무것도 하지 않는다', async () => {
    const h = harness(okDetail, okBid);
    expect(await runOnbidDetails([], h.deps)).toMatchObject({ targets: 0, calls: 0, saved: 0, stopped: null });
  });
});
