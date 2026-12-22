// Pure view logic: tabs, filters, sorting, pacing math, run state text. No DOM, easy to test.
import type { Account, ActionType, PacingPreset, PacingSettings, Run, ScoreResult } from '../types';
import { PACING_PRESETS } from '../defaults';
import { fmtCount } from '../util';

export type TabId = 'ghosts' | 'notBack' | 'iDont' | 'followers' | 'following' | 'all' | 'kept';
export type SortId = 'score' | 'newest' | 'oldest' | 'posts' | 'lastPost' | 'followers';
export type MainAction = 'remove_follower' | 'unfollow' | 'block';

export const TABS: { id: TabId; label: string; hint: string }[] = [
  { id: 'ghosts', label: 'Ghost suggestions', hint: 'Followers that score above your threshold and have no protection.' },
  { id: 'notBack', label: 'Not following back', hint: 'You follow them, they don’t follow you.' },
  { id: 'iDont', label: 'I don’t follow back', hint: 'They follow you, you don’t follow them.' },
  { id: 'followers', label: 'All followers', hint: 'Everyone who follows you.' },
  { id: 'following', label: 'All following', hint: 'Everyone you follow.' },
  { id: 'all', label: 'Everyone', hint: 'Followers and the accounts you follow, together.' },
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
  botName: boolean;
  noName: boolean;
  noBio: boolean;
  /** follows at least five times as many accounts as follow them */
  lopsided: boolean;
  noPhoto: boolean;
  noPosts: boolean;
  private: boolean;
  neverEngaged: boolean;
  /** what they did with you: liked, commented, watched a story, DM thread */
  liked: boolean;
  commented: boolean;
  viewedStory: boolean;
  dmThread: boolean;
  gone: boolean;
  /** number limits, null = no limit; they only match accounts whose profile was read */
  followersMin: number | null;
  followersMax: number | null;
  followingMin: number | null;
  followingMax: number | null;
  postsMax: number | null;
  /** no post for at least this many years (never posted counts) */
  quietYears: number | null;
  /** following divided by followers, at least */
  ratioMin: number | null;
  /** only accounts the deep check read in this time span (one scan) */
  checkedFrom: number | null;
  checkedTo: number | null;
  scoreMin: number;
  scoreMax: number;
  checked: 'any' | 'checked' | 'unchecked';
}

export const EMPTY_FILTERS: Filters = {
  botName: false,
  noName: false,
  noBio: false,
  lopsided: false,
  noPhoto: false,
  noPosts: false,
  private: false,
  neverEngaged: false,
  liked: false,
  commented: false,
  viewedStory: false,
  dmThread: false,
  gone: false,
  followersMin: null,
  ratioMin: null,
  followersMax: null,
  followingMin: null,
  followingMax: null,
  postsMax: null,
  quietYears: null,
  checkedFrom: null,
  checkedTo: null,
  scoreMin: 0,
  scoreMax: 100,
  checked: 'any',
};

export type FlagKey = 'botName' | 'noName' | 'noBio' | 'lopsided' | 'noPhoto' | 'noPosts' | 'private' | 'neverEngaged' | 'gone' | 'liked' | 'commented' | 'viewedStory' | 'dmThread';
export const FLAG_FILTERS: { key: FlagKey; label: string }[] = [
  { key: 'botName', label: 'Bot-like username' },
  { key: 'noName', label: 'No name' },
  { key: 'noBio', label: 'No bio' },
  { key: 'lopsided', label: 'Following 5× followers' },
  { key: 'noPhoto', label: 'No photo' },
  { key: 'noPosts', label: 'No posts' },
  { key: 'private', label: 'Private' },
  { key: 'neverEngaged', label: 'Never engaged' },
  { key: 'gone', label: 'Gone' },
];

/** the four interaction icons, as filters */
export const ENGAGE_FILTERS: { key: FlagKey; label: string; icon: 'heart' | 'comment' | 'eye' | 'dm' }[] = [
  { key: 'liked', label: 'Liked your posts', icon: 'heart' },
  { key: 'commented', label: 'Commented', icon: 'comment' },
  { key: 'viewedStory', label: 'Viewed your story', icon: 'eye' },
  { key: 'dmThread', label: 'DM thread', icon: 'dm' },
];

