import { describe, it, expect } from 'vitest';
import {
  analyzeRights, findMalsoBasis, compareEntries,
  simulateAssumedAtBid, solveBidAwareMaxSafeBid, distributionAtBid,
} from './engine.ts';
import type { RightsInput, RegistryEntry, Tenant } from '../../shared/types.ts';

const 만 = 10_000;
const 억 = 100_000_000;

function makeInput(
  over: Omit<Partial<RightsInput>, 'listing'> & { listing?: Partial<RightsInput['listing']> } = {},
): RightsInput {
  return {
    listing: {
      caseNo: '2024타경0001',
      court: '서울중앙지방법원',
      address: '서울특별시 강남구 역삼동 123',
      minBidPrice: 5 * 억,
      appraisalValue: 7 * 억,
      isCollectiveBuilding: true,
      ...(over.listing ?? {}),
    },
    registry: over.registry ?? [],
    tenants: over.tenants ?? [],
    landRegistry: over.landRegistry,
    statementSeniorDate: over.statementSeniorDate,
    notes: over.notes,
  };
}

function reg(kind: RegistryEntry['kind'], receiptDate: string, extra: Partial<RegistryEntry> = {}): RegistryEntry {
  return { kind, receiptDate, ...extra };
}
function tenant(over: Partial<Tenant> = {}): Tenant {
  return { deposit: 5000 * 만, demandedDistribution: false, occupied: true, ...over };
}

describe('정렬 / 말소기준권리', () => {
  it('접수일 → 접수번호 순으로 정렬', () => {
    const a = reg('geunjeodang', '2020-01-10', { receiptNo: 5 });
    const b = reg('geunjeodang', '2020-01-10', { receiptNo: 2 });
    expect(compareEntries(a, b)).toBeGreaterThan(0);
  });

  it('말소기준권리는 후보 중 최선순위 근저당', () => {
    const r = [
      reg('gaapryu', '2021-03-01'),
      reg('geunjeodang', '2019-06-15'),
      reg('geunjeodang', '2020-01-10'),
    ];
    const malso = findMalsoBasis(r);
    expect(malso?.receiptDate).toBe('2019-06-15');
  });

  it('가압류가 근저당보다 빠르면 가압류가 말소기준', () => {
    const r = [reg('geunjeodang', '2020-01-10'), reg('gaapryu', '2019-12-01')];
    expect(findMalsoBasis(r)?.kind).toBe('gaapryu');
  });

  it('후보가 없으면 null', () => {
    expect(findMalsoBasis([reg('jisangwon', '2020-01-01')])).toBeNull();
  });
});

describe('인수/소멸 분류', () => {
  const malsoR = reg('geunjeodang', '2020-06-01');

  it('근저당(금전권리)은 순위 무관 소멸', () => {
    const res = analyzeRights(makeInput({ registry: [malsoR, reg('geunjeodang', '2019-01-01')] }));
    const all = res.classified.filter((c) => c.entry.kind === 'geunjeodang');
    expect(all.every((c) => c.disposition === 'extinguished')).toBe(true);
  });

  it('선순위 지상권은 인수', () => {
    const res = analyzeRights(makeInput({ registry: [malsoR, reg('jisangwon', '2019-01-01')] }));
    const ji = res.classified.find((c) => c.entry.kind === 'jisangwon')!;
    expect(ji.disposition).toBe('assumed');
  });

  it('후순위 지상권은 소멸', () => {
    const res = analyzeRights(makeInput({ registry: [malsoR, reg('jisangwon', '2021-01-01')] }));
    const ji = res.classified.find((c) => c.entry.kind === 'jisangwon')!;
    expect(ji.disposition).toBe('extinguished');
  });

  it('건물철거 가처분은 순위 무관 인수', () => {
    const res = analyzeRights(makeInput({ registry: [malsoR, reg('cheolgeo_gacheobun', '2022-01-01')] }));
    const g = res.classified.find((c) => c.entry.kind === 'cheolgeo_gacheobun')!;
    expect(g.disposition).toBe('assumed');
  });

  it('선순위 전세권: 배당요구 없으면 인수, 있으면 소멸', () => {
    const noDemand = analyzeRights(makeInput({ registry: [malsoR, reg('jeonse', '2019-01-01', { amount: 3 * 억 })] }));
    expect(noDemand.classified.find((c) => c.entry.kind === 'jeonse')!.disposition).toBe('assumed');

    const demand = analyzeRights(makeInput({ registry: [malsoR, reg('jeonse', '2019-01-01', { amount: 3 * 억, demandedDistribution: true })] }));
    expect(demand.classified.find((c) => c.entry.kind === 'jeonse')!.disposition).toBe('extinguished');
  });
});

