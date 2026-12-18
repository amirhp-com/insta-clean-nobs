// Pure view logic: tabs, filters, sorting, pacing math, run state text. No DOM, easy to test.
import type { Account, ActionType, PacingSettings, Run, ScoreResult } from '../types';

export type TabId = 'ghosts' | 'notBack' | 'iDont' | 'followers' | 'following' | 'kept';
export type SortId = 'score' | 'newest' | 'oldest' | 'posts' | 'lastPost' | 'followers';
export type MainAction = 'remove_follower' | 'unfollow' | 'block';

export const TABS: { id: TabId; label: string; hint: string }[] = [
  { id: 'ghosts', label: 'Ghost suggestions', hint: 'Followers that score above your threshold and have no protection.' },
  { id: 'notBack', label: 'Not following back', hint: 'You follow them, they don’t follow you.' },
  { id: 'iDont', label: 'I don’t follow back', hint: 'They follow you, you don’t follow them.' },
  { id: 'followers', label: 'All followers', hint: 'Everyone who follows you.' },
  { id: 'following', label: 'All following', hint: 'Everyone you follow.' },
  { id: 'kept', label: 'Kept', hint: 'Accounts on your keep list. They are never suggested.' },
];

export const SORTS: { id: SortId; label: string }[] = [
  { id: 'score', label: 'Score' },
  { id: 'newest', label: 'Newest' },
  { id: 'oldest', label: 'Oldest' },
  { id: 'posts', label: 'Fewest posts' },
  { id: 'lastPost', label: 'Oldest post' },
  { id: 'followers', label: 'Most followers' },
];

export interface Filters {
  noPosts: boolean;
  noPhoto: boolean;
  private: boolean;
  neverEngaged: boolean;
  gone: boolean;
  scoreMin: number;
  scoreMax: number;
  checked: 'any' | 'checked' | 'unchecked';
}

export const EMPTY_FILTERS: Filters = {
  noPosts: false,
  noPhoto: false,
  private: false,
  neverEngaged: false,
  gone: false,
  scoreMin: 0,
  scoreMax: 100,
  checked: 'any',
};

export const activeFilterCount = (f: Filters): number =>
  [f.noPosts, f.noPhoto, f.private, f.neverEngaged, f.gone].filter(Boolean).length +
  (f.scoreMin > 0 || f.scoreMax < 100 ? 1 : 0) +
  (f.checked !== 'any' ? 1 : 0);

const NO_SCORE: ScoreResult = { score: 0, reasons: [], protections: [], suggested: false };
export const scoreOf = (scores: Map<string, ScoreResult>, id: string): ScoreResult => scores.get(id) ?? NO_SCORE;

export const isGone = (a: Account): boolean => a.profileError === 'not_found' || !!a.goneAt;
export const interacted = (a: Account): boolean => {
  const e = a.engagement;
  return e.likes > 0 || e.comments > 0 || e.storyViews > 0 || e.dmThread;
};
export const isProtected = (a: Account, r: ScoreResult): boolean => r.protections.length > 0 && !a.overrideProtection;

export function inTab(a: Account, r: ScoreResult, tab: TabId): boolean {
  switch (tab) {
    case 'ghosts': return a.followsMe && r.suggested && !a.kept;
    case 'notBack': return a.iFollow && !a.followsMe;
    case 'iDont': return a.followsMe && !a.iFollow;
    case 'followers': return a.followsMe;
    case 'following': return a.iFollow;
    case 'kept': return a.kept;
  }
}

export function tabCounts(accounts: Account[], scores: Map<string, ScoreResult>): Record<TabId, number> {
  const c: Record<TabId, number> = { ghosts: 0, notBack: 0, iDont: 0, followers: 0, following: 0, kept: 0 };
  for (const a of accounts) {
    const r = scoreOf(scores, a.id);
    for (const t of TABS) if (inTab(a, r, t.id)) c[t.id]++;
  }
  return c;
}

export interface Query {
  tab: TabId;
  text: string;
  filters: Filters;
  sort: SortId;
  selected: Set<string>;
}

const BIG = Number.MAX_SAFE_INTEGER;
const newestKey = (a: Account): number =>
  a.followedMeAt ? -a.followedMeAt : a.followerIndex ?? (a.iFollowedAt ? -a.iFollowedAt : a.followingIndex ?? BIG);

