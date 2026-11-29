/**
 * Phase3+ 근거 기반 복기(Postmortem) → 규칙·피처·개인선호 개선 폐루프 모듈(순수 함수).
 *
 * 1) 누적된 서프라이즈 복기(gm_postmortems)의 반복 태그 패턴을 클러스터링해
 *    실제 엔진/피처 개선 티켓과 Vitest 회귀 테스트 초안을 생성한다.
 * 2) 사용자의 판단 저널(gm_decision_events)을 집계해 개인 투자 선호 리포트를 생성한다
 *    (표본 >= 50건일 때만 개인화 참고 허용 — 기존 DB 규칙과 동일).
 */

export interface PostmortemRecord {
  caseNo: string;
  surpriseType: string;
  propertyType: string;
  region: string;
  tags: string[];
  reason: string;
  residualPct?: number | null;
}

export interface DecisionJournalRecord {
  decision: string;
  reasonCode: string | null;
  propertyType?: string | null;
  targetBid?: number | null;
  hardCapBid?: number | null;
}

export interface ImprovementProposal {
  tag: string;
  count: number;
  dominantSurprise: string;
  topPropertyTypes: string[];
  targetModule: string;
  actionSummary: string;
  sampleCases: string[];
  regressionTestHint: string;
}

export interface PersonalPreferenceProfile {
  sampleSize: number;
  eligibleForPersonalization: boolean;
  topRejectReasons: { reason: string; count: number; sharePct: number }[];
  preferredTypes: { propertyType: string; count: number }[];
  medianBidToCapRatio: number | null;
  summary: string;
}

const TAG_ACTION_MAP: Record<string, { targetModule: string; actionSummary: string; testHint: string }> = {
  재건축: {
    targetModule: 'pipeline/location/valuation.ts & pipeline/cost/acquisition.ts',
    actionSummary: '정비구역(재건축) 물건의 대지지분 프리미엄과 조합원 지위승계 가능 여부를 시세·예상낙찰가 피처로 분리 반영',
    testHint: '정비구역 아파트의 예상낙찰가율 상향 및 현금청산 위험 분리 테스트 추가',
  },
  재개발: {
    targetModule: 'pipeline/legal/risk.ts & pipeline/location/valuation.ts',
    actionSummary: '재개발 구역 내 빌라의 권리산정기준일 통과 여부와 토지잔여가치(개별공시지가) 가중치 보강',
    testHint: '재개발 구역 빌라의 입주권/현금청산 분기 리스크 판정 회귀 테스트 추가',
  },
  저층기피: {
    targetModule: 'pipeline/location/valuation.ts (floorAdjustmentPct)',
    actionSummary: '지층·반지하·1층 할인계수를 물건유형별 실측 잔차에 맞춰 재보정',
    testHint: '지층·1층 빌라/아파트의 보수적 가치 할인율 검증 테스트 추가',
  },
  신축: {
    targetModule: 'scripts/ml/avm.py & scripts/backfill-building-register.ts',
    actionSummary: '건축HUB 사용승인연도 백필 후 5년 이하 신축 프리미엄 피처(building_age) 반영',
    testHint: '신축 빌라/오피스텔 동·연식±5년 비교군 매칭 정확도 테스트 추가',
  },
  전세가율: {
    targetModule: 'pipeline/income/yield.ts & pipeline/select/score.ts',
    actionSummary: '고전세가율(무피 후보) 물건의 경쟁 과열(낙찰가율 상승)을 예상낙찰가 모델 피처에 추가',
    testHint: '고전세가율(>=80%) 매물의 예상낙찰가 상향 보정 테스트 추가',
  },
  특수권리감수: {
    targetModule: 'pipeline/rights/engine.ts (classifyRiskTiers)',
    actionSummary: '금액 상한 정량화 가능 리스크(위반건축물·체납관리비·배당요구 임차인)를 헤지 불가 리스크와 분리해 특수물건 알파 후보로 추적',
    testHint: '정량화 가능 리스크 상한 차감 후 세후 마진 계산 테스트 추가',
  },
  역세권: {
    targetModule: 'pipeline/location/index.ts & scripts/ml/offline_eval.py',
    actionSummary: '초역세권(도보 5분 이내) POI 거리 피처를 낙찰가율 앙상블에 추가',
    testHint: '역세권 거리별 낙찰가율 보정 테스트 추가',
  },
  학군: {
    targetModule: 'pipeline/location/index.ts & scripts/ml/offline_eval.py',
    actionSummary: '학원가 밀집도(academyCount)를 아파트 낙찰가율 예측 피처에 반영',
    testHint: '학원가 밀집 아파트 경쟁 압력 반영 테스트 추가',
  },
};

