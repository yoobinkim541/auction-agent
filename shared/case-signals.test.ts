import { describe, expect, it } from 'vitest';
import { classifyCaseEvent, hasOpenLienClaim, isCaseSignal, summarizeSignals, toCaseEventRows, type CaseEvent } from './case-signals.ts';

const doc = (text: string) => classifyCaseEvent({ kind: 'doc', text });
const delivery = (text: string) => classifyCaseEvent({ kind: 'delivery', text });

describe('shared/case-signals', () => {
  it('유치권 문건을 신고·배제·취하로 나눈다', () => {
    expect(doc('제3취득자 김OO 유치권신고서 제출')).toBe('lien_claim');
    expect(doc('유치권자 주OOOO 유치권 권리신고서 제출')).toBe('lien_claim');
    expect(doc('채권자 (주)OO은행 유치권배제신청서 제출')).toBe('lien_challenge');
    expect(doc('유치권자 박OO 유치권신고 취하서 제출')).toBe('lien_withdrawn');
    expect(doc('유치권자 박OO 유치권 포기서 제출')).toBe('lien_withdrawn');
  });

  it('입찰자가 봐야 할 그 밖의 문건을 고른다', () => {
    expect(doc('공유자 이OO 공유자우선매수신고서 제출')).toBe('co_owner_priority');
    expect(doc('공유자 이OO 공유자 우선매수 신청서 제출')).toBe('co_owner_priority');
    expect(doc('최고가매수신고인 농지취득자격증명 제출')).toBe('farmland_cert');
    expect(doc('최고가매수신고인 이의신청서(즉시항고장) 제출')).toBe('sale_objection');
    expect(doc('채무자 최OO 매각불허가신청서 제출')).toBe('sale_objection');
    expect(doc('채무자 최OO 강제집행정지신청서 제출')).toBe('stay');
    expect(doc('채무자 최OO 개인회생 중지명령 제출')).toBe('stay');
    expect(doc('채권자 (주)OO은행 경매신청취하서 제출')).toBe('withdrawal');
    expect(doc('채권자 (주)OO은행 매각기일연기신청서 제출')).toBe('postpone');
    expect(doc('채권자 (주)OO은행 매각기일보류의견서 제출')).toBe('postpone');
    expect(doc('채권자 (주)OO은행 기일추정신청 제출')).toBe('postpone');
    expect(doc('임차인 강OO 권리신고 및 배당요구신청서(주택임대차) 제출')).toBe('tenant_claim');
    expect(doc('임차인 강OO 권리신고및배당요구신청 제출')).toBe('tenant_claim');
  });

  it('입찰과 무관한 문건에는 신호를 붙이지 않는다', () => {
    expect(doc('기타 김OO 기일입찰조서 제출')).toBeNull();
    expect(doc('채권자 소송대리인 보정기일 연기신청서 제출')).toBeNull();
    expect(doc('채권자 소송대리인 보정기간연장 신청서 제출')).toBeNull();
    expect(doc('채권자 (주)OO은행 기일지정신청 제출')).toBeNull();
    expect(doc('채권자 (주)OO은행 배당이의신청서 제출')).toBeNull();
    expect(doc('근저당권자 (주)OO은행 권리신고및배당요구신청 제출')).toBeNull();
    expect(doc('교부권자 OO구청 교부청구서 제출')).toBeNull();
    expect(doc('감정인 김OO 감정평가서 제출')).toBeNull();
  });

  it('송달은 임차인·공유자 통지만 신호로 본다', () => {
    expect(delivery('임차인 김OO 임차인통지서 발송')).toBe('tenant_notice');
    expect(delivery('공유자 박OO 공유자통지서 발송')).toBe('co_owner_notice');
    expect(delivery('임차인 김OO 매각기일 및 매각결정기일통지서 발송')).toBeNull();
    expect(delivery('유치권자 박OO 최고서 발송')).toBeNull();
  });

  it('같은 날 같은 문구에는 순번을 매긴다', () => {
    const events: CaseEvent[] = [
      { kind: 'doc', date: '2026-05-26', text: '기타 김OO 기일입찰조서 제출', result: '' },
      { kind: 'doc', date: '2026-05-26', text: '기타 김OO 기일입찰조서 제출', result: '' },
      { kind: 'delivery', date: '2026-05-26', text: '기타 김OO 기일입찰조서 제출', result: '' },
      { kind: 'doc', date: '2026-07-01', text: '유치권자 박OO 유치권신고서 제출', result: '' },
    ];
    expect(toCaseEventRows(events).map((r) => [r.kind, r.seq, r.signal])).toEqual([
      ['doc', 1, null], ['doc', 2, null], ['delivery', 1, null], ['doc', 1, 'lien_claim'],
    ]);
  });

  it('신호를 묶어 심각한 것부터 낸다', () => {
    const out = summarizeSignals([
      { signal: 'tenant_claim', date: '2026-08-01', text: '임차인 A' },
      { signal: 'lien_claim', date: '2026-07-01', text: '유치권 1' },
      { signal: 'lien_claim', date: '2026-07-20', text: '유치권 2' },
      { signal: 'co_owner_priority', date: '2026-07-05', text: '우선매수' },
      { signal: null, date: '2026-09-01', text: '무관' },
    ]);
    expect(out.map((s) => s.signal)).toEqual(['lien_claim', 'co_owner_priority', 'tenant_claim']);
    expect(out[0]).toEqual({ signal: 'lien_claim', count: 2, latest: '2026-07-20', latestText: '유치권 2' });
  });

  it('마지막 취하보다 뒤에 접수된 유치권 신고가 있을 때만 살아 있다고 본다', () => {
    expect(hasOpenLienClaim([{ signal: 'lien_claim', date: '2026-07-01' }])).toBe(true);
    expect(hasOpenLienClaim([{ signal: 'lien_claim', date: '2026-07-01' }, { signal: 'lien_withdrawn', date: '2026-08-01' }])).toBe(false);
    expect(hasOpenLienClaim([{ signal: 'lien_withdrawn', date: '2026-08-01' }, { signal: 'lien_claim', date: '2026-08-01' }])).toBe(true);
    expect(hasOpenLienClaim([{ signal: 'lien_challenge', date: '2026-08-01' }])).toBe(false);
    expect(hasOpenLienClaim([])).toBe(false);
    // 두 명이 신고하고 한 명만 거둔 경우 — 신고가 더 많으면 살아 있다고 본다.
    expect(hasOpenLienClaim([{ signal: 'lien_claim', date: '2026-07-01' }, { signal: 'lien_claim', date: '2026-07-02' }, { signal: 'lien_withdrawn', date: '2026-08-01' }])).toBe(true);
    expect(hasOpenLienClaim([{ signal: 'lien_withdrawn', date: '2026-08-01' }])).toBe(false);
  });

  it('모르는 신호 문자열은 받지 않는다', () => {
    expect(isCaseSignal('lien_claim')).toBe(true);
    expect(isCaseSignal('toString')).toBe(false);
    expect(isCaseSignal('')).toBe(false);
  });

  it('신청·신고를 거두는 문건은 원래 신호로 세지 않는다', () => {
    // 유치권 배제신청을 거둔 것은 유치권 신고가 거둬진 것이 아니다.
    expect(doc('채권자 (주)OO은행 유치권배제신청 취하서 제출')).toBeNull();
    expect(doc('채권자 (주)OO은행 유치권부존재확인 소취하서 제출')).toBeNull();
    expect(doc('공유자 이OO 공유자우선매수신고 취하서 제출')).toBeNull();
    expect(doc('공유자 이OO 공유자 우선매수 신고 철회서 제출')).toBeNull();
    expect(doc('최고가매수신고인 항고취하서 제출')).toBeNull();
    expect(doc('채무자 최OO 이의신청취하서 제출')).toBeNull();
    expect(doc('채무자 최OO 강제집행정지신청 취하서 제출')).toBeNull();
    expect(doc('채권자 (주)OO은행 매각기일연기신청 취하서 제출')).toBeNull();
    expect(doc('임차인 강OO 배당요구신청 취하서 제출')).toBeNull();
    expect(doc('임차인 강OO 권리신고 및 배당요구 철회서 제출')).toBeNull();
    expect(doc('임차인 강OO 대항력 포기 확약서 제출')).toBeNull();
  });

  it('경매 취하는 경매·집행 취하라고 적혔거나 제목이 취하서뿐일 때만 잡는다', () => {
    expect(doc('채권자 소송대리인 법OOOOOOOOO 취하서 제출')).toBe('withdrawal'); // 2026타경3271 실제 문건
    expect(doc('채권자 (주)OO은행 일부취하서 제출')).toBe('withdrawal');
    expect(doc('채권자 (주)OO은행 임의경매신청 취하서 제출')).toBe('withdrawal');
    expect(doc('채권자 (주)OO은행 강제경매개시결정신청취하서 제출')).toBe('withdrawal');
    expect(doc('채권자 (주)OO은행 집행취하서 제출')).toBe('withdrawal');
    expect(doc('배당요구권자 김OO 배당요구 취하서 제출')).toBeNull();
    expect(doc('가압류권자 김OO 가압류 취하서 제출')).toBeNull();
    expect(doc('교부권자 OO구청 교부청구 취하서 제출')).toBeNull();
  });

  it('임차인은 배당요구 없이 권리신고만 내도 잡는다', () => {
    expect(doc('임차인 강OO 권리신고서 제출')).toBe('tenant_claim');
    expect(doc('임차인 강OO 배당요구신청서 제출')).toBe('tenant_claim');
    expect(doc('임차인 강OO 열람및복사신청 제출')).toBeNull();
    expect(doc('근저당권자 (주)OO은행 권리신고서 제출')).toBeNull();
  });
});