export function filterAccounts(accounts: Account[], scores: Map<string, ScoreResult>, q: Query): Account[] {
  const text = q.text.trim().toLowerCase().replace(/^@/, '');
  const f = q.filters;
  const out: Account[] = [];
  for (const a of accounts) {
    const r = scoreOf(scores, a.id);
    if (!inTab(a, r, q.tab)) continue;
    if (text && !a.username.toLowerCase().includes(text) && !a.fullName.toLowerCase().includes(text)) continue;
    if (f.noPosts && a.profile?.posts !== 0) continue;
    if (f.noPhoto && !a.defaultPic) continue;
    if (f.private && !a.isPrivate) continue;
    if (f.neverEngaged && interacted(a)) continue;
    if (f.gone && !isGone(a)) continue;
    if (r.score < f.scoreMin || r.score > f.scoreMax) continue;
    if (f.checked === 'checked' && !q.selected.has(a.id)) continue;
    if (f.checked === 'unchecked' && q.selected.has(a.id)) continue;
    out.push(a);
  }
  const s = (a: Account) => scoreOf(scores, a.id).score;
  const cmp: Record<SortId, (a: Account, b: Account) => number> = {
    score: (a, b) => s(b) - s(a),
    newest: (a, b) => newestKey(a) - newestKey(b),
    oldest: (a, b) => newestKey(b) - newestKey(a),
    posts: (a, b) => (a.profile?.posts ?? BIG) - (b.profile?.posts ?? BIG),
    lastPost: (a, b) => (a.profile?.lastPostAt ?? 0) - (b.profile?.lastPostAt ?? 0),
    followers: (a, b) => (b.profile?.followers ?? -1) - (a.profile?.followers ?? -1),
  };
  const c = cmp[q.sort];
  return out.sort((a, b) => c(a, b) || a.username.localeCompare(b.username));
}

/** Who an action can apply to: you can only remove a follower, only unfollow someone you follow. */
export const appliesTo = (type: MainAction, a: Account): boolean =>
  type === 'remove_follower' ? a.followsMe : type === 'unfollow' ? a.iFollow : true;

export const ACTIONS: Record<MainAction, { verb: string; noun: string; button: string; undoNote: string }> = {
  remove_follower: {
    verb: 'Remove',
    noun: 'removals',
    button: 'Remove follower',
    undoNote: 'Undo can only follow them from your side. You can’t make them follow you back; they would have to do it themselves.',
  },
  unfollow: {
    verb: 'Unfollow',
    noun: 'unfollows',
    button: 'Unfollow',
    undoNote: 'Undo follows them again. Private accounts get a follow request they have to approve.',
  },
  block: {
    verb: 'Block',
    noun: 'blocks',
    button: 'Block',
    undoNote: 'Blocking also ends any follow in both directions. Undo unblocks them, but neither follow comes back.',
  },
};

export const ACTION_PAST: Record<ActionType, string> = {
  remove_follower: 'Removed follower',
  unfollow: 'Unfollowed',
  block: 'Blocked',
  follow: 'Followed',
  unblock: 'Unblocked',
};

export const RUN_TITLE: Record<ActionType, string> = {
  remove_follower: 'Removing followers',
  unfollow: 'Unfollowing',
  block: 'Blocking',
  follow: 'Following again',
  unblock: 'Unblocking',
};

/** Honest labels for the undo of each action type. */
export const UNDO: Record<ActionType, { label: string; note: string }> = {
  unfollow: { label: 'Follow again', note: 'Follows them again. Private accounts get a follow request instead.' },
  block: { label: 'Unblock', note: 'Unblocks them. They won’t re-follow you automatically.' },
  remove_follower: { label: 'Follow them', note: 'Follows them from your side. It can’t make them follow you back.' },
  follow: { label: 'Unfollow', note: 'Unfollows them again.' },
  unblock: { label: 'Block again', note: 'Blocks them again.' },
};

// Pacing

const avgDelay = (p: PacingSettings): number => (p.minDelaySec + p.maxDelaySec) / 2;
const windowHours = (p: PacingSettings): number => {
  if (!p.activeHours) return 24;
  const h = p.activeHours.end - p.activeHours.start;
  return h > 0 ? h : h + 24;
};

/** actions per day the pacing allows for `type`, after the daily cap */
export function perDay(p: PacingSettings, type: ActionType = 'remove_follower'): number {
  const batch = Math.max(1, p.batchSize);
  const batchSec = batch * avgDelay(p) + p.batchPauseMin * 60;
  const pace = Math.floor(((windowHours(p) * 3600) / Math.max(1, batchSec)) * batch);
  return Math.max(0, Math.min(pace, p.dailyCaps[type] ?? pace));
}