/** 누적 복기 태그를 클러스터링해 우선순위별 규칙·피처 개선 제안서를 생성한다(순수). */
export function clusterPostmortemPatterns(
  records: readonly PostmortemRecord[],
  minCount = 3,
): ImprovementProposal[] {
  const byTag = new Map<string, PostmortemRecord[]>();
  for (const r of records) {
    for (const tag of r.tags) {
      if (!tag || tag === '기타') continue;
      const arr = byTag.get(tag);
      if (arr) arr.push(r);
      else byTag.set(tag, [r]);
    }
  }

  const proposals: ImprovementProposal[] = [];
  for (const [tag, list] of byTag.entries()) {
    if (list.length < minCount) continue;
    const surpCounts = new Map<string, number>();
    const typeCounts = new Map<string, number>();
    for (const item of list) {
      surpCounts.set(item.surpriseType, (surpCounts.get(item.surpriseType) ?? 0) + 1);
      typeCounts.set(item.propertyType, (typeCounts.get(item.propertyType) ?? 0) + 1);
    }
    const dominantSurprise = [...surpCounts.entries()].sort((a, b) => b[1] - a[1])[0]?.[0] ?? 'unknown';
    const topPropertyTypes = [...typeCounts.entries()].sort((a, b) => b[1] - a[1]).slice(0, 2).map(([k]) => k);
    const meta = TAG_ACTION_MAP[tag] ?? {
      targetModule: 'pipeline/select/score.ts & scripts/ml/offline_eval.py',
      actionSummary: `'${tag}' 요인(${list.length}건 반복)을 정량 피처 또는 체크리스트 규칙으로 인코딩 검토`,
      testHint: `${tag} 패턴 대표 사건(${list[0]?.caseNo ?? ''}) 회귀 테스트 케이스 추가`,
    };
    proposals.push({
      tag,
      count: list.length,
      dominantSurprise,
      topPropertyTypes,
      targetModule: meta.targetModule,
      actionSummary: meta.actionSummary,
      sampleCases: list.slice(0, 5).map((x) => x.caseNo),
      regressionTestHint: meta.testHint,
    });
  }

  return proposals.sort((a, b) => b.count - a.count);
}