describe('임차인 대항력 — 익일 0시 규칙', () => {
  const malsoDate = '2020-01-10';
  const r = [reg('geunjeodang', malsoDate)];

  const cases: { name: string; moveIn: string; expect: boolean }[] = [
    { name: '전입 = 말소일 → 대항력 발생 익일 → 무대항력', moveIn: '2020-01-10', expect: false },
    { name: '전입 = 말소 전날 → 대항력일=말소일 → 대항력 있음', moveIn: '2020-01-09', expect: true },
    { name: '전입 = 말소 다음날 → 무대항력', moveIn: '2020-01-11', expect: false },
    { name: '전입이 훨씬 빠름 → 대항력 있음', moveIn: '2018-05-01', expect: true },
  ];

  for (const c of cases) {
    it(c.name, () => {
      const res = analyzeRights(makeInput({
        registry: r,
        tenants: [tenant({ moveInDate: c.moveIn, occupancyDate: c.moveIn })],
      }));
      expect(res.tenants[0]!.hasOpposition).toBe(c.expect);
    });
  }

  it('점유 미확인이면 대항요건 불충족', () => {
    const res = analyzeRights(makeInput({ registry: r, tenants: [tenant({ moveInDate: '2018-01-01', occupied: false })] }));
    expect(res.tenants[0]!.hasOpposition).toBe(false);
  });

  it('말소기준권리 없으면 대항요건 갖춘 임차인은 대항력 있음', () => {
    const res = analyzeRights(makeInput({ registry: [reg('jisangwon', '2021-01-01')], tenants: [tenant({ moveInDate: '2020-01-01', occupancyDate: '2020-01-01' })] }));
    expect(res.tenants[0]!.hasOpposition).toBe(true);
  });
});

describe('우선변제권 / 소액임차인', () => {
  it('확정일자 있으면 우선변제권', () => {
    const res = analyzeRights(makeInput({
      registry: [reg('geunjeodang', '2024-01-01')],
      tenants: [tenant({ moveInDate: '2024-02-01', occupancyDate: '2024-02-01', fixedDate: '2024-02-01' })],
    }));
    expect(res.tenants[0]!.hasPriorityRepayment).toBe(true);
  });

  it('서울 2023년 기준: 보증금 1.6억은 소액임차인(상한 1.65억)', () => {
    const res = analyzeRights(makeInput({
      registry: [reg('geunjeodang', '2024-01-01')],
      tenants: [tenant({ deposit: 16000 * 만, moveInDate: '2024-02-01', occupancyDate: '2024-02-01' })],
    }));
    expect(res.tenants[0]!.isSmallTenant).toBe(true);
    expect(res.tenants[0]!.minPriorityAmount).toBe(5500 * 만);
  });

  it('서울 기준 초과 보증금(2억)은 소액임차인 아님', () => {
    const res = analyzeRights(makeInput({
      registry: [reg('geunjeodang', '2024-01-01')],
      tenants: [tenant({ deposit: 2 * 억, moveInDate: '2024-02-01', occupancyDate: '2024-02-01' })],
    }));
    expect(res.tenants[0]!.isSmallTenant).toBe(false);
    expect(res.tenants[0]!.minPriorityAmount).toBe(0);
  });

  it('소액임차인 기준은 근저당(담보물권) 설정일 기준 — 2015년 설정이면 옛 기준 적용', () => {
    // 2014-01-01~2016-03-30 서울 상한 9500만. 보증금 1억은 소액 아님(당시 기준).
    const res = analyzeRights(makeInput({
      registry: [reg('geunjeodang', '2015-05-01')],
      tenants: [tenant({ deposit: 1 * 억, moveInDate: '2016-01-01', occupancyDate: '2016-01-01' })],
    }));
    expect(res.tenants[0]!.isSmallTenant).toBe(false);
  });
});

