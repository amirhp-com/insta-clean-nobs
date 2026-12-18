import type { Account, ScoreConfig, ScoreResult } from '../types';

export interface ScoreContext {
  now: number;
  /** did the engagement scan run? if not, "never engaged" is not counted */
  engagementScanned: boolean;
  /** number of my posts that were checked for likes/comments */
  postsChecked: number;
}

/** Pure, explainable ghost score. Same input, same output. */
export function scoreAccount(_a: Account, _cfg: ScoreConfig, _ctx: ScoreContext): ScoreResult {
  throw new Error('not implemented');
}

/** Cheap pre-score from list data + engagement only, used to choose who gets the deep profile check. */
export function needsDeepCheck(_a: Account, _cfg: ScoreConfig, _ctx: ScoreContext): boolean {
  throw new Error('not implemented');
}

/** threshold for each preset */
export const PRESET_THRESHOLDS: Record<ScoreConfig['preset'], number> = { strict: 45, normal: 60, gentle: 75 };
