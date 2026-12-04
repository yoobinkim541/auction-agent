import { describe, expect, it } from 'vitest';
import {
  GEOCODE_MAX_CONSECUTIVE_MISSES, UPCOMING_ALERT_MAX_LINES, distanceMeters, formatUpcomingAlert, geocodePending,
  matchWatchArea, nearestSpot, parseWatchAreas, type GeocodeTarget, type UpcomingAlertRow,
} from './upcoming.ts';

describe('shared/upcoming — 관심 지역', () => {
  it('쉼표로 나눈 지역을 다듬고, 시도만 적은 것과 중복은 버린다', () => {
    expect(parseWatchAreas(' 서울특별시  은평구 , 경기도 고양시 덕양구,서울특별시,, 서울특별시 은평구 ')).toEqual(['서울특별시 은평구', '경기도 고양시 덕양구']);
    expect(parseWatchAreas(undefined)).toEqual([]);
    expect(parseWatchAreas('')).toEqual([]);
  });

  it('낱말 경계에서만 앞머리가 맞는다', () => {
    const areas = ['서울특별시 은평구', '경기도 고양시 덕양구 화정동', '경기도 광주시'];
    expect(matchWatchArea(areas, { sido: '서울특별시', sigungu: '은평구', dong: '신사동' })).toBe('서울특별시 은평구');
    expect(matchWatchArea(areas, { sido: '경기도', sigungu: '고양시 덕양구', dong: '화정동' })).toBe('경기도 고양시 덕양구 화정동');
    expect(matchWatchArea(areas, { sido: '경기도', sigungu: '고양시 덕양구', dong: '행신동' })).toBeNull();
    expect(matchWatchArea(areas, { sido: '경기도', sigungu: '광주시', dong: '' })).toBe('경기도 광주시');
    // '서울특별시 은평구'가 '서울특별시 은평구청동' 같은 다른 이름의 앞부분과 맞으면 안 된다.
    expect(matchWatchArea(['서울특별시 은평'], { sido: '서울특별시', sigungu: '은평구', dong: '신사동' })).toBeNull();
    expect(matchWatchArea([], { sido: '서울특별시', sigungu: '은평구', dong: '신사동' })).toBeNull();
  });
});

describe('shared/upcoming — 거리', () => {
  it('위도 0.001도는 약 111m', () => {
    expect(Math.round(distanceMeters({ lat: 37, lng: 127 }, { lat: 37.001, lng: 127 }))).toBe(111);
    expect(distanceMeters({ lat: 37, lng: 127 }, { lat: 37, lng: 127 })).toBe(0);
  });

  it('반경 안에서 가장 가까운 관심물건을 고른다', () => {
    const spots = [{ label: 'A', lat: 37.005, lng: 127 }, { label: 'B', lat: 37.002, lng: 127 }, { label: 'C', lat: 37.5, lng: 127 }];
    expect(nearestSpot(spots, { lat: 37, lng: 127 }, 1000)).toEqual({ spot: spots[1], distanceM: 222 });
    expect(nearestSpot(spots, { lat: 37, lng: 127 }, 200)).toBeNull();
    expect(nearestSpot([], { lat: 37, lng: 127 }, 1000)).toBeNull();
    // 반올림하면 같은 거리(222m)여도 실제로 더 가까운 쪽을 고른다.
    const close = [{ label: '먼 쪽', lat: 37.002, lng: 127 }, { label: '가까운 쪽', lat: 37.001998, lng: 127 }];
    expect(nearestSpot(close, { lat: 37, lng: 127 }, 1000)).toEqual({ spot: close[1], distanceM: 222 });
  });
});