/** 판단 저널(gm_decision_events) 집계 → 개인 투자 선호 프로파일 요약(순수). */
export function summarizePersonalPreferences(events: readonly DecisionJournalRecord[]): PersonalPreferenceProfile {
  const sampleSize = events.length;
  const eligible = sampleSize >= 50;
  const rejectCounts = new Map<string, number>();
  const positiveTypeCounts = new Map<string, number>();
  const bidRatios: number[] = [];

  let totalRejects = 0;
  for (const e of events) {
    if ((e.decision === 'rejected' || e.decision === 'hold') && e.reasonCode) {
      totalRejects++;
      rejectCounts.set(e.reasonCode, (rejectCounts.get(e.reasonCode) ?? 0) + 1);
    }
    if ((e.decision === 'favorite' || e.decision === 'fieldwork' || e.decision === 'bid_review') && e.propertyType) {
      positiveTypeCounts.set(e.propertyType, (positiveTypeCounts.get(e.propertyType) ?? 0) + 1);
    }
    if (e.targetBid && e.hardCapBid && e.hardCapBid > 0) {
      bidRatios.push(e.targetBid / e.hardCapBid);
    }
  }

  const topRejectReasons = [...rejectCounts.entries()]
    .sort((a, b) => b[1] - a[1])
    .slice(0, 5)
    .map(([reason, count]) => ({
      reason,
      count,
      sharePct: totalRejects > 0 ? Math.round((count / totalRejects) * 1000) / 10 : 0,
    }));
  const preferredTypes = [...positiveTypeCounts.entries()]
    .sort((a, b) => b[1] - a[1])
    .map(([propertyType, count]) => ({ propertyType, count }));

  bidRatios.sort((a, b) => a - b);
  const medianBidToCapRatio = bidRatios.length > 0
    ? Math.round(bidRatios[Math.floor(bidRatios.length / 2)]! * 1000) / 1000
    : null;

  const summary = sampleSize === 0
    ? '판단 저널 기록이 아직 없습니다.'
    : `${sampleSize}건 누적 (${eligible ? '개인화 참고 가능' : `개인화 기준 50건 미만 — ${50 - sampleSize}건 더 필요`})`
      + (topRejectReasons[0] ? ` · 최다 보류/제외 사유: ${topRejectReasons[0].reason}(${topRejectReasons[0].sharePct}%)` : '')
      + (medianBidToCapRatio != null ? ` · 목표입찰/상한 중앙비율 ${(medianBidToCapRatio * 100).toFixed(1)}%` : '');

  return {
    sampleSize,
    eligibleForPersonalization: eligible,
    topRejectReasons,
    preferredTypes,
    medianBidToCapRatio,
    summary,
  };
}

/** 자동 개선 제안서 Markdown 렌더링(artifacts/ml/improvement-proposals.md 저장용). */
export function renderImprovementReportMarkdown(
  proposals: readonly ImprovementProposal[],
  pref: PersonalPreferenceProfile,
  generatedAtIso = new Date().toISOString(),
): string {
  const lines: string[] = [
    '# 경매 분석 엔진 자동 복기·개선 제안서',
    '',
    `생성 시각: ${generatedAtIso}`,
    '',
    '> 이 문서는 서프라이즈 복기(`gm_postmortems`)와 판단 저널(`gm_decision_events`)에서 도출한 개선 후보입니다. 권리 하드룰 및 운영 입찰가는 사람 검수·백테스트 통과 후에만 반영합니다.',
    '',
    '## 1. 반복 오차 패턴 → 규칙·피처 개선 후보',
    '',
  ];

  if (proposals.length === 0) {
    lines.push('- 최소 반복 기준(3건 이상)을 넘은 신규 오차 패턴이 아직 없습니다.');
  } else {
    lines.push('| 순위 | 태그 | 건수 | 주 서프라이즈 | 주요 유형 | 대상 모듈 | 제안 액션 |');
    lines.push('| --- | --- | ---: | --- | --- | --- | --- |');
    proposals.forEach((p, idx) => {
      lines.push(`| ${idx + 1} | ${p.tag} | ${p.count} | ${p.dominantSurprise} | ${p.topPropertyTypes.join(', ')} | \`${p.targetModule}\` | ${p.actionSummary} |`);
    });
    lines.push('', '### 회귀 테스트 초안 가이드');
    for (const p of proposals.slice(0, 5)) {
      lines.push(`- **${p.tag}** (사례: ${p.sampleCases.join(', ')}): ${p.regressionTestHint}`);
    }
  }

  lines.push('', '## 2. 개인 투자 선호 프로파일 (판단 저널 집계)', '', `- ${pref.summary}`);
  if (pref.topRejectReasons.length > 0) {
    lines.push(`- 주요 보류/제외 사유: ${pref.topRejectReasons.map((r) => `${r.reason} ${r.count}건(${r.sharePct}%)`).join(' · ')}`);
  }
  if (pref.preferredTypes.length > 0) {
    lines.push(`- 선호 물건 유형(관심·임장·입찰검토): ${pref.preferredTypes.map((t) => `${t.propertyType} ${t.count}건`).join(' · ')}`);
  }
  lines.push('');
  return lines.join('\n');
}
