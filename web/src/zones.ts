import type { ListingZones, ZoneProject } from './api.ts';
import {
  STAGE_PHASE_LABEL, ZONE_KIND_META, ZONE_RELATION_LABEL, sameLot, stagePhase, type StagePhase, type ZoneKind, type ZoneRelation,
} from '../../shared/zones.ts';

export interface ZoneLine { key: string; label: string; relation: string; note: string; inside: boolean }
export interface ProjectLine {
  name: string; kind: string; stage: string; phase: StagePhase | null; phaseLabel: string; lot: string; distanceM: number;
  sameLot: boolean; mapUrl: string | null;
}
export interface ZoneLink { label: string; url: string; /** 추진 단계를 볼 수 있는 곳인지(토지이음은 지정 여부만 보인다). */ stage: boolean }

export interface ZoneView {
  /** pending = 아직 조회 안 함, unknown = 조회했지만 필지를 특정하지 못함, none = 지정 없음, found = 지정 있음. */
  state: 'pending' | 'unknown' | 'none' | 'found';
  /** 필지를 특정하지 못한 까닭(state 가 unknown 일 때). */
  reason: string;
  zones: ZoneLine[];
  /** 구역 안(포함·일부 저촉)인 지정이 하나라도 있는지. 접함뿐이면 false. */
  insideAny: boolean;
  projects: ProjectLine[];
  links: ZoneLink[];
  checkedOn: string | null;
}

const UNKNOWN_REASON: Record<string, string> = {
  no_jibun: '주소에 지번이 없어 필지를 찾지 못했습니다(도로명 주소이거나 부동산이 아닌 물건).',
  not_found: '주소 검색에서 이 지번을 찾지 못했습니다.',
  mismatch: '주소 검색이 이 지번이 아닌 다른 필지를 돌려줘 받지 않았습니다(분할·합병된 지번일 수 있습니다).',
  no_data: '이 필지의 토지이용계획 자료가 없습니다.',
};

/** 접함은 구역 안이 아니다 — 구역 유형 설명만 보고 구역 안으로 읽지 않게 덧붙인다. */
export const ADJACENT_NOTE = '이 필지는 구역 경계에 맞닿아 있을 뿐 구역 안은 아닙니다.';

const isZoneKind = (v: string): v is ZoneKind => v in ZONE_KIND_META;
const isZoneRelation = (v: string): v is ZoneRelation => v in ZONE_RELATION_LABEL;

/** 2026-12-04 에 열어 확인한 주소 형식. */
export const EUM_URL = 'https://www.eum.go.kr/web/ar/lu/luLandDet.jsp';
export const SEOUL_CLEANUP_URL = 'https://cleanup.seoul.go.kr/cleanup/bsnssttus/lscrMainIndx.do';
export const SEOUL_MAP_URL = 'https://urban.seoul.go.kr/view/map/mapPopup.html';
export const GYEONGGI_ONNURI_URL = 'https://www.gg.go.kr/onnuri/view.do?no=109';

function projectLine(p: ZoneProject, address: string): ProjectLine {
  const phase = stagePhase(p.stage);
  return {
    name: p.name, kind: p.kind, stage: p.stage || '단계 미기재', phase, phaseLabel: phase ? STAGE_PHASE_LABEL[phase] : '',
    lot: p.lot, distanceM: p.distance_m, sameLot: sameLot(address, p.lot),
    mapUrl: p.map_id ? `${SEOUL_MAP_URL}?recordCode=${encodeURIComponent(p.map_id)}` : null,
  };
}

/** 정비구역 응답을 화면에 그릴 모양으로 바꾼다. 모르는 kind·relation 은 버린다(새 분류가 생겨도 화면이 깨지지 않게). */
export function zoneView(data: ListingZones, address: string): ZoneView {
  const zones: ZoneLine[] = [];
  for (const z of data.zones) {
    if (!isZoneKind(z.kind) || !isZoneRelation(z.relation)) continue;
    const meta = ZONE_KIND_META[z.kind];
    zones.push({
      key: `${z.code}|${z.name}`, label: z.name === meta.label ? meta.label : `${meta.label} — ${z.name}`,
      relation: ZONE_RELATION_LABEL[z.relation], inside: z.relation !== 'adjacent',
      note: z.relation === 'adjacent' ? `${meta.note} ${ADJACENT_NOTE}` : meta.note,
    });
  }
  const state: ZoneView['state'] = data.status == null ? 'pending' : data.status !== 'ok' ? 'unknown' : zones.length ? 'found' : 'none';
  const links: ZoneLink[] = [];
  if (data.pnu && /^\d{19}$/.test(data.pnu)) {
    links.push({ label: '토지이음 토지이용계획', url: `${EUM_URL}?isNoScr=script&mode=search&pnu=${data.pnu}`, stage: false });
  }
  if (data.projectsCovered) links.push({ label: '서울 정비사업 정보몽땅', url: SEOUL_CLEANUP_URL, stage: true });
  else if (address.startsWith('경기')) links.push({ label: '경기도 정비사업 온누리', url: GYEONGGI_ONNURI_URL, stage: true });
  return {
    state,
    reason: state === 'unknown' ? (UNKNOWN_REASON[data.status ?? ''] ?? '필지를 특정하지 못했습니다.') : '',
    zones,
    insideAny: zones.some((z) => z.inside),
    // 대표지번이 같은 사업장을 맨 앞에 둔다. 나머지는 서버가 준 가까운 순서 그대로.
    projects: data.projects.map((p) => projectLine(p, address)).sort((a, b) => Number(b.sameLot) - Number(a.sameLot)),
    links,
    checkedOn: data.checkedAt ? data.checkedAt.slice(0, 10) : null,
  };
}