describe('인수금액 / 위험등급', () => {
  it('선순위 대항력 임차인 + 배당요구 없음 → 보증금 전액 인수, risky', () => {
    const res = analyzeRights(makeInput({
      registry: [reg('geunjeodang', '2021-01-01')],
      tenants: [tenant({ deposit: 3 * 억, moveInDate: '2019-01-01', occupancyDate: '2019-01-01', demandedDistribution: false })],
    }));
    expect(res.assumedAmount).toBe(3 * 억);
    expect(res.isClean).toBe(false);
    expect(['risky', 'review_required']).toContain(res.riskGrade);
  });

  it('후순위 임차인은 인수 0', () => {
    const res = analyzeRights(makeInput({
      registry: [reg('geunjeodang', '2019-01-01')],
      tenants: [tenant({ deposit: 3 * 억, moveInDate: '2021-01-01', occupancyDate: '2021-01-01' })],
    }));
    expect(res.assumedAmount).toBe(0);
  });

  it('권리 깨끗한 매물(임차인 없음, 근저당만) → clean & 인수 0', () => {
    const res = analyzeRights(makeInput({ registry: [reg('geunjeodang', '2020-01-01'), reg('gyeongmae_gaesi', '2024-01-01')] }));
    expect(res.assumedAmount).toBe(0);
    expect(res.isClean).toBe(true);
    expect(res.riskGrade).toBe('clean');
  });
});

describe('레드플래그', () => {
  it("지상권 개요란이 '해당사항없음'이면 법정지상권 표시를 붙이지 않는다 — 다른 칸의 언급은 그대로 잡는다", () => {
    const kinds = (notes: string[]) => analyzeRights(makeInput({ registry: [reg('geunjeodang', '2020-01-01')], notes })).redFlags.map((f) => f.kind);
    expect(kinds(['인수권리: 해당사항없음', '법정지상권: 해당사항없음'])).not.toContain('beopjeong_jisangwon');
    expect(kinds(['건물에 대한 관습법상 법정지상권이 부존재하여 철거 주문 있음', '법정지상권: 해당사항없음'])).toContain('beopjeong_jisangwon');
    expect(kinds(['법정지상권: 건물에 대한 법정지상권 성립여부 불분명'])).toContain('beopjeong_jisangwon');
  });

  it('비고에 유치권 → danger + 사람 검토', () => {
    const res = analyzeRights(makeInput({ registry: [reg('geunjeodang', '2020-01-01')], notes: ['유치권 신고 있음(공사대금)'] }));
    const f = res.redFlags.find((x) => x.kind === 'yuchigwon');
    expect(f?.severity).toBe('danger');
    expect(f?.needsHumanReview).toBe(true);
    expect(res.riskGrade).toBe('review_required');
  });

  it('대지권 미등기 → review_required', () => {
    const res = analyzeRights(makeInput({ registry: [reg('geunjeodang', '2020-01-01')], notes: ['대지권 미등기'] }));
    expect(res.riskGrade).toBe('review_required');
  });

  it('선순위 대항력 임차인 → senior_tenant 플래그', () => {
    const res = analyzeRights(makeInput({
      registry: [reg('geunjeodang', '2021-01-01')],
      tenants: [tenant({ moveInDate: '2019-01-01', occupancyDate: '2019-01-01' })],
    }));
    expect(res.redFlags.some((f) => f.kind === 'senior_tenant')).toBe(true);
  });
});

describe('analyzeRights — 보증금 파싱 실패', () => {
  it('임차인 보증금 파싱 실패는 사람 검토로 올리고 클린으로 판정하지 않는다', () => {
    const res = analyzeRights(makeInput({ tenants: [tenant({ moveInDate: '2020-01-01', occupancyDate: '2020-01-01', depositParseFailed: true })] }));
    expect(res.riskGrade).toBe('review_required');
    expect(res.warnings.some((w) => w.includes('보증금 파싱 실패'))).toBe(true);
  });
});

