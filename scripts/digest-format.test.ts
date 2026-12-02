import { describe, it, expect } from 'vitest';
import {
  formatDigest, formatResultsRecap, formatUpcoming, buildDigestCardKeyboard, reasonKeyboard, parseReasonCallback,
  type DigestRow, type DigestResult,
} from './digest-format.ts';
import { queryableCourtNames } from '../crawler/adapters/courtauction.ts';

const row = (over: Partial<DigestRow> = {}): DigestRow => ({
  case_no: '2024타경1', item_no: '1', court: '서울중앙지방법원', property_type: 'apartment', address: '서울특별시 강남구 역삼동 1-2',
  appraisal_value: 3e8, min_bid_price: 2e8, sale_date: '2026-07-01',
  source_url: 'https://x', inq_cnt: 3, interest_cnt: 0, crawled_at: '2026-06-27T00:00:00Z',
  risk_grade: 'clean', safety_margin: 0.33, true_margin: 0.28, total_score: 82, memo: null, ...over,
});

describe('formatDigest', () => {
  it('빈 목록 → 안내', () => {
    expect(formatDigest([], { today: '2026-06-27', totalPassed: 0 })).toContain('매물이 없습니다');
  });

  it('항목 포맷 — 점수·마진·저경쟁·링크·신규수', () => {
    const s = formatDigest([row()], { today: '2026-06-27', totalPassed: 5 });
    expect(s).toContain('추천 1건 (통과 5건');
    expect(s).toContain('🆕 신규');
    expect(s).toContain('⭐82');
    expect(s).toContain('안전마진 33%');
    expect(s).toContain('진짜 28%');
    expect(s).toContain('🔥저경쟁(조회3)');
    expect(s).toContain('https://x');
  });

  it('데이터 신선도 스탬프 — 오래되면 ⚠️', () => {
    const s = formatDigest([row()], { today: '2026-07-09', totalPassed: 5, dataAsOf: '2026-06-27', dataAgeDays: 12 });
    expect(s).toContain('데이터 기준 2026-06-27');
    expect(s).toContain('12일 전');
    expect(s).toContain('⚠️ 오래됨');
  });

  it('당일 데이터면 경고 없음', () => {
    const s = formatDigest([row()], { today: '2026-07-09', totalPassed: 5, dataAsOf: '2026-07-09', dataAgeDays: 0 });
    expect(s).not.toContain('오래됨');
  });

  it('낙찰가 예측 밴드 있으면 📈 라인 동봉, 없으면 생략', () => {
    const s = formatDigest([row({ predicted_band: '예상낙찰 1.80억~2.10억 (유사 14건 · 낙찰가율 중앙 64%)' })], { today: '2026-06-27', totalPassed: 1 });
    expect(s).toContain('📈 예상낙찰 1.80억~2.10억');
    expect(formatDigest([row()], { today: '2026-06-27', totalPassed: 1 })).not.toContain('📈');
  });

  it('극단마진(최저가<감정40%) → 경고 배지', () => {
    const s = formatDigest([row({ appraisal_value: 2.6e8, min_bid_price: 0.3e8 })], { today: '2026-06-27', totalPassed: 1 });
    expect(s).toContain('⚠️극단마진');
  });

  it('의견서 있으면 첫 문장 동봉', () => {
    const s = formatDigest([row({ memo: '권리관계 깨끗하고 입지 양호. 두 번째 문장은 생략.' })], { today: '2026-06-27', totalPassed: 1 });
    expect(s).toContain('💬 권리관계 깨끗하고 입지 양호.');
    expect(s).not.toContain('두 번째 문장');
  });

  it('dashboardBase 설정 시 원본 대신 대시보드 딥링크(#case=)', () => {
    const s = formatDigest([row({ case_no: '2024타경1', item_no: '2' })], { today: '2026-06-27', totalPassed: 1, dashboardBase: 'https://dash.example.com/' });
    expect(s).toContain('https://dash.example.com/#case=2024%ED%83%80%EA%B2%BD1&item=2&court=%EC%84%9C%EC%9A%B8%EC%A4%91%EC%95%99%EC%A7%80%EB%B0%A9%EB%B2%95%EC%9B%90');
    expect(s).not.toContain('https://x'); // source_url 대체됨
  });
});