export type NumFilterKey = 'followersMin' | 'followersMax' | 'followingMin' | 'followingMax' | 'postsMax' | 'quietYears' | 'ratioMin';
export const NUM_FILTERS: Record<NumFilterKey, (n: number) => string> = {
  followersMin: (n) => `${fmtCount(n)}+ followers`,
  followersMax: (n) => `≤ ${fmtCount(n)} followers`,
  followingMin: (n) => `Following ${fmtCount(n)}+`,
  followingMax: (n) => `Following ≤ ${fmtCount(n)}`,
  postsMax: (n) => `≤ ${fmtCount(n)} posts`,
  quietYears: (n) => `No post in ${n}+ yr`,
  ratioMin: (n) => `Following ${n}× followers or more`,
};

/** one short label per active filter, for the chips above the list */
export function activeFilterLabels(f: Filters): { label: string; clear: Partial<Filters> }[] {
  const out: { label: string; clear: Partial<Filters> }[] = [];
  for (const x of [...FLAG_FILTERS, ...ENGAGE_FILTERS]) if (f[x.key]) out.push({ label: x.label, clear: { [x.key]: false } });
  for (const k of Object.keys(NUM_FILTERS) as NumFilterKey[]) {
    const v = f[k];
    if (v != null) out.push({ label: NUM_FILTERS[k](v), clear: { [k]: null } });
  }
  if (f.checkedFrom != null) out.push({ label: `Checked in the scan of ${fmtTime(f.checkedFrom)}`, clear: { checkedFrom: null, checkedTo: null } });
  if (f.scoreMin > 0 || f.scoreMax < 100) out.push({ label: `Score ${f.scoreMin}–${f.scoreMax}`, clear: { scoreMin: 0, scoreMax: 100 } });
  if (f.checked !== 'any') out.push({ label: f.checked === 'checked' ? 'Ticked only' : 'Not ticked', clear: { checked: 'any' } });
  return out;
}

export const activeFilterCount = (f: Filters): number => activeFilterLabels(f).length;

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
    case 'all': return a.followsMe || a.iFollow;
    case 'kept': return a.kept;
  }
}

