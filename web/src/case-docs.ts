import {
  hasOpenLienClaim, isCaseSignal, summarizeSignals,
  type CaseSignal, type SignalSeverity, type SignalSummary,
} from '../../shared/case-signals.ts';
import { won, type CaseDocLine, type CaseDocs } from './api.ts';

/** 수집한 지 이 일수가 넘으면 "오래된 내역"으로 알린다(그 밖의 사건 재수집 주기 7일 + 하루). */
export const STALE_AFTER_DAYS = 8;

export interface CaseDocsNote { severity: SignalSeverity; text: string }

export interface CaseDocsView {
  /** 아직 수집하지 않은 사건. */
  notFetched: boolean;
  /** 수집한 지 며칠 됐는지(수집 전이면 null). */
  ageDays: number | null;
  stale: boolean;
  signals: SignalSummary[];
  /** 수집한 다른 자료와 맞춰 본 경고 — 심각한 것부터(같은 색이면 유치권 → 임차인 → 재매각 순). */
  notes: CaseDocsNote[];
}

interface Classified { signal: CaseSignal | null; date: string; text: string }

const classify = (lines: CaseDocLine[]): Classified[] =>
  lines.map((l) => ({ signal: l.signal && isCaseSignal(l.signal) ? l.signal : null, date: l.date, text: l.text }));

const SEVERITY_ORDER: Record<SignalSeverity, number> = { danger: 0, warn: 1, info: 2 };

export interface CaseDocsContext {
  /** 권리분석에 유치권 위험이 이미 잡혀 있는지. */
  hasLienFlag: boolean;
  /** 권리분석이 가진 임차인 수(권리분석이 없으면 null). */
  tenantCount: number | null;
  now: Date;
}

/** 문건·송달 내역을 화면에 낼 모양으로 정리한다. 표시 전용 — 추천·점수 계산에는 쓰지 않는다. */
export function caseDocsView(data: CaseDocs, ctx: CaseDocsContext): CaseDocsView {
  const events = classify([...data.docs, ...data.deliveries]);
  const signals = summarizeSignals(events);
  const notes: CaseDocsNote[] = [];

  if (hasOpenLienClaim(events) && !ctx.hasLienFlag) {
    notes.push({
      severity: 'danger',
      text: '유치권 신고가 접수됐는데 위 권리분석에는 유치권이 반영돼 있지 않습니다. 권리분석의 위험 등급과 인수금액은 유치권을 빼고 계산한 값입니다.',
    });
  }
  const tenantSignals = signals.filter((s) => s.signal === 'tenant_claim' || s.signal === 'tenant_notice');
  if (tenantSignals.length > 0 && ctx.tenantCount === 0) {
    notes.push({
      severity: 'warn',
      text: '법원 문건·송달에는 임차인이 나오는데 이 물건의 수집한 임차인 내역은 비어 있습니다. 임차인 내역이 빠진 것이라면 위 권리분석과 예상배당표의 인수금액이 실제보다 적게 나옵니다. 문건은 사건 단위라 물건이 여러 개인 사건에서는 다른 물건의 임차인일 수 있습니다. 매각물건명세서의 임차인 표를 직접 확인하세요.',
    });
  }
  if (data.voidedSales.length > 0 || data.paymentDefaults.length > 0) {
    const sales = data.voidedSales.map((s) => (s.amount ? `${s.date}(${won(s.amount)})` : s.date)).join(', ');
    // 대금 미납이 기록돼 있을 때만 재매각이라고 말한다. 매각불허가·허가 취소 뒤의 새 매각은 보증금 조건이 다르다.
    const text = data.paymentDefaults.length > 0
      ? `재매각 물건입니다(${[sales && `${sales} 매각`, `대금 미납 ${data.paymentDefaults.join(', ')}`].filter(Boolean).join(' · ')}). 재매각은 입찰보증금이 최저가의 20~30%로 오르는 경우가 많으니 매각공고의 특별매각조건을 확인하세요. 앞선 매수인이 왜 대금을 내지 않았는지(권리·점유·하자)도 살펴보세요.`
      : `${sales} 매각된 뒤 다시 매각기일이 잡혔습니다. 대금 미납에 따른 재매각이거나 매각불허가·매각허가 취소 뒤의 새 매각입니다. 어느 쪽인지와 입찰보증금 비율은 매각공고에서 확인하고, 앞선 매각이 왜 무산됐는지도 살펴보세요.`;
    notes.push({ severity: 'warn', text });
  }
  notes.sort((a, b) => SEVERITY_ORDER[a.severity] - SEVERITY_ORDER[b.severity]);

  const fetched = data.fetchedAt ? new Date(data.fetchedAt) : null;
  const ageDays = fetched && !Number.isNaN(fetched.getTime())
    ? Math.max(0, Math.floor((ctx.now.getTime() - fetched.getTime()) / 86_400_000))
    : null;
  return { notFetched: ageDays === null, ageDays, stale: ageDays !== null && ageDays > STALE_AFTER_DAYS, signals, notes };
}
