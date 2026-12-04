/**
 * 사건 문건·송달 내역(법원경매정보 사건상세 > 문건/송달내역)에서 입찰자가 봐야 할 신호를 고른다.
 * 문건 제목만 보고 고르는 것이라 "신고가 접수됐다"까지만 말할 수 있다 — 신고가 받아들여졌는지는 알 수 없다.
 * 표시·알림 전용이며 정밀 평가·권리분석 점수에는 쓰지 않는다.
 */

export type CaseEventKind = 'doc' | 'delivery';

/** 문건 접수 한 줄 또는 송달 한 줄. 이름은 법원이 가린 그대로(예: 김OO)다. */
export interface CaseEvent {
  kind: CaseEventKind;
  /** YYYY-MM-DD — 문건은 접수일, 송달은 발송일. */
  date: string;
  /** 접수내역 또는 송달내역 원문. */
  text: string;
  /** 문건 접수결과 또는 송달결과(예: '2026.06.19 도달'). 없으면 빈 문자열. */
  result: string;
}

export type CaseSignal =
  | 'lien_claim' | 'lien_challenge' | 'lien_withdrawn'
  | 'co_owner_priority' | 'farmland_cert' | 'sale_objection'
  | 'stay' | 'withdrawal' | 'postpone'
  | 'tenant_claim' | 'tenant_notice' | 'co_owner_notice';

export type SignalSeverity = 'danger' | 'warn' | 'info';

export interface SignalMeta {
  label: string;
  severity: SignalSeverity;
  /** 이 신호를 봤을 때 확인할 것. */
  advice: string;
}

export const SIGNAL_META: Record<CaseSignal, SignalMeta> = {
  lien_claim: {
    label: '유치권 신고', severity: 'danger',
    advice: '유치권이 성립하면 매수인이 공사대금 등을 갚아야 인도받습니다. 신고서 열람(이해관계인만 가능)이 안 되면 현장 점유 여부와 공사 흔적을 확인하세요. 대출이 거절될 수 있습니다.',
  },
  lien_challenge: {
    label: '유치권 배제 신청', severity: 'info',
    advice: '채권자 등이 유치권을 다투고 있습니다. 법원이 받아들였는지는 문건 제목만으로 알 수 없습니다.',
  },
  lien_withdrawn: {
    label: '유치권 취하·포기', severity: 'info',
    advice: '유치권 신고가 거둬진 것으로 보입니다. 같은 사건에 다른 유치권 신고가 남아 있는지 함께 보세요.',
  },
  co_owner_priority: {
    label: '공유자 우선매수 신고', severity: 'warn',
    advice: '공유자가 최고가와 같은 값에 먼저 살 수 있습니다. 낙찰받아도 공유자가 가져갈 수 있어 입찰 준비가 헛될 수 있습니다.',
  },
  farmland_cert: {
    label: '농지취득자격증명', severity: 'warn',
    advice: '농지는 매각결정기일까지 농지취득자격증명을 내지 못하면 매각이 불허되고 보증금을 돌려받지 못할 수 있습니다. 입찰 전에 발급 가능 여부를 관할 읍·면·동에 확인하세요.',
  },
  sale_objection: {
    label: '매각 결정 다툼(이의·항고·불허가 신청)', severity: 'warn',
    advice: '매각허가에 이의나 항고가 걸리면 대금 납부와 인도가 늦어지거나 매각이 취소될 수 있습니다.',
  },
  stay: {
    label: '집행정지·회생 관련 문건', severity: 'warn',
    advice: '절차가 멈추거나 취소될 수 있습니다. 기일이 그대로 열리는지 입찰 전날 다시 확인하세요.',
  },
  withdrawal: {
    label: '경매 취하 관련 문건', severity: 'warn',
    advice: '채권자가 경매를 거둘 수 있습니다. 기일이 그대로 열리는지 입찰 전날 다시 확인하세요.',
  },
  postpone: {
    label: '매각기일 연기·변경 신청', severity: 'info',
    advice: '기일이 바뀔 수 있습니다. 입찰 전날 기일을 다시 확인하세요.',
  },
  tenant_claim: {
    label: '임차인 권리신고·배당요구', severity: 'info',
    advice: '임차인이 권리신고를 했습니다. 매각물건명세서의 임차인 표와 건수가 맞는지 확인하세요.',
  },
  tenant_notice: {
    label: '임차인 통지서 송달', severity: 'info',
    advice: '법원이 임차인으로 보고 통지한 사람이 있습니다. 수집한 임차인 내역이 비어 있다면 명세서·현황조사서를 직접 확인하세요.',
  },
  co_owner_notice: {
    label: '공유자 통지서 송달', severity: 'info',
    advice: '지분 매각일 수 있습니다. 공유자는 우선매수를 신고할 수 있습니다.',
  },
};

const compact = (s: string): string => s.replace(/\s+/g, '');

/** 앞서 낸 신청·신고를 거두는 문건 — 원래 신호로 세지 않는다(유치권만 따로 '취하·포기'로 낸다). */
const RETRACT = /취하|철회|포기/;
/** 제목만 '취하서'일 때, 경매 취하가 아니라 다른 신청을 거두는 것임을 알려 주는 낱말. */
const NOT_AUCTION_WITHDRAWAL = /배당요구|항고|이의|열람|복사|연기|변경|추정|권리신고|우선매수|유치권|정지|보정|압류|채권신고|교부청구/;

