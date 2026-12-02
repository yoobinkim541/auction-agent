/**
 * 낙찰 후 관리 — 법정 기한 타임라인과 잔금·명도·등기 체크리스트. 순수 함수(웹·봇 공용).
 *
 * 기한 근거(민사집행법·지방세법):
 *  - 매각결정기일: 매각기일부터 1주 이내(민사집행법 §109①) → 낙찰일 + 7일로 추정.
 *  - 매각허가결정 확정: 즉시항고 기간 1주(§129·§15②) → 결정 + 7일로 추정.
 *  - 대금지급기한: 확정 후 1월 안의 날로 법원이 정해 통지(§142①, 규칙 §78) → 통지서 날짜가 있으면 그것, 없으면 확정 + 30일 추정.
 *  - 취득세 신고·납부: 취득일(경매는 대금 완납일)부터 60일(지방세법 §20①, 시행령 §20②).
 *  - 인도명령 신청: 대금 낸 뒤 6월 이내(§136①). 넘기면 명도소송으로 가야 한다.
 * 추정 날짜는 법원 통지서로 반드시 확인해야 하므로 estimated 로 표시한다.
 */

export interface PostWinInput {
  wonOn: string;               // 매각기일(낙찰일) YYYY-MM-DD
  balanceDueOn?: string | null; // 법원 대금지급기한 통지서 날짜
  paidOn?: string | null;       // 잔금 납부일
}

export type StepState = 'done' | 'overdue' | 'soon' | 'upcoming' | 'waiting';

export interface TimelineStep {
  key: string;
  label: string;
  date: string | null;  // null = 앞 단계(잔금 납부) 전이라 아직 계산 불가
  estimated: boolean;
  basis: string;
  state: StepState;
  dDay: number | null;  // 오늘 기준 남은 일수(음수 = 지남)
}

const DAY_MS = 86_400_000;

function parseDate(s: string): number {
  const m = /^(\d{4})-(\d{2})-(\d{2})$/.exec(s);
  if (!m) throw new Error(`날짜 형식 오류: ${s}`);
  return Date.UTC(Number(m[1]), Number(m[2]) - 1, Number(m[3]));
}

function fmt(t: number): string {
  return new Date(t).toISOString().slice(0, 10);
}

function addDays(s: string, days: number): string {
  return fmt(parseDate(s) + days * DAY_MS);
}

/** 달 단위 더하기 — 말일 넘침은 그 달 말일로 맞춘다(1-31 + 1월 → 2-28/29). */
function addMonths(s: string, months: number): string {
  const d = new Date(parseDate(s));
  const target = new Date(Date.UTC(d.getUTCFullYear(), d.getUTCMonth() + months, 1));
  const lastDay = new Date(Date.UTC(target.getUTCFullYear(), target.getUTCMonth() + 1, 0)).getUTCDate();
  target.setUTCDate(Math.min(d.getUTCDate(), lastDay));
  return fmt(target.getTime());
}

/** 단계 상태 — done 은 호출부가 정한다(잔금 납부처럼 사실로 확인된 것만). */
function stateOf(date: string | null, today: string, done: boolean): { state: StepState; dDay: number | null } {
  if (date == null) return { state: 'waiting', dDay: null };
  const dDay = Math.round((parseDate(date) - parseDate(today)) / DAY_MS);
  if (done) return { state: 'done', dDay };
  if (dDay < 0) return { state: 'overdue', dDay };
  return { state: dDay <= 7 ? 'soon' : 'upcoming', dDay };
}

export function postWinTimeline(input: PostWinInput, today: string): TimelineStep[] {
  const decision = addDays(input.wonOn, 7);
  const confirmed = addDays(decision, 7);
  const balanceDue = input.balanceDueOn ?? addDays(confirmed, 30);
  const paid = input.paidOn ?? null;
  const pastByDate = (d: string): boolean => parseDate(d) < parseDate(today);
  const steps: Omit<TimelineStep, 'state' | 'dDay'>[] = [
    { key: 'decision', label: '매각허가결정', date: decision, estimated: true, basis: '매각기일부터 1주 이내(민사집행법 §109)' },
    { key: 'confirmed', label: '매각허가 확정', date: confirmed, estimated: true, basis: '즉시항고 기간 1주(§129)' },
    {
      key: 'balance', label: '대금지급기한', date: balanceDue, estimated: input.balanceDueOn == null,
      basis: input.balanceDueOn == null ? '확정 후 1월 안 — 법원 통지서 날짜로 바꿔 넣으세요(§142)' : '법원 통지서',
    },
    { key: 'acq_tax', label: '취득세 신고·납부', date: paid ? addDays(paid, 60) : null, estimated: false, basis: '대금 완납일부터 60일(지방세법 §20)' },
    { key: 'delivery_order', label: '인도명령 신청 기한', date: paid ? addMonths(paid, 6) : null, estimated: false, basis: '대금 납부 후 6월 이내(§136) — 넘기면 명도소송' },
  ];
  return steps.map((s) => {
    // 결정·확정은 날짜가 지나면 진행된 것으로 본다(법원 일정). 잔금은 납부일이 있어야만 완료.
    const done = s.key === 'balance' ? paid != null : (s.key === 'decision' || s.key === 'confirmed') ? pastByDate(s.date!) : false;
    return { ...s, ...stateOf(s.date, today, done) };
  });
}

export interface ChecklistItem { key: string; label: string }
export interface ChecklistGroup { title: string; items: ChecklistItem[] }

/** 낙찰 후 할 일 — 키는 gm_post_win.checklist 에 저장되므로 바꾸지 않는다. */
export const POST_WIN_CHECKLIST: ChecklistGroup[] = [
  {
    title: '대출',
    items: [
      { key: 'loan_quotes', label: '경락잔금대출 상담 2곳 이상(한도·금리·중도상환수수료)' },
      { key: 'loan_approved', label: '대출 승인·자서 완료' },
      { key: 'loan_date_fixed', label: '대출 실행일 = 잔금 납부일로 법무사와 맞춤' },
    ],
  },
  {
    title: '잔금·등기',
    items: [
      { key: 'balance_paid', label: '잔금 납부(법원 보관금 납부)' },
      { key: 'acq_tax_paid', label: '취득세 신고·납부' },
      { key: 'registry_commission', label: '소유권이전·말소 등기촉탁 신청서 제출' },
    ],
  },
  {
    title: '명도',
    items: [
      { key: 'occupant_contact', label: '점유자 첫 면담(이사 일정·이사비 의사)' },
      { key: 'delivery_order_filed', label: '인도명령 신청(잔금과 동시 권장)' },
      { key: 'move_out_agreement', label: '이사합의서 작성(날짜·이사비·관리비 정산)' },
      { key: 'enforcement_filed', label: '합의 실패 시 강제집행 신청' },
      { key: 'keys_received', label: '열쇠 인수·관리비 정산·공과금 명의 변경' },
    ],
  },
];

export const POST_WIN_KEYS: ReadonlySet<string> = new Set(POST_WIN_CHECKLIST.flatMap((g) => g.items.map((i) => i.key)));
