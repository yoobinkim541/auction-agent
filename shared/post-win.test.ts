import { describe, expect, it } from 'vitest';
import { postWinTimeline, type TimelineStep } from './post-win.ts';

const byKey = (steps: TimelineStep[]) => Object.fromEntries(steps.map((s) => [s.key, s]));

describe('postWinTimeline', () => {
  it('통지서가 없으면 대금지급기한을 낙찰 + 44일로 추정하고 잔금 이후 기한은 비워 둔다', () => {
    const s = byKey(postWinTimeline({ wonOn: '2026-12-01' }, '2026-12-03'));
    expect(s.decision!.date).toBe('2026-12-08');
    expect(s.confirmed!.date).toBe('2026-12-15');
    expect(s.balance).toMatchObject({ date: '2027-01-14', estimated: true, state: 'upcoming' });
    expect(s.acq_tax).toMatchObject({ date: null, state: 'waiting' });
    expect(s.delivery_order).toMatchObject({ date: null, state: 'waiting' });
  });

  it('통지서 날짜가 추정보다 우선하고, 지났는데 미납이면 overdue 다', () => {
    const s = byKey(postWinTimeline({ wonOn: '2026-12-01', balanceDueOn: '2027-01-05' }, '2027-01-06'));
    expect(s.balance).toMatchObject({ date: '2027-01-05', estimated: false, state: 'overdue', dDay: -1 });
  });

  it('잔금 납부일로 취득세 60일·인도명령 6개월을 계산하고 말일 넘침은 그 달 말일로 맞춘다', () => {
    const s = byKey(postWinTimeline({ wonOn: '2026-07-20', paidOn: '2026-08-31' }, '2026-09-01'));
    expect(s.balance!.state).toBe('done');
    expect(s.acq_tax).toMatchObject({ date: '2026-10-30', state: 'upcoming' });
    expect(s.delivery_order!.date).toBe('2027-02-28');
  });

  it('7일 안의 기한은 soon 이다', () => {
    const s = byKey(postWinTimeline({ wonOn: '2026-12-01', balanceDueOn: '2026-12-20' }, '2026-12-14'));
    expect(s.balance).toMatchObject({ state: 'soon', dDay: 6 });
  });
});
