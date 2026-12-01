import { DEFAULT_CONFIG, type ScoreConfig } from './scoring.ts';
import type { SortKey } from './filters.ts';

const CFG_KEY = 'gm_score_config';
/** 2: 실익 낙찰 점수. 이전 저장값의 가중치(경쟁도 기본 20% 등)는 산식이 바뀌어 버리고 필터만 살린다. */
const CFG_VERSION = 2;
const UI_KEY = 'gm_ui_state';
const UI_STATE_VERSION = 2;

export type UIState = {
  version?: number;
  sort?: SortKey; sortDir?: 'asc' | 'desc'; type?: string;
  hideExpired?: boolean; onlyPassed?: boolean; onlyMultiRound?: boolean; hideIncomplete?: boolean;
  groupByCase?: boolean;
};

/** localStorage에서 점수 설정 로드 — 없거나 손상 시 기본값과 병합(부분 저장 호환). 모르는 키는 버린다. */
export function loadConfig(): ScoreConfig {
  try {
    const raw = localStorage.getItem(CFG_KEY);
    if (raw) {
      const stored = JSON.parse(raw) as Record<string, unknown>;
      const current = stored.version === CFG_VERSION;
      const kept = Object.entries(stored).filter(([k]) => k in DEFAULT_CONFIG && (current || k !== 'wCompetition'));
      return { ...DEFAULT_CONFIG, ...Object.fromEntries(kept) };
    }
  } catch { /* ignore */ }
  return DEFAULT_CONFIG;
}
export function saveConfig(cfg: ScoreConfig): void {
  localStorage.setItem(CFG_KEY, JSON.stringify({ ...cfg, version: CFG_VERSION }));
}

/** localStorage에서 UI 상태(정렬·필터) 로드 — 손상 시 빈 객체. */
export function loadUIState(): UIState {
  try {
    const raw = localStorage.getItem(UI_KEY);
    if (raw) {
      const state = JSON.parse(raw) as UIState;
      return state.version === UI_STATE_VERSION ? state : {};
    }
  } catch { /* ignore */ }
  return {};
}
export function saveUIState(state: UIState): void {
  localStorage.setItem(UI_KEY, JSON.stringify({ ...state, version: UI_STATE_VERSION }));
}
