import type { Account, ProtectReason, Reason, ScoreConfig, ScoreResult } from '../types';
import { compact, looksGenerated, protectionsFor } from './rules';

export interface ScoreContext {
  now: number;
  /** did the engagement scan run? if not, "never engaged" is not counted */
  engagementScanned: boolean;
  /** number of my posts that were checked for likes/comments */
  postsChecked: number;
}

/** threshold for each preset */
export const PRESET_THRESHOLDS: Record<ScoreConfig['preset'], number> = { strict: 45, normal: 60, gentle: 75 };

/** Weight of every signal. Positive = looks like a ghost, negative = looks alive. */
export const WEIGHTS = {
  noPosts: 28,
  fewPosts: 10,
  defaultPic: 18,
  noName: 8,
  botName: 14,
  lopsided: 14,
  stale1y: 12,
  stale2y: 18,
  neverEngaged: 14,
  longTimeNever: 6,
  gone: 70,
  privateEmpty: 6,
  engaged: -30,
  hasBio: -8,
  business: -10,
  recentPost: -15,
} as const;

const DAY = 86400000;
const YEAR = 365 * DAY;

function reasonsFor(a: Account, ctx: ScoreContext, withProfile: boolean): Reason[] {
  const out: Reason[] = [];
  const add = (code: string, label: string, weight: number): void => {
    out.push({ code, label, weight });
  };
  const e = a.engagement;
  const interacted = e.likes > 0 || e.comments > 0 || e.storyViews > 0 || e.dmThread;

  if (a.defaultPic) add('default_pic', 'No profile photo', WEIGHTS.defaultPic);
  if (!a.fullName.trim()) add('no_name', 'No name', WEIGHTS.noName);
  if (looksGenerated(a.username)) add('bot_name', 'Bot-like username', WEIGHTS.botName);

  if (e.likes > 0 || e.comments > 0) {
    add('engaged', e.likes > 0 ? `Liked ${e.likes} of your posts` : `Commented on ${e.comments} of your posts`, WEIGHTS.engaged);
  }
  if (ctx.engagementScanned && !interacted) {
    add('never_engaged', `Never engaged (last ${ctx.postsChecked} posts)`, WEIGHTS.neverEngaged);
    if (a.followedMeAt && ctx.now - a.followedMeAt > YEAR) {
      const year = new Date(a.followedMeAt).getUTCFullYear();
      add('long_never', `Follower since ${year}, never engaged`, WEIGHTS.longTimeNever);
    }
  }

  if (a.profileError === 'not_found') add('gone', 'Account gone', WEIGHTS.gone);

  const p = withProfile ? a.profile : undefined;
  if (p) {
    if (p.posts === 0) {
      add('no_posts', '0 posts', WEIGHTS.noPosts);
      if (a.isPrivate) add('private_empty', 'Private, empty', WEIGHTS.privateEmpty);
    } else if (p.posts <= 3) {
      add('few_posts', `Only ${p.posts} ${p.posts === 1 ? 'post' : 'posts'}`, WEIGHTS.fewPosts);
    }
    if (p.following >= 1000 && p.followers < p.following / 10) {
      add('lopsided', `Follows ${compact(p.following)}, ${compact(p.followers)} followers`, WEIGHTS.lopsided);
    }
    if (p.postsVisible && p.posts > 0 && p.lastPostAt) {
      const age = ctx.now - p.lastPostAt;
      if (age >= 2 * YEAR) add('stale', 'No post in 2y+', WEIGHTS.stale2y);
      else if (age >= YEAR) add('stale', 'No post in 1y', WEIGHTS.stale1y);
      else if (age <= 90 * DAY) add('recent_post', 'Posted recently', WEIGHTS.recentPost);
    }
    if (p.bio.trim() || p.externalUrl.trim()) add('has_bio', 'Has bio or link', WEIGHTS.hasBio);
    if (p.isBusiness) add('business', 'Business account', WEIGHTS.business);
  }
  return out;
}

const clamp = (n: number): number => Math.max(0, Math.min(100, n));

/** Pure, explainable ghost score. Same input, same output. */
export function scoreAccount(a: Account, cfg: ScoreConfig, ctx: ScoreContext): ScoreResult {
  const reasons = reasonsFor(a, ctx, true);
  let sum = 0;
  for (const r of reasons) sum += r.weight;
  const score = clamp(Math.round(sum));
  const protections = protectionsFor(a);
  return {
    score,
    reasons,
    protections,
    suggested: score >= cfg.threshold && (protections.length === 0 || !!a.overrideProtection),
  };
}

/** Score a whole list in one pass. */
export function scoreAll(accounts: Account[], cfg: ScoreConfig, ctx: ScoreContext): Map<string, ScoreResult> {
  const out = new Map<string, ScoreResult>();
  for (const a of accounts) out.set(a.id, scoreAccount(a, cfg, ctx));
  return out;
}

/** One line for logs and tooltips. */
export function describeScore(r: ScoreResult): string {
  const why = r.reasons.map((x) => x.label).join(', ') || 'no signals';
  const prot = r.protections.length ? ` [protected: ${r.protections.join(', ')}]` : '';
  return `${r.score}: ${why}${prot}`;
}

/** Cheap pre-score from list data + engagement only, used to choose who gets the deep profile check. */
export function needsDeepCheck(a: Account, _cfg: ScoreConfig, ctx: ScoreContext): boolean {
  if (!a.followsMe) return false;
  if (a.profile || a.profileError) return false;
  if (protectionsFor(a).length) return false;
  let cheap = 0;
  for (const r of reasonsFor(a, ctx, false)) cheap += r.weight;
  return cheap >= (ctx.engagementScanned ? 22 : 14);
}

export type { ProtectReason };