describe('shared/upcoming — 알림 본문', () => {
  const row = (n: number, over: Partial<UpcomingAlertRow> = {}): UpcomingAlertRow => ({
    court: '서울서부지방법원', caseNo: `2026타경${n}`, address: `서울특별시 은평구 신사동 ${n}`, listKind: '03', objectCount: 1,
    decidedOn: '2026-11-20', claimDeadline: '2027-02-01', reason: '관심 지역 서울특별시 은평구', ...over,
  });

  it('줄이 없으면 빈 문자열', () => {
    expect(formatUpcomingAlert([])).toBe('');
  });

  it('사건·소재지·날짜·알리는 이유를 싣고 이름은 싣지 않는다', () => {
    const text = formatUpcomingAlert([row(1), row(2, { listKind: '01', objectCount: 3, decidedOn: null, reason: '관심물건 2026타경50708에서 320m' })]);
    expect(text.split('\n')).toEqual([
      '🆕 경매 예정 신규 접수 2건 (배당요구종기 공고 · 매각기일 미정)',
      '',
      '서울서부지방법원 2026타경1 (집합건물)',
      '서울특별시 은평구 신사동 1',
      '개시결정 2026-11-20 · 배당요구종기 2027-02-01',
      '↳ 관심 지역 서울특별시 은평구',
      '',
      '서울서부지방법원 2026타경2 (토지 · 목적물 3건)',
      '서울특별시 은평구 신사동 2',
      '개시결정 - · 배당요구종기 2027-02-01',
      '↳ 관심물건 2026타경50708에서 320m',
      '',
      '취하·기각으로 매각까지 가지 않을 수 있고, 매각기일은 보통 종기 뒤 몇 달 지나 잡힙니다.',
    ]);
  });

  it('많으면 앞의 줄만 싣고 나머지는 건수로 알린다', () => {
    const text = formatUpcomingAlert(Array.from({ length: UPCOMING_ALERT_MAX_LINES + 4 }, (_, i) => row(i + 1, { listKind: '99' })));
    expect(text).toContain(`신규 접수 ${UPCOMING_ALERT_MAX_LINES + 4}건`);
    expect(text).toContain(`2026타경${UPCOMING_ALERT_MAX_LINES}\n`);
    expect(text).not.toContain(`2026타경${UPCOMING_ALERT_MAX_LINES + 1}\n`);
    expect(text).toContain('외 4건');
    expect(text).not.toContain('()');
  });
});

describe('shared/upcoming — 좌표 찾기', () => {
  const target = (n: number, over: Partial<GeocodeTarget> = {}): GeocodeTarget => ({ court: '테스트법원', caseNo: `2026타경${n}`, jibunAddress: `지번 ${n}`, roadAddress: `도로명 ${n}`, ...over });

  it('지번으로 못 찾으면 도로명으로 한 번 더 찾고, 결과는 사건마다 한 번 저장한다', async () => {
    const asked: string[] = [];
    const saved: string[] = [];
    const result = await geocodePending(
      [target(1), target(2), target(3, { roadAddress: '' }), target(4, { jibunAddress: '' })],
      async (address) => { asked.push(address); return address === '지번 1' || address === '도로명 2' || address === '도로명 4' ? { lat: 37, lng: 127 } : null; },
      async (t, at) => { saved.push(`${t.caseNo}:${at ? 'ok' : 'miss'}`); },
    );
    expect(asked).toEqual(['지번 1', '지번 2', '도로명 2', '지번 3', '도로명 4']);
    expect(saved).toEqual(['2026타경1:ok', '2026타경2:ok', '2026타경3:miss', '2026타경4:ok']);
    expect(result).toEqual({ found: 3, missed: 1, stopped: false });
  });

  it('주소가 둘 다 빈 사건은 연속 실패로 세지 않는다', async () => {
    const targets = Array.from({ length: GEOCODE_MAX_CONSECUTIVE_MISSES + 5 }, (_, i) => target(i + 1, { jibunAddress: '', roadAddress: '' }));
    let asked = 0;
    const result = await geocodePending(targets, async () => { asked += 1; return null; }, async () => {});
    expect(asked).toBe(0);
    expect(result).toEqual({ found: 0, missed: GEOCODE_MAX_CONSECUTIVE_MISSES + 5, stopped: false });
  });

  it('연속으로 못 찾으면 멈춰서 나머지를 "찾아 봤음"으로 만들지 않는다', async () => {
    const saved: string[] = [];
    const targets = Array.from({ length: GEOCODE_MAX_CONSECUTIVE_MISSES + 10 }, (_, i) => target(i + 1, { roadAddress: '' }));
    const result = await geocodePending(targets, async () => null, async (t) => { saved.push(t.caseNo); });
    expect(result).toEqual({ found: 0, missed: GEOCODE_MAX_CONSECUTIVE_MISSES, stopped: true });
    expect(saved).toHaveLength(GEOCODE_MAX_CONSECUTIVE_MISSES);
  });

  it('찾은 것이 끼면 연속 실패 수를 다시 센다', async () => {
    const targets = Array.from({ length: GEOCODE_MAX_CONSECUTIVE_MISSES * 2 - 1 }, (_, i) => target(i + 1, { roadAddress: '' }));
    const result = await geocodePending(targets, async (a) => (a === `지번 ${GEOCODE_MAX_CONSECUTIVE_MISSES}` ? { lat: 37, lng: 127 } : null), async () => {});
    expect(result).toEqual({ found: 1, missed: GEOCODE_MAX_CONSECUTIVE_MISSES * 2 - 2, stopped: false });
  });
});
