/**
 * 정비구역 표시 — 필지의 토지이용계획(VWorld 토지이용계획 속성)에서 정비사업 관련 지정만 골라낸다.
 * 표시 전용이다. 추천·정밀 평가·ML 입력으로 쓰지 않는다.
 */

/** 정비사업 관련 지정의 갈래. */
export type ZoneKind = 'redevelopment' | 'promotion' | 'planned' | 'improvement' | 'small' | 'regeneration';

/** note 는 구역 유형 설명이다. 필지가 그 안인지(포함·저촉·접함)는 relation 이 말한다. */
export const ZONE_KIND_META: Record<ZoneKind, { label: string; note: string }> = {
  redevelopment: { label: '정비구역', note: '도시정비법의 재개발·재건축 정비구역입니다.' },
  promotion: { label: '재정비촉진지구', note: '재정비촉진지구(뉴타운)입니다. 지구 안이라도 촉진구역이 아닌 존치지역일 수 있습니다.' },
  planned: { label: '정비예정구역', note: '기본계획상 정비예정구역입니다. 정비구역 지정 전 단계라 해제될 수 있습니다.' },
  improvement: { label: '주거환경개선', note: '주거환경개선사업 구역입니다.' },
  small: { label: '소규모주택정비', note: '소규모주택정비 관리지역(모아타운) 또는 가로주택·소규모재건축 사업시행구역입니다.' },
  regeneration: { label: '도시재생', note: '도시재생 활성화 지역입니다. 철거형 정비사업이 아닐 수 있습니다.' },
};

/** 2026-12-04 수도권 진행 물건 223필지의 응답에서 확인한 코드. */
const ZONE_KIND_BY_CODE: Record<string, ZoneKind> = {
  UDT100: 'redevelopment',
  UDA100: 'promotion',
  UDS100: 'improvement',
  UDK200: 'small',
  UDK300: 'small',
  UBX200: 'regeneration',
};

/** 코드를 모르는 지정은 이름으로 가른다. 위에서부터 먼저 맞는 것. '도시교통정비지역' 같은 무관한 이름은 어디에도 맞지 않는다. */
const ZONE_KIND_BY_NAME: { re: RegExp; kind: ZoneKind }[] = [
  { re: /정비예정구역/, kind: 'planned' },
  { re: /재정비촉진/, kind: 'promotion' },
  { re: /소규모주택정비|가로주택정비|소규모재건축|소규모재개발/, kind: 'small' },
  { re: /주거환경개선|주거환경관리/, kind: 'improvement' },
  { re: /도시재생/, kind: 'regeneration' },
  { re: /^정비구역|재개발.*구역|재건축.*구역|도시환경정비구역|주택재개발|주택재건축/, kind: 'redevelopment' },
];

export function classifyZone(code: string, name: string): ZoneKind | null {
  const byCode = ZONE_KIND_BY_CODE[code];
  if (byCode) return byCode;
  for (const rule of ZONE_KIND_BY_NAME) if (rule.re.test(name)) return rule.kind;
  return null;
}

/** 필지와 구역의 관계. 접함 = 구역 경계에 닿아 있을 뿐 안은 아니다. */
export type ZoneRelation = 'inside' | 'partial' | 'adjacent';

export const ZONE_RELATION_LABEL: Record<ZoneRelation, string> = { inside: '포함', partial: '일부 저촉', adjacent: '접함' };

/** VWorld cnflcAt: 1 포함 · 2 저촉 · 3 접함. 모르는 값은 null. */
const RELATION_BY_CODE: Record<string, ZoneRelation> = { '1': 'inside', '2': 'partial', '3': 'adjacent' };

export function zoneRelation(conflictCode: string): ZoneRelation | null {
  return RELATION_BY_CODE[conflictCode] ?? null;
}

export interface ParcelZone {
  code: string;
  name: string;
  kind: ZoneKind;
  relation: ZoneRelation;
}

/** 표시 순서: 안(포함·저촉)이 먼저, 그다음 갈래. */
const RELATION_ORDER: Record<ZoneRelation, number> = { inside: 0, partial: 1, adjacent: 2 };
const KIND_ORDER: Record<ZoneKind, number> = { redevelopment: 0, promotion: 1, planned: 2, small: 3, improvement: 4, regeneration: 5 };

/**
 * 토지이용계획 줄들에서 정비사업 관련 지정만 고르고, 같은 지정이 여러 번 나오면 필지에 더 깊이 걸친 관계 하나만 남긴다.
 * 관계 코드를 모르는 줄은 버리지 않고 '접함'보다 조심스럽게 볼 수 없으므로 건너뛴다(안이라고 말할 근거가 없다).
 */
export function pickZones(rows: { code: string; name: string; conflictCode: string }[]): ParcelZone[] {
  const byKey: Record<string, ParcelZone> = {};
  for (const r of rows) {
    const kind = classifyZone(r.code, r.name);
    const relation = zoneRelation(r.conflictCode);
    if (!kind || !relation) continue;
    const key = `${r.code}|${r.name}`;
    const prev = byKey[key];
    if (!prev || RELATION_ORDER[relation] < RELATION_ORDER[prev.relation]) byKey[key] = { code: r.code, name: r.name, kind, relation };
  }
  return Object.values(byKey).sort((a, b) =>
    RELATION_ORDER[a.relation] - RELATION_ORDER[b.relation] || KIND_ORDER[a.kind] - KIND_ORDER[b.kind] || a.name.localeCompare(b.name, 'ko'));
}