/** rough wall-clock time for `count` actions, used when the scheduler can't tell us */
export function roughDuration(count: number, p: PacingSettings, type: ActionType): number {
  const day = perDay(p, type);
  if (count <= 0) return 0;
  if (day > 0 && count > day) return (count / day) * 86400000;
  const batches = Math.floor(count / Math.max(1, p.batchSize));
  return (count * avgDelay(p) + batches * p.batchPauseMin * 60) * 1000;
}

const minutes = (sec: number): string => (sec < 90 ? `${Math.round(sec)} s` : `${Math.round((sec / 60) * 10) / 10} min`);

export function pacingSummary(p: PacingSettings): string {
  const day = perDay(p);
  const end = p.activeHours && p.activeHours.end % 24 === 0 ? 'midnight' : `${pad(p.activeHours?.end ?? 0)}:00`;
  const hours = p.activeHours ? `between ${pad(p.activeHours.start)}:00 and ${end}` : 'around the clock';
  return `About ${day} removals a day: one every ${minutes(p.minDelaySec)}–${minutes(p.maxDelaySec)}, a ${p.batchPauseMin} min break after every ${p.batchSize}, ${hours}.`;
}

// Time

export const pad = (n: number): string => String(n).padStart(2, '0');

export function fmtCountdown(ms: number): string {
  const s = Math.max(0, Math.ceil(ms / 1000));
  const h = Math.floor(s / 3600);
  const m = Math.floor((s % 3600) / 60);
  return h ? `${h}:${pad(m)}:${pad(s % 60)}` : `${m}:${pad(s % 60)}`;
}

export const fmtClock = (ms: number): string => {
  const d = new Date(ms);
  return `${pad(d.getHours())}:${pad(d.getMinutes())}`;
};

export const fmtTime = (ms?: number): string =>
  ms ? new Date(ms).toLocaleString(undefined, { month: 'short', day: 'numeric', hour: '2-digit', minute: '2-digit' }) : '—';

export const fmtMonth = (ms?: number): string =>
  ms ? new Date(ms).toLocaleDateString(undefined, { year: 'numeric', month: 'short' }) : '—';

export type Tone = 'neutral' | 'accent' | 'success' | 'warn' | 'danger';

/** A wait longer than this is shown as "until HH:MM" instead of a countdown. */
const LONG_WAIT = 2 * 3600 * 1000;

export function waitText(resumeAt: number, now: number): string {
  const left = resumeAt - now;
  if (left > LONG_WAIT) return `Waiting until ${fmtClock(resumeAt)}`;
  return `Cooling down, ${fmtCountdown(left)} left`;
}

export function runState(run: Run, now: number): { text: string; detail?: string; tone: Tone } {
  const waiting = run.resumeAt && run.resumeAt > now;
  switch (run.status) {
    case 'done': return { text: 'Finished', tone: 'success' };
    case 'stopped': return { text: 'Stopped', tone: 'neutral' };
    case 'queued': return { text: 'Queued', detail: 'Starts when the current run ends', tone: 'neutral' };
    case 'paused':
      if (waiting) return { text: waitText(run.resumeAt!, now), detail: run.pauseReason, tone: 'warn' };
      return { text: 'Paused', detail: run.pauseReason || 'By you', tone: 'warn' };
    case 'running':
      if (waiting) return { text: waitText(run.resumeAt!, now), detail: run.pauseReason, tone: 'warn' };
      return { text: 'Running', tone: 'accent' };
  }
}

export const scoreLevel = (score: number, threshold: number): 'low' | 'mid' | 'high' =>
  score >= threshold ? 'high' : score >= threshold - 20 ? 'mid' : 'low';

export const initials = (a: { username: string; fullName?: string }): string => {
  const words = (a.fullName ?? '').split(/[^\p{L}]+/u).filter(Boolean);
  if (words.length > 1) return (words[0][0] + words[1][0]).toUpperCase();
  const letters = (words[0] ?? a.username).replace(/[^\p{L}]/gu, '');
  return (letters.slice(0, 2) || a.username.slice(0, 2) || '?').toUpperCase();
};

/** "done" -> "Done" */
export const cap = (s: string): string => s.charAt(0).toUpperCase() + s.slice(1);

export const hueOf = (s: string): number => {
  let h = 0;
  for (let i = 0; i < s.length; i++) h = (h * 31 + s.charCodeAt(i)) >>> 0;
  return h % 360;
};

export const friendlyError = (e: unknown): string => {
  const msg = e instanceof Error ? e.message : String(e ?? 'Unknown error');
  if (/not implemented/i.test(msg)) return 'This part isn’t available in this build yet.';
  return msg;
};

export const isNotReady = (e: unknown): boolean => e instanceof Error && /not implemented/i.test(e.message);