describe('고도화 엣지케이스 — 전세권 말소기준·임차권등기·상가임대차·전소유자 가압류·대위변제·입찰가 연동 배당', () => {
  it('배당요구한 최선순위 전세권은 말소기준권리가 되고 소멸한다(민사집행법 §91④)', () => {
    const res = analyzeRights(makeInput({
      registry: [
        reg('jeonse', '2018-01-01', { amount: 2 * 억, demandedDistribution: true }),
        reg('geunjeodang', '2020-01-01', { amount: 2 * 억 }),
      ],
    }));
    expect(res.malsoBasis.entry?.kind).toBe('jeonse');
    expect(res.malsoBasis.date).toBe('2018-01-01');
    expect(res.classified.find((c) => c.entry.kind === 'jeonse')?.disposition).toBe('extinguished');
  });

  it('임차권등기명령 완료 임차인은 퇴거(occupied=false) 후에도 대항력과 당연배당을 유지한다', () => {
    const res = analyzeRights(makeInput({
      registry: [reg('geunjeodang', '2021-01-01', { amount: 2 * 억 })],
      tenants: [tenant({
        deposit: 3 * 억, moveInDate: '2019-01-01', occupancyDate: '2019-01-01',
        occupied: false, hasLeaseRegistration: true, demandedDistribution: false,
      })],
    }));
    expect(res.tenants[0]!.hasOpposition).toBe(true);
    expect(res.tenants[0]!.validDemand).toBe(true);
  });

  it('상가임대차는 환산보증금(보증금+월세×100) 기준으로 상임법 소액임차인을 판정한다', () => {
    // 서울 상가 기준 6,500만 이하: 보증금 4,000만 + 월세 20만×100 = 6,000만 → 소액임차인(2,200만)
    const small = analyzeRights(makeInput({
      registry: [reg('geunjeodang', '2022-01-01')],
      tenants: [tenant({ deposit: 4000 * 만, monthlyRent: 20 * 만, moveInDate: '2022-05-01', occupancyDate: '2022-05-01', isCommercial: true })],
    }));
    expect(small.tenants[0]!.isSmallTenant).toBe(true);
    expect(small.tenants[0]!.minPriorityAmount).toBe(2200 * 만);

    // 보증금 4,000만 + 월세 30만×100 = 7,000만 > 6,500만 → 소액임차인 아님
    const large = analyzeRights(makeInput({
      registry: [reg('geunjeodang', '2022-01-01')],
      tenants: [tenant({ deposit: 4000 * 만, monthlyRent: 30 * 만, moveInDate: '2022-05-01', occupancyDate: '2022-05-01', isCommercial: true })],
    }));
    expect(large.tenants[0]!.isSmallTenant).toBe(false);
  });

  it('전(前) 소유자 가압류는 소멸시키지 않고 인수·위험(prev_owner_gaapryu)으로 분류한다', () => {
    const res = analyzeRights(makeInput({
      registry: [
        reg('gaapryu', '2018-03-01', { amount: 8000 * 만, section: 'gabgu' }),
        reg('soyugwon', '2019-06-01', { section: 'gabgu' }),
        reg('geunjeodang', '2020-01-01', { amount: 3 * 억, section: 'eulgu' }),
      ],
    }));
    expect(res.malsoBasis.entry?.kind).toBe('geunjeodang');
    expect(res.classified.find((c) => c.entry.kind === 'gaapryu')?.disposition).toBe('assumed');
    expect(res.redFlags.some((f) => f.kind === 'prev_owner_gaapryu')).toBe(true);
    expect(res.assumedAmount).toBe(8000 * 만);
    expect(res.riskGrade).toBe('review_required');
  });

  it('소액 말소기준권리 뒤에 고액 후순위 임차인이 있으면 대위변제 함정(subrogation_trap)을 경고한다', () => {
    const res = analyzeRights(makeInput({
      registry: [reg('geunjeodang', '2020-01-01', { amount: 2000 * 만 })],
      tenants: [tenant({ deposit: 3 * 억, moveInDate: '2020-06-01', occupancyDate: '2020-06-01' })],
    }));
    expect(res.subrogationRisk).not.toBeNull();
    expect(res.redFlags.some((f) => f.kind === 'subrogation_trap')).toBe(true);
    expect(res.riskGrade).toBe('review_required');
  });

  it('입찰가 연동 배당 시뮬레이션: 입찰가가 높아질수록 대항력·배당요구 임차인 인수액이 줄어든다', () => {
    const inp = makeInput({
      listing: { minBidPrice: 2 * 억, appraisalValue: 5 * 억 },
      registry: [reg('geunjeodang', '2021-01-01', { amount: 2 * 억 })],
      tenants: [tenant({
        deposit: 3 * 억, moveInDate: '2019-01-01', occupancyDate: '2019-01-01',
        fixedDate: '2019-01-01', demandedDistribution: true,
      })],
    });
    const at2 = simulateAssumedAtBid(inp, 2 * 억);
    const at3 = simulateAssumedAtBid(inp, 3 * 억);
    expect(at2.assumedAmount).toBe(1 * 억);
    expect(at3.assumedAmount).toBe(0);

    const solved = solveBidAwareMaxSafeBid({
      rightsInput: inp,
      conservativeValue: 5 * 억,
      targetMarginPct: 0.15, // 상한 4.25억
      taxRatePctAtBid: () => 1.1,
      fixedNonTaxCosts: 500 * 만,
    });
    expect(solved.assumedAtMaxBid).toBe(0);
    expect(solved.maxSafeBid).toBeGreaterThan(3 * 억);
    expect(solved.maxSafeBid).toBeLessThanOrEqual(4.2 * 억);
  });
});