export interface JibunQuery {
  /** 주소 검색에 넣을 지번 주소("서울특별시 은평구 갈현동 300-1"). */
  query: string;
  /** PNU 뒤 9자리(대지 1·산 2 + 본번 4 + 부번 4). 검색 결과가 다른 필지로 보정됐는지 가려낸다. */
  lotCode: string;
}

/**
 * 매물 주소에서 지번까지만 잘라 낸다. 도로명 주소나 지번이 없는 주소는 null.
 * "… 야당동 198-2 가림빌라 212동 2층202호" → "… 야당동 198-2".
 */
export function jibunQuery(address: string): JibunQuery | null {
  const m = address.replace(/\s+/g, ' ').trim().match(/^(.*?[가-힣0-9](?:동|리|가|읍|면))\s(산\s?)?(\d{1,4})(?:-(\d{1,4}))?(?=\s|$)/);
  if (!m) return null;
  const [, area, mountain, bun, ji] = m;
  if (!area || !bun || !/^(서울|부산|대구|인천|광주|대전|울산|세종|경기|강원|충청?[남북]|전라?[남북]|전북|경상?[남북]|제주)/.test(area)) return null;
  return {
    query: `${area} ${mountain ? '산 ' : ''}${bun}${ji ? `-${ji}` : ''}`,
    lotCode: `${mountain ? '2' : '1'}${bun.padStart(4, '0')}${(ji ?? '0').padStart(4, '0')}`,
  };
}

/**
 * 이름이 바뀌거나 나뉜 자치구 → 지금 이름. 법원 주소는 옛 이름으로 남아 주소 검색이 찾지 못한다
 * (인천 2026-07 개편: 중구·동구 → 제물포구·영종구, 서구 → 서해구·검단구. 2018: 남구 → 미추홀구).
 */
const RENAMED_DISTRICTS: Record<string, readonly string[]> = {
  '인천광역시 서구': ['서해구', '검단구'],
  '인천광역시 중구': ['제물포구', '영종구'],
  '인천광역시 동구': ['제물포구'],
  '인천광역시 남구': ['미추홀구'],
};

export interface RenamedQuery {
  /** 자치구를 뺀 검색어("인천광역시 가좌동 144-28"). */
  query: string;
  /** 검색 결과의 자치구가 이 중 하나여야 받는다(다른 구의 같은 이름 동을 막는다). */
  districts: readonly string[];
}

/** 옛 자치구 이름으로 찾지 못한 지번을 다시 찾을 검색어. 이름이 바뀐 자치구가 아니면 null. */
export function renamedQuery(query: string): RenamedQuery | null {
  const m = query.match(/^(\S+) (\S+) (.+)$/);
  if (!m) return null;
  const [, sido, district, rest] = m;
  const districts = RENAMED_DISTRICTS[`${sido} ${district}`];
  return districts && sido && rest ? { query: `${sido} ${rest}`, districts } : null;
}

/** 검색 결과 PNU 가 물어본 지번의 필지인지. VWorld 는 없는 지번을 가까운 필지로 보정해 주기도 한다(686 → 686-1). */
export function pnuMatchesLot(pnu: string, lotCode: string): boolean {
  return /^\d{19}$/.test(pnu) && pnu.slice(10) === lotCode;
}

/** 정비사업 진행단계의 큰 묶음. 서울시 정비사업 정보몽땅의 진행단계 문구를 묶는다. */
export type StagePhase = 'planning' | 'association' | 'approval' | 'disposal' | 'construction' | 'finished';

export const STAGE_PHASE_LABEL: Record<StagePhase, string> = {
  planning: '계획·구역지정',
  association: '추진위·조합',
  approval: '사업시행인가',
  disposal: '관리처분인가',
  construction: '철거·착공·분양',
  finished: '준공·종료',
};

/** 위에서부터 먼저 맞는 것. 뒤 단계 낱말이 앞 단계 낱말과 함께 있으면 뒤 단계로 본다("철거 및 착공"). */
const STAGE_RULES: { re: RegExp; phase: StagePhase }[] = [
  { re: /준공|이전고시|해산|청산|사용검사|입주/, phase: 'finished' },
  { re: /철거|착공|분양|추첨/, phase: 'construction' },
  { re: /관리처분/, phase: 'disposal' },
  { re: /사업시행|사업계획승인|건축심의|교통심의|시공사/, phase: 'approval' },
  { re: /조합|추진위|모집신고/, phase: 'association' },
  { re: /정비계획|구역지정|안전진단|도시계획|지구단위/, phase: 'planning' },
];

export function stagePhase(stage: string): StagePhase | null {
  for (const rule of STAGE_RULES) if (rule.re.test(stage)) return rule.phase;
  return null;
}

/** 사업장 대표지번("갈현동 300", "신림동 산 1-2")이 매물 주소의 지번과 같은지. "개포동 138" 은 "개포동 1380" 과 다르다. */
export function sameLot(listingAddress: string, projectLot: string): boolean {
  const lot = projectLot.replace(/\s+/g, ' ').trim();
  if (!/\d/.test(lot)) return false;
  const at = ` ${listingAddress.replace(/\s+/g, ' ').trim()} `.indexOf(` ${lot}`);
  if (at < 0) return false;
  const next = ` ${listingAddress.replace(/\s+/g, ' ').trim()} `[at + lot.length + 1] ?? ' ';
  return !/[\d-]/.test(next);
}
