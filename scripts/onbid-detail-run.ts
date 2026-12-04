/** 온비드 물건 상세·입찰정보 배치의 하루 양과 실행 순서(DB·네트워크 없는 부분). 적재는 scripts/collect-onbid-details.ts. */
import type { OnbidBidInfo, OnbidDetail } from '../shared/onbid-detail.ts';
import { isOnbidKeyNotRegistered, isOnbidStopError, type OnbidLookup } from '../crawler/adapters/onbid-detail.ts';

export interface OnbidDetailOptions {
  /** 한 번 실행에 받을 물건 수(0 이면 받지 않음). 물건 1건 = 상세 1회 + 입찰정보 1회. */
  limit: number;
  /** 받은 지 이 일수가 지나면 다시 받는다. */
  refreshDays: number;
}

type EnvLike = Partial<Record<string, string | undefined>>;

function readInt(env: EnvLike, name: string, fallback: number, min: number, max: number): number {
  const raw = env[name];
  if (raw == null || raw.trim() === '') return fallback;
  const n = Number(raw);
  if (!Number.isFinite(n)) return fallback;
  return Math.min(max, Math.max(min, Math.floor(n)));
}

/** 개발계정은 API별 하루 1,000회 — 환경변수로 올려도 900건을 넘지 않는다. */
export const ONBID_DETAIL_HARD_LIMIT = 900;
export const ONBID_DETAIL_MAX_CONSECUTIVE_FAILURES = 5;

export function readOnbidDetailOptions(env: EnvLike = process.env): OnbidDetailOptions {
  return {
    limit: readInt(env, 'ONBID_DETAIL_LIMIT', 400, 0, ONBID_DETAIL_HARD_LIMIT),
    refreshDays: readInt(env, 'ONBID_DETAIL_REFRESH_DAYS', 14, 3, 60),
  };
}

export interface OnbidDetailTarget {
  cltrMngNo: string;
  pbctCdtnNo: number;
  /** 물건목록의 최종수정일시(원문). 받은 뒤 바뀌면 다시 받는다. */
  listMdfcnDt: string | null;
}

/** 받은 쪽만 담는다. value 가 null 이면 온비드가 자료를 주지 않은 것(받은 것으로 적는다). */
export interface OnbidDetailSave {
  detail?: { value: OnbidDetail | null };
  bid?: { value: OnbidBidInfo | null };
  /** 양쪽을 다 받았는지 — 다 받았을 때만 목록 수정일시를 적어, 한쪽이 실패한 물건이 다음 실행에 다시 잡히게 한다. */
  complete: boolean;
}

export interface OnbidDetailDeps {
  fetchDetail: (t: OnbidDetailTarget) => Promise<OnbidLookup<OnbidDetail>>;
  fetchBid: (t: OnbidDetailTarget) => Promise<OnbidLookup<OnbidBidInfo>>;
  save: (t: OnbidDetailTarget, s: OnbidDetailSave) => Promise<void>;
  /** 호출 사이 쉬기. */
  pause: () => Promise<void>;
  warn: (message: string) => void;
}

export interface OnbidDetailSummary {
  targets: number;
  /** 한쪽이라도 저장한 물건 수. */
  saved: number;
  detailSaved: number;
  bidSaved: number;
  /** 온비드가 자료를 주지 않은 응답 수(상세·입찰정보 따로 셈). */
  missing: number;
  /** 한쪽이라도 실패한 물건 수. */
  failed: number;
  calls: number;
  /** key = 활용신청 안 됨, quota = 한도·권한 오류, failures = 연속 실패. 끝까지 돌았으면 null. */
  stopped: 'key' | 'quota' | 'failures' | null;
  stopMessage: string | null;
}

const message = (e: unknown): string => (e instanceof Error ? e.message : String(e));

/**
 * 대상 물건을 차례로 받는다. 한쪽 API 만 실패하면 받은 쪽만 저장한다.
 * 키·한도 오류는 그 자리에서, 그 밖의 실패는 물건 기준 연속 5건이면 멈춘다(온비드·data.go.kr 장애에 하루 양을 다 쓰지 않게).
 */
export async function runOnbidDetails(targets: OnbidDetailTarget[], deps: OnbidDetailDeps): Promise<OnbidDetailSummary> {
  const sum: OnbidDetailSummary = {
    targets: targets.length, saved: 0, detailSaved: 0, bidSaved: 0, missing: 0, failed: 0, calls: 0, stopped: null, stopMessage: null,
  };
  let streak = 0;
  for (const t of targets) {
    const save: OnbidDetailSave = { complete: false };
    let stop: unknown = null;
    let failures = 0;
    const attempt = async <T>(call: () => Promise<OnbidLookup<T>>): Promise<{ value: T | null } | undefined> => {
      if (stop) return undefined;
      if (sum.calls > 0) await deps.pause();
      sum.calls += 1;
      try {
        const res = await call();
        if (res.status === 'missing') { sum.missing += 1; return { value: null }; }
        return { value: res.value };
      } catch (e) {
        if (isOnbidStopError(e)) stop = e;
        else { failures += 1; deps.warn(`${t.cltrMngNo}/${t.pbctCdtnNo}: ${message(e)}`); }
        return undefined;
      }
    };
    save.detail = await attempt(() => deps.fetchDetail(t));
    save.bid = await attempt(() => deps.fetchBid(t));
    save.complete = save.detail !== undefined && save.bid !== undefined;
    if (save.detail || save.bid) {
      await deps.save(t, save);
      sum.saved += 1;
      if (save.detail) sum.detailSaved += 1;
      if (save.bid) sum.bidSaved += 1;
    }
    if (stop) {
      sum.stopped = isOnbidKeyNotRegistered(stop) ? 'key' : 'quota';
      sum.stopMessage = message(stop);
      break;
    }
    if (failures > 0) {
      sum.failed += 1;
      streak += 1;
      if (streak >= ONBID_DETAIL_MAX_CONSECUTIVE_FAILURES) {
        sum.stopped = 'failures';
        sum.stopMessage = `연속 ${streak}건 실패`;
        break;
      }
    } else {
      streak = 0;
    }
  }
  return sum;
}