describe('distributionAtBid — 저장된 분석으로 입찰가별 예상 배당', () => {
  const seniorTenant = tenant({
    name: '김임차', deposit: 3 * 억, moveInDate: '2019-01-01', occupancyDate: '2019-01-01',
    fixedDate: '2019-01-01', demandedDistribution: true,
  });

  it('원 입력으로 다시 계산한 것과 인수금액·배당 줄이 같다', () => {
    const inp = makeInput({
      listing: { minBidPrice: 2 * 억 },
      registry: [reg('soyugwon', '2018-01-01'), reg('geunjeodang', '2021-01-01', { amount: 2 * 억 }), reg('gaapryu', '2022-03-01', { amount: 5000 * 만 })],
      tenants: [seniorTenant, tenant({ deposit: 4000 * 만, moveInDate: '2022-05-01', occupancyDate: '2022-05-01', demandedDistribution: true })],
    });
    const stored = analyzeRights(inp);
    for (const bid of [0, 1 * 억, 2 * 억, 3.5 * 억, 6 * 억]) {
      const fresh = simulateAssumedAtBid(inp, bid);
      const d = distributionAtBid(stored, bid);
      expect(d.assumedAmount).toBe(fresh.assumedAmount);
      expect(d.lines).toEqual(fresh.distribution);
      expect(d.assumedWorst).toBe(d.assumedAmount);
      expect(d.unknownAmountClaims).toBe(0);
    }
    expect(distributionAtBid(stored, 2 * 억).assumedAmount).toBe(stored.assumedAmount); // 저장값 = 최저가 기준
  });

  it('임차인별 배당·미배당과 남는 금액', () => {
    const stored = analyzeRights(makeInput({
      registry: [reg('geunjeodang', '2021-01-01', { amount: 1 * 억 })],
      tenants: [seniorTenant],
    }));
    const low = distributionAtBid(stored, 2 * 억);
    expect(low.tenants).toEqual([{
      name: '김임차', deposit: 3 * 억, paid: 2 * 억, paidWorst: 2 * 억, hasOpposition: true, validDemand: true,
      demandedDistribution: true, notes: stored.tenants[0]!.notes,
    }]);
    expect(low.assumedAmount).toBe(1 * 억);
    expect(low.surplus).toBe(0);

    const high = distributionAtBid(stored, 5 * 억);
    expect(high.tenants[0]!.paid).toBe(3 * 억);
    expect(high.assumedAmount).toBe(0);
    expect(high.surplus).toBe(1 * 억); // 5억 − 임차인 3억 − 근저당 1억
    expect(high.lines.reduce((s, l) => s + l.amount, 0) + high.surplus).toBe(5 * 억);
  });

  it('채권액 모르는 근저당이 임차인 확정일자보다 앞서면 인수금액을 구간으로 낸다', () => {
    // 대항력은 2019년(근저당보다 앞), 우선변제 순위는 확정일자 2022년(근저당보다 뒤).
    const stored = analyzeRights(makeInput({
      registry: [reg('geunjeodang', '2021-01-01')],
      tenants: [tenant({ deposit: 3 * 억, moveInDate: '2019-01-01', occupancyDate: '2019-01-01', fixedDate: '2022-01-01', demandedDistribution: true })],
    }));
    expect(stored.tenants[0]!.hasOpposition).toBe(true);
    const d = distributionAtBid(stored, 3 * 억);
    expect(d.unknownAmountClaims).toBe(1);
    expect(d.assumedAmount).toBe(0); // 근저당 0원 가정 — 임차인이 전액 배당
    expect(d.tenants[0]!.paidWorst).toBe(0); // 근저당이 다 가져가는 가정
    expect(d.assumedWorst).toBe(3 * 억);
    expect(d.lines.every((l) => !l.label.includes('근저당'))).toBe(true);
  });

  it('미상 근저당이 임차인보다 뒤면 구간이 생기지 않는다', () => {
    const stored = analyzeRights(makeInput({
      registry: [reg('geunjeodang', '2021-01-01')],
      tenants: [seniorTenant],
    }));
    const d = distributionAtBid(stored, 2 * 억);
    expect(d.unknownAmountClaims).toBe(1);
    expect(d.assumedAmount).toBe(1 * 억);
    expect(d.assumedWorst).toBe(1 * 억);
  });

  it('배당요구 안 한 대항력 임차인은 입찰가와 무관하게 전액 인수', () => {
    const stored = analyzeRights(makeInput({
      registry: [reg('geunjeodang', '2021-01-01', { amount: 1 * 억 })],
      tenants: [{ ...seniorTenant, demandedDistribution: false }],
    }));
    const d = distributionAtBid(stored, 10 * 억);
    expect(d.tenants[0]).toMatchObject({ paid: 0, validDemand: false, hasOpposition: true });
    expect(d.assumedAmount).toBe(3 * 억);
  });

  it('집행비용 공제는 배당재원에서 먼저 빠진다', () => {
    const stored = analyzeRights(makeInput({ registry: [reg('geunjeodang', '2021-01-01', { amount: 1 * 억 })], tenants: [seniorTenant] }));
    const d = distributionAtBid(stored, 2 * 억, { executionCostPct: 0.02 });
    expect(d.lines[0]).toMatchObject({ label: '경매 집행비용(추정)', amount: 400 * 만 });
    expect(d.tenants[0]!.paid).toBe(2 * 억 - 400 * 만);
    expect(d.assumedAmount).toBe(1 * 억 + 400 * 만);
    expect(d.surplus).toBe(0);
  });

  it('0·음수 입찰가는 배당 없음', () => {
    const stored = analyzeRights(makeInput({ registry: [reg('geunjeodang', '2021-01-01', { amount: 1 * 억 })], tenants: [seniorTenant] }));
    const d = distributionAtBid(stored, -5);
    expect(d.bidPrice).toBe(0);
    expect(d.lines).toEqual([]);
    expect(d.surplus).toBe(0);
    expect(d.assumedAmount).toBe(3 * 억);
  });

  it('미상 근저당과 임차인 확정일자가 같은 날이면 최악 가정에서 임차인 배당은 정확히 0', () => {
    const stored = analyzeRights(makeInput({
      registry: [reg('geunjeodang', '2022-01-01')],
      tenants: [tenant({ deposit: 3 * 억, moveInDate: '2019-01-01', occupancyDate: '2019-01-01', fixedDate: '2022-01-01', demandedDistribution: true })],
    }));
    expect(stored.tenants[0]!.priorityDate).toBe('2022-01-01');
    const d = distributionAtBid(stored, 3 * 억);
    expect(d.tenants[0]!.paid).toBe(3 * 억);
    expect(d.tenants[0]!.paidWorst).toBe(0); // 큰 유한값으로 안분하면 몇 원이 남는다 — 0 이어야 한다
    expect(d.assumedWorst).toBe(3 * 억);
  });

  it('숫자가 아닌 입찰가는 0 으로 본다', () => {
    const stored = analyzeRights(makeInput({ registry: [reg('geunjeodang', '2021-01-01')], tenants: [seniorTenant] }));
    for (const bad of [Number.NaN, Number.POSITIVE_INFINITY, Number.NEGATIVE_INFINITY]) {
      const d = distributionAtBid(stored, bad);
      expect(d.bidPrice).toBe(0);
      expect(d.surplus).toBe(0);
      expect(d.assumedAmount).toBe(3 * 억);
      expect(d.assumedWorst).toBe(3 * 억);
    }
  });

  it('조세 예비가 배당재원보다 커도 줄 합계와 남는 금액이 입찰가를 넘지 않는다', () => {
    const stored = analyzeRights(makeInput({ registry: [reg('geunjeodang', '2021-01-01', { amount: 1 * 억 })], tenants: [seniorTenant] }));
    const d = distributionAtBid(stored, 1 * 억, { executionCostPct: 0.02, seniorTaxReserve: 5 * 억 });
    expect(d.surplus).toBe(0);
    expect(d.lines.reduce((s, l) => s + l.amount, 0)).toBe(1 * 억);
    expect(d.tenants[0]!.paid).toBe(0);
  });

  it('종기를 넘긴 배당요구는 배당요구 여부와 함께 구분해 준다', () => {
    const stored = analyzeRights(makeInput({
      listing: { demandDeadline: '2024-06-01' },
      registry: [reg('geunjeodang', '2021-01-01', { amount: 1 * 억 })],
      tenants: [{ ...seniorTenant, demandDate: '2024-07-01' }],
    }));
    const t = distributionAtBid(stored, 5 * 억).tenants[0]!;
    expect(t).toMatchObject({ validDemand: false, demandedDistribution: true, paid: 0 });
    expect(t.notes.some((n) => n.includes('종기 이후'))).toBe(true);
  });
});