/** 문건·송달 한 줄이 어떤 신호인지. 해당 없으면 null. 한 줄에는 신호 하나만 붙인다(위에서부터 먼저 맞는 것). */
export function classifyCaseEvent(event: Pick<CaseEvent, 'kind' | 'text'>): CaseSignal | null {
  const t = compact(event.text);
  if (event.kind === 'delivery') {
    if (t.includes('임차인통지서')) return 'tenant_notice';
    if (t.includes('공유자통지서')) return 'co_owner_notice';
    return null;
  }
  if (t.includes('유치권')) {
    // 배제신청·부존재확인을 거두는 문건은 유치권 신고가 거둬진 것이 아니다 — 신호 없음.
    if (/유치권.*(배제|부존재|불인정)/.test(t)) return RETRACT.test(t) ? null : 'lien_challenge';
    if (/유치권.*(취하|철회|포기)/.test(t)) return 'lien_withdrawn';
    return /신고|권리/.test(t) ? 'lien_claim' : null;
  }
  if (/공유자.*우선매수/.test(t)) return RETRACT.test(t) ? null : 'co_owner_priority';
  if (t.includes('농지취득자격')) return 'farmland_cert';
  // 배당이의는 매각 뒤 채권자끼리의 다툼이라 입찰자와 무관하다.
  if (!t.includes('배당이의') && /매각불허가|즉시항고|항고장|이의신청|매각허가에대한이의/.test(t)) return RETRACT.test(t) ? null : 'sale_objection';
  if (/집행정지|절차정지|경매정지|정지신청|중지명령|회생|파산/.test(t)) return RETRACT.test(t) ? null : 'stay';
  // 경매·집행 취하라고 적혔거나, 다른 신청을 가리키는 낱말 없이 '취하서'만 낸 경우(채권자의 경매신청 취하가 이렇게 접수된다).
  if (/(경매|집행)(개시)?(결정)?(신청)?취하/.test(t)) return 'withdrawal';
  if (/(^|\s)(일부)?취하서/.test(event.text) && !NOT_AUCTION_WITHDRAWAL.test(t)) return 'withdrawal';
  if (RETRACT.test(t)) return null;
  // 보정기일·보정기간 연기는 매각기일과 무관하다.
  if (/(매각기일|입찰기일|경매기일)(연기|변경|보류|추정)|^(?!.*보정).*기일(연기|변경|추정)신청/.test(t)) return 'postpone';
  // 대항력 임차인은 배당요구 없이 권리신고만 내기도 한다.
  if (/권리신고|배당요구/.test(t) && /임차인|임대차/.test(t)) return 'tenant_claim';
  return null;
}

export interface CaseEventRow extends CaseEvent {
  /** 같은 날 같은 문구가 여러 번 있을 때 1부터 매기는 순번(법원 목록 순서). */
  seq: number;
  signal: CaseSignal | null;
}

/** 저장할 행으로 바꾼다 — 같은 (종류·날짜·문구) 안에서 순번을 매기고 신호를 붙인다. */
export function toCaseEventRows(events: CaseEvent[]): CaseEventRow[] {
  const seen: Record<string, number> = {};
  return events.map((e) => {
    const key = `${e.kind}|${e.date}|${e.text}`;
    const seq = (seen[key] ?? 0) + 1;
    seen[key] = seq;
    return { ...e, seq, signal: classifyCaseEvent(e) };
  });
}

export interface SignalSummary {
  signal: CaseSignal;
  count: number;
  /** 가장 최근 날짜(YYYY-MM-DD). */
  latest: string;
  /** 가장 최근 줄의 원문. */
  latestText: string;
}

const SEVERITY_ORDER: Record<SignalSeverity, number> = { danger: 0, warn: 1, info: 2 };

/** 신호별로 묶어 심각한 것부터, 같은 등급이면 최근 것부터. */
export function summarizeSignals(events: { signal: CaseSignal | null; date: string; text: string }[]): SignalSummary[] {
  const by: Partial<Record<CaseSignal, SignalSummary>> = {};
  for (const e of events) {
    if (!e.signal) continue;
    const cur = by[e.signal];
    if (!cur) by[e.signal] = { signal: e.signal, count: 1, latest: e.date, latestText: e.text };
    else {
      cur.count += 1;
      if (e.date > cur.latest) { cur.latest = e.date; cur.latestText = e.text; }
    }
  }
  return Object.values(by).sort((a, b) =>
    SEVERITY_ORDER[SIGNAL_META[a.signal].severity] - SEVERITY_ORDER[SIGNAL_META[b.signal].severity]
    || b.latest.localeCompare(a.latest) || a.signal.localeCompare(b.signal));
}

/**
 * 유치권 신고가 지금도 살아 있다고 볼 것인가(보수적) — 마지막 취하·포기와 같은 날이거나 그 뒤에 접수된 신고가 있거나,
 * 신고 건수가 취하·포기 건수보다 많으면(여러 명이 신고하고 일부만 거둔 경우) 참.
 */
export function hasOpenLienClaim(events: { signal: CaseSignal | null; date: string }[]): boolean {
  let lastClaim = '';
  let lastWithdrawn = '';
  let claims = 0;
  let withdrawals = 0;
  for (const e of events) {
    if (e.signal === 'lien_claim') { claims += 1; if (e.date > lastClaim) lastClaim = e.date; }
    if (e.signal === 'lien_withdrawn') { withdrawals += 1; if (e.date > lastWithdrawn) lastWithdrawn = e.date; }
  }
  return claims > 0 && (claims > withdrawals || lastClaim >= lastWithdrawn);
}

/** DB 에 저장된 문자열이 지금 코드가 아는 신호인지. */
export function isCaseSignal(value: string): value is CaseSignal {
  return Object.hasOwn(SIGNAL_META, value);
}