describe('formatUpcoming', () => {
  const row = (over: Partial<DigestRow> = {}): DigestRow => ({
    case_no: '2024타경1', item_no: '1', court: '서울중앙지방법원', property_type: 'apartment', address: '서울특별시 강남구 역삼동 1-2',
    appraisal_value: 3e8, min_bid_price: 2e8, sale_date: '2026-07-11',
    source_url: null, inq_cnt: null, interest_cnt: null, crawled_at: null,
    risk_grade: 'clean', safety_margin: 0.3, true_margin: 0.25, total_score: 80, memo: null, ...over,
  });
  it('임박순 D-day 리스트', () => {
    const s = formatUpcoming([row({ sale_date: '2026-07-09' }), row({ case_no: '2024타경2', sale_date: '2026-07-12' })], '2026-07-09');
    expect(s).toContain('이번 주 입찰 후보 2건');
    expect(s).toContain('D-day · 2024타경1');
    expect(s).toContain('D-3 · 2024타경2');
  });
  it('빈 목록 → 빈 문자열(섹션 생략)', () => {
    expect(formatUpcoming([], '2026-07-09')).toBe('');
  });
});

describe('formatResultsRecap', () => {
  const res = (o: Partial<DigestResult> = {}): DigestResult => ({
    case_no: '2023타경9', property_type: 'apartment', address: '서울 강남', appraisal_value: 4e8,
    sold: true, sold_amount: 4.5e8, sale_ratio: 1.125, was_recommended: false, ...o,
  });
  it('낙찰/유찰 집계 + 추천했던 물건 하이라이트', () => {
    const s = formatResultsRecap([res(), res({ case_no: '2023타경8', sold: false, sold_amount: null, sale_ratio: null }), res({ case_no: '2023타경7', was_recommended: true })], '최근');
    expect(s).toContain('낙찰 2 · 유찰 1');
    expect(s).toContain('낙찰가율(중앙)');
    expect(s).toContain('⭐추천했던 2023타경7');
  });
  it('빈 결과 → 빈 문자열(섹션 생략)', () => {
    expect(formatResultsRecap([], '최근')).toBe('');
  });
});

describe('buildDigestCardKeyboard', () => {
  it('사건과 물건번호를 포함한 관심/임장/보류/제외 인라인 키보드를 구성한다', () => {
    const keyboard = buildDigestCardKeyboard('2024타경1234', '1', false);
    const buttons = keyboard.inline_keyboard.flat();
    expect(buttons.map((b) => [b.text, b.callback_data])).toEqual([
      ['☆ 관심등록', 'fav|2024타경1234|1'],
      ['🚶 임장등록', 'inspect|2024타경1234|1'],
      ['⏸ 보류', 'hold|2024타경1234|1'],
      ['❌ 제외', 'reject|2024타경1234|1'],
    ]);
  });

  it('콜백 데이터는 가장 긴 법원명·사건번호에서도 텔레그램 64바이트 제한 안이다', () => {
    // 저장되는 법원명은 canonicalCourt 를 거친 수집 대상 법원명이다.
    const longestCourt = queryableCourtNames().reduce((a, b) => (Buffer.byteLength(b) > Buffer.byteLength(a) ? b : a));
    const keyboard = buildDigestCardKeyboard('2024타경1234567', '123', false, longestCourt);
    for (const b of keyboard.inline_keyboard.flat()) expect(Buffer.byteLength(b.callback_data!)).toBeLessThanOrEqual(64);
  });

  it('이미 관심 등록된 매물은 관심해제 라벨을 표시한다', () => {
    const keyboard = buildDigestCardKeyboard('2024타경5678', '2', true);
    expect(keyboard.inline_keyboard[0]![0]!.text).toBe('★ 관심해제');
    const scoped = buildDigestCardKeyboard('2024타경5678', '2', true, '인천지방법원');
    expect(scoped.inline_keyboard[0]![0]!.callback_data).toBe('fav|2024타경5678|2|인천지방법원');
  });
});

describe('보류·제외 사유 버튼', () => {
  it('사유 버튼 콜백을 되읽으면 같은 판단·사유·매물이 나온다', () => {
    const buttons = reasonKeyboard('hold', 98765).inline_keyboard.flat();
    expect(buttons).toHaveLength(8);
    for (const b of buttons) {
      const parsed = parseReasonCallback(b.callback_data!);
      expect(parsed?.decision).toBe('hold');
      expect(parsed?.listingId).toBe(98765);
    }
    expect(parseReasonCallback(reasonKeyboard('rejected', 1).inline_keyboard[0]![0]!.callback_data!)).toEqual({ decision: 'rejected', reason: 'price', listingId: 1 });
  });

  it('모르는 사유·형식은 판단으로 읽지 않는다', () => {
    expect(parseReasonCallback('why|h|whatever|12')).toBeNull();
    expect(parseReasonCallback('why|x|price|12')).toBeNull();
    expect(parseReasonCallback('why|h|constructor|12')).toBeNull();
    expect(parseReasonCallback('reject|2024타경1|1')).toBeNull();
  });
});