export function tabCounts(accounts: Account[], scores: Map<string, ScoreResult>): Record<TabId, number> {
  const c: Record<TabId, number> = { ghosts: 0, notBack: 0, iDont: 0, followers: 0, following: 0, all: 0, kept: 0 };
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

const YEAR_MS = 365.25 * 86400000;
export const LOPSIDED_RATIO = 5;
/** below this, following a few hundred more than follow you is normal */
const LOPSIDED_MIN = 300;

function numbersMatch(a: Account, f: Filters, now: number): boolean {
  const { followersMin, followersMax, followingMin, followingMax, postsMax, quietYears, ratioMin } = f;
  if (followersMin == null && followersMax == null && followingMin == null && followingMax == null && postsMax == null && quietYears == null && ratioMin == null && !f.noBio && !f.lopsided) return true;
  const p = a.profile;
  if (!p || isGone(a)) return false;
  if (f.noBio && (p.bio.trim() || p.externalUrl.trim())) return false;
  const ratio = p.following / Math.max(1, p.followers);
  if (f.lopsided && (p.following < LOPSIDED_MIN || ratio < LOPSIDED_RATIO)) return false;
  if (ratioMin != null && ratio < ratioMin) return false;
  if (followersMin != null && p.followers < followersMin) return false;
  if (followersMax != null && p.followers > followersMax) return false;
  if (followingMin != null && p.following < followingMin) return false;
  if (followingMax != null && p.following > followingMax) return false;
  if (postsMax != null && p.posts > postsMax) return false;
  if (quietYears != null && p.posts > 0) {
    // hidden or unread dates can't prove a quiet account
    if (!p.postsVisible || !p.lastPostAt || now - p.lastPostAt < quietYears * YEAR_MS) return false;
  }
  return true;
}

export function filterAccounts(accounts: Account[], scores: Map<string, ScoreResult>, q: Query, now: number = Date.now()): Account[] {
  const text = q.text.trim().toLowerCase().replace(/^@/, '');
  const f = q.filters;
  const out: Account[] = [];
  for (const a of accounts) {
    const r = scoreOf(scores, a.id);
    if (!inTab(a, r, q.tab)) continue;
    if (text && !a.username.toLowerCase().includes(text) && !a.fullName.toLowerCase().includes(text)) continue;
    if (f.botName && !r.reasons.some((x) => x.code === 'bot_name')) continue;
    if (f.noName && a.fullName.trim()) continue;
    if (f.noPosts && a.profile?.posts !== 0) continue;
    if (!numbersMatch(a, f, now)) continue;
    if (f.checkedFrom != null && (!a.profileCheckedAt || a.profileCheckedAt < f.checkedFrom || a.profileCheckedAt > (f.checkedTo ?? Infinity))) continue;
    if (f.noPhoto && !a.defaultPic) continue;
    if (f.private && !a.isPrivate) continue;
    if (f.neverEngaged && interacted(a)) continue;
    if (f.liked && !(a.engagement.likes > 0)) continue;
    if (f.commented && !(a.engagement.comments > 0)) continue;
    if (f.viewedStory && !(a.engagement.storyViews > 0)) continue;
    if (f.dmThread && !a.engagement.dmThread) continue;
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

// Groups

export type GroupId = 'none' | 'score' | 'followers' | 'following' | 'posts' | 'lastPost';

export const GROUPS: { id: GroupId; label: string }[] = [
  { id: 'none', label: 'No groups' },
  { id: 'score', label: 'Score' },
  { id: 'followers', label: 'Followers' },
  { id: 'following', label: 'Following' },
  { id: 'posts', label: 'Posts' },
  { id: 'lastPost', label: 'Last post' },
];

export interface Group {
  key: string;
  label: string;
  items: Account[];
}

const NOT_CHECKED = 'Not checked yet';

/** [lowest value of the bucket, label], highest bucket last */
const COUNT_BUCKETS: [number, string][] = [
  [0, '0–49'],
  [50, '50–199'],
  [200, '200–999'],
  [1000, '1K–4.9K'],
  [5000, '5K–49K'],
  [50000, '50K+'],
];
const POST_BUCKETS: [number, string][] = [
  [0, 'No posts'],
  [1, '1–3 posts'],
  [4, '4–20 posts'],
  [21, '21–100 posts'],
  [101, '100+ posts'],
];

const bucket = (n: number, list: [number, string][]): [number, string] => {
  let hit = list[0];
  for (const b of list) if (n >= b[0]) hit = b;
  return hit;
};

/** group key and label for one account; keys sort in display order */
function groupOf(a: Account, r: ScoreResult, by: GroupId, now: number): [string, string] {
  if (by === 'score') {
    const lo = Math.min(90, Math.floor(r.score / 10) * 10);
    return [String(100 - lo).padStart(3, '0'), lo === 90 ? 'Score 90–100' : `Score ${lo}–${lo + 9}`];
  }
  const p = isGone(a) ? undefined : a.profile;
  if (!p) return ['z', isGone(a) ? 'Gone or deactivated' : NOT_CHECKED];
  if (by === 'followers' || by === 'following') {
    const [lo, label] = bucket(by === 'followers' ? p.followers : p.following, COUNT_BUCKETS);
    return [String(1e9 - lo).padStart(10, '0'), by === 'followers' ? `${label} followers` : `Following ${label}`];
  }
  if (by === 'posts') {
    const [lo, label] = bucket(p.posts, POST_BUCKETS);
    return [String(lo).padStart(6, '0'), label];
  }
  // lastPost: quietest first
  if (p.posts === 0) return ['0', 'Never posted'];
  if (!p.postsVisible) return ['x', 'Posts hidden (private)'];
  if (!p.lastPostAt) return ['y', 'Last post unknown'];
  const yrs = (now - p.lastPostAt) / YEAR_MS;
  if (yrs >= 5) return ['1', 'No post in 5+ years'];
  if (yrs >= 2) return ['2', 'Last post 2–5 years ago'];
  if (yrs >= 1) return ['3', 'Last post 1–2 years ago'];
  return ['4', 'Posted in the last year'];
}

/** split a filtered, sorted list into groups; the order inside each group stays as sorted */
export function groupAccounts(list: Account[], scores: Map<string, ScoreResult>, by: GroupId, now: number = Date.now()): Group[] {
  if (by === 'none') return [{ key: 'all', label: '', items: list }];
  const map = new Map<string, Group>();
  for (const a of list) {
    const [key, label] = groupOf(a, scoreOf(scores, a.id), by, now);
    let g = map.get(key);
    if (!g) map.set(key, (g = { key, label, items: [] }));
    g.items.push(a);
  }
  return [...map.values()].sort((a, b) => (a.key < b.key ? -1 : a.key > b.key ? 1 : 0));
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

/** gap plus the request itself and its share of the check every `verifyEvery` actions */
const avgDelay = (p: PacingSettings): number => (p.minDelaySec + p.maxDelaySec) / 2 + 1.5 + (p.verifyEvery > 0 ? 10 / p.verifyEvery : 0);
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

const span = (a: number, b: number): string => (a === b ? minutes(a) : `${minutes(a)}–${minutes(b)}`);

const ACTION_NOUN: Record<ActionType, string> = {
  remove_follower: 'removals',
  unfollow: 'unfollows',
  block: 'blocks',
  follow: 'follows',
  unblock: 'unblocks',
};

export const SPEEDS: { value: PacingPreset; label: string }[] = [
  { value: 'safe', label: 'Safe' },
  { value: 'balanced', label: 'Balanced' },
  { value: 'fast', label: 'Fast' },
  { value: 'max', label: 'Max' },
  { value: 'custom', label: 'Custom' },
];
/** the deep check stops at Fast */
export const DEEP_SPEEDS = SPEEDS;

/** change the speed of removals and unfollows; the scan keeps its own */
export function withActionPreset(p: PacingSettings, preset: PacingPreset): PacingSettings {
  if (preset === 'custom') return { ...p, preset };
  const { scanDelayMs, profilePreset, profileDelaySec, profileDailyCap, profileParallel } = p;
  return { ...PACING_PRESETS[preset], scanDelayMs, profilePreset, profileDelaySec, profileDailyCap, profileParallel };
}

/** change the speed of the scan; removals and unfollows keep their own */
export function withDeepPreset(p: PacingSettings, preset: PacingPreset): PacingSettings {
  if (preset === 'custom') return { ...p, profilePreset: preset };
  const { scanDelayMs, profileDelaySec, profileDailyCap, profileParallel } = PACING_PRESETS[preset];
  return { ...p, profilePreset: preset, scanDelayMs, profileDelaySec, profileDailyCap, profileParallel };
}

/** the preset the saved numbers belong to (settings saved by older versions carry no deep check preset) */
export function deepPresetOf(p: PacingSettings): PacingPreset {
  if (p.profilePreset === 'custom') return 'custom';
  const hit = (['safe', 'balanced', 'fast', 'max'] as const).find((k) => {
    const x = PACING_PRESETS[k];
    return x.profileDailyCap === p.profileDailyCap && (x.profileParallel ?? 1) === (p.profileParallel ?? 1) && x.profileDelaySec.every((v, i) => v === p.profileDelaySec[i]);
  });
  return hit ?? 'custom';
}

/** set one end of a min/max pair and drag the other end along if they cross */
export const setRange = ([lo, hi]: [number, number], patch: { lo?: number; hi?: number }): [number, number] =>
  patch.lo != null ? [patch.lo, Math.max(hi, patch.lo)] : patch.hi != null ? [Math.min(lo, patch.hi), patch.hi] : [lo, hi];

/** seconds one deep check takes with both requests, the gaps and a share of the long breaks */
const deepSec = (p: PacingSettings): number => {
  const gap = (p.profileDelaySec[0] + p.profileDelaySec[1]) / 2;
  const second = (Math.min(p.scanDelayMs[0] / 1000, p.profileDelaySec[0]) + Math.min(p.scanDelayMs[1] / 1000, p.profileDelaySec[1])) / 2;
  const fast = (p.profileParallel ?? 1) > 1 || p.profileDelaySec[1] <= 1;
  // the requests themselves take about half a second each
  return (gap + second + 1 + (fast ? 0 : 60 / 25)) / Math.max(1, p.profileParallel ?? 1);
};

/** accounts the deep check gets through in a day: [all need two requests, all need one] */
export function deepPerDay(p: PacingSettings): [number, number] {
  const byTime = Math.floor(86400 / deepSec(p));
  return [Math.min(byTime, Math.floor(p.profileDailyCap / 2)), Math.min(byTime, p.profileDailyCap)];
}

/** time for `left` deep checks, assuming two requests each */
export function deepDuration(left: number, p: PacingSettings): number {
  const [day] = deepPerDay(p);
  if (left <= 0) return 0;
  if (day <= 0) return Infinity;
  return left > day ? (left / day) * 86400000 : left * deepSec(p) * 1000;
}

export function deepSummary(p: PacingSettings): string {
  const [lo, hi] = deepPerDay(p);
  const n = lo === hi ? fmtCount(lo) : `${fmtCount(lo)} to ${fmtCount(hi)}`;
  const hour = Math.floor(3600 / deepSec(p));
  const par = (p.profileParallel ?? 1) > 1 ? `, ${p.profileParallel} at a time` : '';
  return `About ${fmtCount(Math.min(hour, p.profileDailyCap))} accounts an hour and ${n} a day: a gap of ${span(...p.profileDelaySec)}${par}, up to ${p.profileDailyCap.toLocaleString('en-US')} requests a day. Each account takes one or two requests.`;
}

/** "12 days ago", "5 mo ago", "3 yr ago" */
export function fmtAgo(t: number, now: number = Date.now()): string {
  const d = Math.floor((now - t) / 86400000);
  if (d < 1) return 'Today';
  if (d < 31) return `${d} ${d === 1 ? 'day' : 'days'} ago`;
  if (d < 365) return `${Math.min(11, Math.floor(d / 30.44))} mo ago`;
  return `${Math.floor(d / 365.25) || 1} yr ago`;
}

export interface Stat {
  label: string;
  value: string;
  title?: string;
  /** the exact number behind `value` */
  count?: number;
  /** stands out as a ghost sign */
  bad?: boolean;
}

/** the numbers of a row, or undefined when the profile was not read */
export function profileStats(a: Account, now: number = Date.now()): Stat[] | undefined {
  const p = a.profile;
  if (!p || isGone(a)) return undefined;
  const last: Stat = { label: 'Last post', value: 'Unknown' };
  if (p.posts === 0) Object.assign(last, { value: 'Never', bad: true });
  else if (!p.postsVisible) Object.assign(last, { value: 'Hidden', title: 'Private account, its posts are hidden' });
  else if (p.lastPostAt)
    Object.assign(last, { value: fmtAgo(p.lastPostAt, now), title: new Date(p.lastPostAt).toLocaleDateString(), bad: now - p.lastPostAt >= 365 * 86400000 });
  return [
    { label: 'Followers', value: fmtCount(p.followers), count: p.followers },
    { label: 'Following', value: fmtCount(p.following), count: p.following, bad: p.following >= 1000 && p.followers < p.following / 10 },
    { label: 'Posts', value: fmtCount(p.posts), count: p.posts, bad: p.posts === 0 },
    last,
  ];
}

export function pacingSummary(p: PacingSettings, type: ActionType = 'remove_follower'): string {
  const day = perDay(p, type);
  const end = p.activeHours && p.activeHours.end % 24 === 0 ? 'midnight' : `${pad(p.activeHours?.end ?? 0)}:00`;
  const hours = p.activeHours ? `between ${pad(p.activeHours.start)}:00 and ${end}` : 'around the clock';
  return `About ${day} ${ACTION_NOUN[type]} a day: one every ${span(p.minDelaySec, p.maxDelaySec)}, ${p.batchPauseMin > 0 ? `a ${p.batchPauseMin} min break after every ${p.batchSize}` : 'no breaks'}, ${hours}.`;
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

/** the app's own gap or break, as opposed to a cooldown Instagram asked for */
const gapText = (resumeAt: number, now: number): string => {
  const left = resumeAt - now;
  if (left > LONG_WAIT) return `Waiting until ${fmtClock(resumeAt)}`;
  return left > 5 * 60000 ? `On a break, ${fmtCountdown(left)} left` : `Running, next one in ${fmtCountdown(left)}`;
};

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
      if (waiting) return { text: gapText(run.resumeAt!, now), detail: run.pauseReason, tone: 'accent' };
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
