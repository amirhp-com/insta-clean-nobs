import { IgError } from '../types';
import type { Account, DeepScope, IgApi, PacingSettings, ScanPhase, ScanRecord, ScanState, ScoreConfig, UserId } from '../types';
import { db, getScanState, getSettings, kvGet, kvSet, saveScanState, upsertAccounts } from '../store/db';
import { bus } from '../events';
import { rand, sleep as realSleep } from '../util';
import { needsDeepCheck } from '../score/ghost';
import type { ScoreContext } from '../score/ghost';

export const SCAN_PHASES: ScanPhase[] = ['followers', 'following', 'engagement', 'profiles'];

const MIN = 60_000;
const HOUR = 60 * MIN;
const DAY = 24 * HOUR;

/** a deep profile check is trusted this long */
export const PROFILE_RECHECK_MS = 14 * DAY;
const LIST_PAGE_SIZE = 50;
const DM_PAGE_CAP = 25;
const COMMENT_PAGE_CAP = 10;
const LIST_RETRIES = 3;
/** this many odd answers in a row means Instagram changed something, not that these accounts are odd */
const MAX_ODD = 3;
/** same for "no such profile": followers are rarely gone one after another */
const MAX_GONE = 8;
/** a list pass that returns less than this share of the expected count is not trusted for gone-detection */
const GONE_MIN_RATIO = 0.8;
const KV_HITS = 'scan:blockHits';
const KV_PROFILE_DAY = 'scan:profileChecks';

export interface ScannerOptions {
  now?: () => number;
  sleep?: (ms: number, signal: AbortSignal) => Promise<void>;
  random?: () => number;
  /** extra break every `every` requests while scanning lists */
  longPause?: { every: number; ms: [number, number] };
}

type ListPhase = 'followers' | 'following';

interface EngagementCursor {
  step: 'media' | 'posts' | 'stories' | 'dms';
  mediaCursor?: string;
  media: { id: string; takenAt: number }[];
  post: number;
  dmCursor?: string;
  dmPages: number;
  /** posts whose likes or comments could be read */
  read?: number;
  /** parts given up on after failing on several posts in a row */
  noLikes?: boolean;
  noComments?: boolean;
  missed?: string[];
}

interface Hit {
  likes: number;
  comments: number;
  storyViews: number;
  dm: boolean;
  last?: number;
}

const abortError = (): DOMException => new DOMException('Aborted', 'AbortError');

/** 'YYYY-MM-DD' in local time */
export const localDay = (t: number): string => {
  const d = new Date(t);
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
};

export const nextLocalMidnight = (t: number): number => {
  const d = new Date(t);
  return new Date(d.getFullYear(), d.getMonth(), d.getDate() + 1).getTime();
};

/** cooldown after the n-th blocking error in a row */
export const backoffMs = (kind: IgError['kind'], hits: number, base: number = 15 * MIN): number => {
  const n = Math.max(1, hits);
  if (kind === 'network') return Math.min(MIN * 2 ** (n - 1), 15 * MIN);
  return Math.min(Math.max(MIN, base) * 2 ** (n - 1), 6 * HOUR);
};

/** "429 from /api/v1/users/{id}/info/: Please wait a few minutes" */
const describe = (e: unknown): string | undefined =>
  e instanceof IgError ? `${e.status ?? 'No answer'}${e.path ? ` from ${e.path}` : ''}: ${e.message}` : undefined;

const LISTS: ListPhase[] = ['followers', 'following'];

/**
 * A new scan was started over a finished one and has only touched the lists so far. Those are updated in place and
 * nobody is marked as gone before the end, so the earlier result is still complete.
 */
export const canKeepPrevious = (st: ScanState): boolean => {
  if (LISTS.every((p) => st.phases[p].status === 'done')) return false;
  const had = (p: ScanPhase): boolean => (st.previous ? (st.previous[p] ?? st.phases[p]).status === 'done' : !!st.lastFullScanAt);
  if (!LISTS.every(had)) return false;
  return (['engagement', 'profiles'] as const).every((p) => st.phases[p].status === 'done' || (st.phases[p].status === 'idle' && !!st.previous));
};

/** gap before the last-post request, never longer than the gap between two profiles */
export const lastPostGap = (p: PacingSettings): [number, number] => [
  Math.min(p.scanDelayMs[0], p.profileDelaySec[0] * 1000),
  Math.min(p.scanDelayMs[1], p.profileDelaySec[1] * 1000),
];

const KV_HISTORY = 'scan:history';
const HISTORY_MAX = 100;

/** finished scans, newest first */
export const scanHistory = (): Promise<ScanRecord[]> => kvGet<ScanRecord[]>(KV_HISTORY, []);

/** ids waiting in an active, real remove or block run */
async function soonGone(): Promise<Set<UserId>> {
  const runs = (await db.runs.where('status').anyOf(['queued', 'running', 'paused']).toArray()).filter(
    (r) => !r.dryRun && (r.type === 'remove_follower' || r.type === 'block'),
  );
  const out = new Set<UserId>();
  for (const r of runs) for (const i of await db.items.where('[runId+status]').equals([r.id, 'pending']).toArray()) out.add(i.userId);
  return out;
}

/** ids the deep check would read for this scope, newest followers first */
export function deepCandidates(all: Account[], scope: DeepScope, cfg: ScoreConfig, ctx: ScoreContext): UserId[] {
  const mine = all.filter((a) => a.followsMe || a.iFollow);
  mine.sort((a, b) => (a.followerIndex ?? Infinity) - (b.followerIndex ?? Infinity));
  const pick =
    scope === 'all'
      ? mine
      : scope === 'unchecked'
        ? mine.filter((a) => !a.profile && a.profileError !== 'not_found' && a.profileError !== 'username_changed')
        : mine.filter((a) => (!a.profileCheckedAt || ctx.now - a.profileCheckedAt > PROFILE_RECHECK_MS) && needsDeepCheck(a, cfg, ctx));
  return pick.map((a) => a.id);
}

const order = (phases: ScanPhase[]): ScanPhase[] => SCAN_PHASES.filter((p) => phases.includes(p));

/**
 * Runs the scan phases in order (followers → following → engagement → profiles), paced and resumable.
 * Persists progress in the store after every page, emits 'scan:state' on the bus, and waits out rate limits.
 */
export class Scanner {
  private api: IgApi;
  private now: () => number;
  private sleepFn: (ms: number, signal: AbortSignal) => Promise<void>;
  private random: () => number;
  private longPause: { every: number; ms: [number, number] };

  private loop: Promise<void> | null = null;
  private ctrl: AbortController | null = null;
  private lastPhases: ScanPhase[] | null = null;
  private st!: ScanState;
  private requests = 0;
  private hits = 0;
  private refreshViewer = false;
  /** scope asked for by the last start() */
  private scope?: DeepScope;
  /** aborts only the current cooldown wait */
  private waitCtrl: AbortController | null = null;

  constructor(api: IgApi, opts: ScannerOptions = {}) {
    this.api = api;
    this.now = opts.now ?? Date.now;
    this.sleepFn = opts.sleep ?? realSleep;
    this.random = opts.random ?? Math.random;
    this.longPause = opts.longPause ?? { every: 25, ms: [30_000, 90_000] };
  }

  /** start or continue; phases default to all four */
  async start(phases: ScanPhase[] = SCAN_PHASES, opts: { profileScope?: DeepScope } = {}): Promise<void> {
    if (this.loop) return this.loop;
    this.scope = opts.profileScope;
    const wanted = order(phases);
    this.lastPhases = wanted;
    const ctrl = new AbortController();
    this.ctrl = ctrl;
    this.loop = this.run(wanted, ctrl.signal).finally(() => {
      this.loop = null;
      this.ctrl = null;
    });
    return this.loop;
  }

  /** stop work now and keep every cursor; resume() continues */
  pause(): void {
    this.ctrl?.abort();
  }

  resume(): void {
    if (this.loop) return;
    // after a reload the phases are only known from the saved state
    void getScanState()
      .then((st) => this.start(this.lastPhases ?? st.wanted ?? SCAN_PHASES))
      .catch((e) => console.error('[icn] resume failed', e));
  }

  /** skip what is left of a cooldown and ask Instagram again now */
  async retryNow(): Promise<void> {
    if (this.loop) {
      this.waitCtrl?.abort();
      return;
    }
    const st = await getScanState();
    st.resumeAt = undefined;
    await saveScanState(st);
    void this.start(this.lastPhases ?? st.wanted ?? SCAN_PHASES);
  }

  /** the speed settings changed: go on right away if only the old daily limit was holding the deep check */
  async repace(): Promise<void> {
    const st = this.loop && this.st ? this.st : await getScanState();
    if (!st.resumeAt || st.phases.profiles.error !== 'daily_cap') return;
    const { profileDailyCap } = (await getSettings()).pacing;
    if ((await this.profileChecksToday()) >= profileDailyCap) return;
    if (this.loop) {
      this.waitCtrl?.abort();
      return;
    }
    st.resumeAt = undefined;
    st.phases.profiles.error = undefined;
    await saveScanState(st);
    bus.emit('scan:state', structuredClone(st));
  }

  /** call off a scan that was started over a finished one and go back to that result */
  async keepPrevious(): Promise<boolean> {
    const loop = this.loop;
    this.stop();
    await loop?.catch(() => {});
    const st = await getScanState();
    if (!canKeepPrevious(st)) return false;
    for (const p of LISTS) {
      const old = st.previous?.[p];
      if (old) st.phases[p] = old;
      else if (st.phases[p].status !== 'done') {
        // started by an older version that kept no copy: count what is saved
        const fetched = await db.accounts.filter((a) => a[p === 'followers' ? 'followsMe' : 'iFollow'] === true).count();
        st.phases[p] = { phase: p, status: 'done', fetched, total: st.phases[p].total, finishedAt: st.lastFullScanAt };
      }
    }
    for (const p of ['engagement', 'profiles'] as const) st.phases[p] = st.previous?.[p] ?? st.phases[p];
    delete st.previous;
    delete st.resumeAt;
    this.st = st;
    await this.persist();
    return true;
  }

  /** like pause; the saved cursors stay, so a later start or resume continues from them */
  stop(): void {
    this.lastPhases = null;
    this.ctrl?.abort();
  }

  get running(): boolean {
    return this.loop !== null;
  }

  async state(): Promise<ScanState> {
    return getScanState();
  }

  /** Rough time left in ms for the unfinished phases of `state`. */
  static eta(state: ScanState, pacing: PacingSettings, opts: { now?: number; profilesCheckedToday?: number } = {}): number {
    const now = opts.now ?? Date.now();
    const perRequest = (pacing.scanDelayMs[0] + pacing.scanDelayMs[1]) / 2 + 500;
    let requests = 0;
    for (const p of ['followers', 'following'] as const) {
      const ps = state.phases[p];
      if (ps.status === 'done') continue;
      const total = ps.total ?? (p === 'followers' ? state.viewer?.followers : state.viewer?.following) ?? ps.fetched;
      requests += Math.ceil(Math.max(0, total - ps.fetched) / LIST_PAGE_SIZE);
    }
    const eng = state.phases.engagement;
    if (eng.status !== 'done') {
      const posts = Math.max(0, (eng.total ?? 30) - eng.fetched);
      requests += posts * 2 + 8;
    }
    let ms = requests * perRequest + Math.floor(requests / 25) * 60_000;

    const prof = state.phases.profiles;
    if (prof.status !== 'done') {
      const left = prof.total === undefined ? 0 : state.profileQueue.length;
      // most profiles take a second request for the last post
      const gap = lastPostGap(pacing);
      const perProfile = ((pacing.profileDelaySec[0] + pacing.profileDelaySec[1]) / 2) * 1000 + 1000 + (gap[0] + gap[1]) / 2;
      let profMs = left * perProfile;
      const todayLeft = Math.max(0, pacing.profileDailyCap - (opts.profilesCheckedToday ?? 0));
      if (left > todayLeft && pacing.profileDailyCap > 0) {
        const days = Math.ceil((left - todayLeft) / pacing.profileDailyCap);
        profMs = Math.max(profMs, nextLocalMidnight(now) - now + (days - 1) * DAY);
      }
      ms += profMs;
    }
    if (state.resumeAt && state.resumeAt > now) ms += state.resumeAt - now;
    return Math.round(ms);
  }

  // ---- run loop ----

  private async run(phases: ScanPhase[], signal: AbortSignal): Promise<void> {
    this.st = await getScanState();
    this.requests = 0;
    this.hits = await kvGet<number>(KV_HITS, 0);
    const busy = (p: ScanPhase) => ['running', 'paused', 'error'].includes(this.st.phases[p].status);
    const inProgress = phases.some(busy);
    if (!inProgress) {
      this.st.previous = Object.fromEntries(phases.map((p) => [p, this.st.phases[p]]));
      for (const p of phases) this.st.phases[p] = { phase: p, status: 'idle', fetched: 0 };
      if (phases.includes('profiles')) {
        this.st.profileQueue = [];
        this.st.profileScope = this.scope ?? 'suspects';
      }
    }
    this.st.wanted = phases;
    this.refreshViewer = !inProgress || !this.st.viewer;
    let current: ScanPhase | undefined;
    try {
      await this.persist();
      await this.waitResumeAt(signal);
      for (const p of phases) {
        if (this.st.phases[p].status === 'done') continue;
        current = p;
        await this.runPhase(p, signal);
      }
      current = undefined;
      if (SCAN_PHASES.every((p) => this.st.phases[p].status === 'done') && phases.length === SCAN_PHASES.length) {
        this.st.lastFullScanAt = this.now();
      }
      await this.persist();
      await this.record(phases);
      bus.emit('scan:done', structuredClone(this.st));
    } catch (e) {
      const ps = current ? this.st.phases[current] : undefined;
      if (signal.aborted) {
        if (ps && ps.status === 'running') ps.status = 'paused';
        await this.persist();
        return;
      }
      if (ps) {
        ps.status = 'error';
        ps.error = e instanceof IgError ? e.kind : String((e as Error)?.message ?? e);
        ps.errorDetail = describe(e);
      }
      await this.persist();
      if (e instanceof IgError && (e.kind === 'checkpoint' || e.kind === 'login_required')) {
        bus.emit('alert', {
          level: 'error',
          title: e.kind === 'checkpoint' ? 'Instagram wants a security check' : 'You are logged out',
          body:
            e.kind === 'checkpoint'
              ? 'Open Instagram, finish the check it shows, then start the scan again. Progress is saved.'
              : 'Log in to Instagram again, then start the scan again. Progress is saved.',
        });
      } else {
        console.error('[icn] scan failed', e);
        bus.emit('alert', {
          level: 'error',
          title: 'Scan stopped',
          body: `${current ?? 'scan'}: ${(e as Error)?.message ?? e}. Progress is saved; start again to continue.`,
        });
      }
    }
  }

  private async runPhase(p: ScanPhase, signal: AbortSignal): Promise<void> {
    for (;;) {
      const ps = this.st.phases[p];
      try {
        ps.status = 'running';
        ps.error = undefined;
        ps.errorDetail = undefined;
        ps.startedAt ??= this.now();
        await this.persist();
        await this.ensureViewer(signal);
        if (p === 'followers' || p === 'following') await this.listPhase(p, signal);
        else if (p === 'engagement') await this.engagementPhase(signal);
        else await this.profilesPhase(signal);
        ps.status = 'done';
        ps.cursor = undefined;
        ps.finishedAt = this.now();
        await this.persist();
        return;
      } catch (e) {
        if (signal.aborted || !(e instanceof IgError) || !e.isBlocking) throw e;
        if (e.kind === 'checkpoint' || e.kind === 'login_required') throw e;
        await this.coolDown(p, e, signal);
      }
    }
  }

  private async coolDown(p: ScanPhase, e: IgError, signal: AbortSignal): Promise<void> {
    this.hits++;
    await kvSet(KV_HITS, this.hits);
    // the same first wait as for removals (Settings, "Try again on its own")
    const wait = backoffMs(e.kind, this.hits, (await getSettings()).retryWaitMin * MIN);
    const ps = this.st.phases[p];
    ps.status = 'paused';
    ps.error = e.kind;
    ps.errorDetail = describe(e);
    this.st.resumeAt = this.now() + wait;
    await this.persist();
    const mins = Math.round(wait / MIN);
    bus.emit('alert', {
      level: 'warn',
      title: e.kind === 'network' ? 'Connection problem' : 'Instagram asked to slow down',
      body: `Scan paused for ${mins >= 60 ? `${Math.round(mins / 6) / 10} h` : `${mins} min`}. It continues on its own; nothing is lost.`,
    });
    await this.waitResumeAt(signal);
  }

  private async waitResumeAt(signal: AbortSignal): Promise<void> {
    const until = this.st.resumeAt;
    if (!until) return;
    const left = until - this.now();
    if (left > 0) {
      const wait = new AbortController();
      const stop = () => wait.abort();
      signal.addEventListener('abort', stop, { once: true });
      this.waitCtrl = wait;
      try {
        await this.sleepFn(left, wait.signal);
      } catch (e) {
        // retryNow() only ends the wait, pause and stop end the scan
        if (signal.aborted || !wait.signal.aborted) throw e;
      } finally {
        signal.removeEventListener('abort', stop);
        this.waitCtrl = null;
      }
    }
    this.guard(signal);
    this.st.resumeAt = undefined;
    await this.persist();
  }

  private async ensureViewer(signal: AbortSignal): Promise<void> {
    if (!this.refreshViewer && this.st.viewer?.username) return;
    await this.pace(signal);
    const v = await this.api.viewer();
    this.guard(signal);
    await this.ok();
    this.st.viewer = { id: v.id, username: v.username, followers: v.followers, following: v.following };
    if (this.st.phases.followers.status !== 'done') this.st.phases.followers.total = v.followers;
    if (this.st.phases.following.status !== 'done') this.st.phases.following.total = v.following;
    this.refreshViewer = false;
    await this.persist();
  }

  // ---- phases ----

  private async listPhase(p: ListPhase, signal: AbortSignal): Promise<void> {
    const ps = this.st.phases[p];
    const viewerId = this.st.viewer!.id;
    const flag = p === 'followers' ? 'followsMe' : 'iFollow';
    const indexKey = p === 'followers' ? 'followerIndex' : 'followingIndex';
    let failures = 0;
    for (;;) {
      await this.pace(signal);
      let page;
      try {
        page = p === 'followers' ? await this.api.followers(viewerId, ps.cursor) : await this.api.following(viewerId, ps.cursor);
      } catch (e) {
        if (e instanceof IgError && !e.isBlocking && ++failures < LIST_RETRIES) continue;
        throw e;
      }
      this.guard(signal);
      failures = 0;
      await this.ok();

      const t = this.now();
      const existing = await db.accounts.bulkGet(page.items.map((u) => u.id));
      const patches = page.items.map((u, i) => {
        const old = existing[i];
        const patch: Partial<Account> & { id: string } = { ...u, [flag]: true, [indexKey]: ps.fetched + i, lastSeenAt: t };
        if (!old) patch.firstSeenAt = t;
        // came back to a list it had left
        else if (old.goneAt && !old[flag]) patch.goneAt = undefined;
        return patch;
      });
      await upsertAccounts(patches);
      ps.fetched += page.items.length;

      const stuck = page.next !== undefined && page.next === ps.cursor;
      ps.cursor = stuck ? undefined : page.next;
      if (!page.next || stuck) {
        if (!stuck) await this.markGone(p);
        await this.persist();
        bus.emit('accounts:changed', { count: page.items.length });
        return;
      }
      await this.persist();
      bus.emit('accounts:changed', { count: page.items.length });
    }
  }

  /** after a complete pass: whoever was in the list before but not in this pass has left it */
  private async markGone(p: ListPhase): Promise<void> {
    const ps = this.st.phases[p];
    // without a count from the profile, compare with the size of the list we already knew
    const known = await db.accounts.filter((a) => a[p === 'followers' ? 'followsMe' : 'iFollow'] === true).count();
    const total = ps.total ?? known;
    if (total && ps.fetched < total * GONE_MIN_RATIO) {
      bus.emit('alert', {
        level: 'warn',
        title: 'List looked incomplete',
        body: `Instagram returned ${ps.fetched} of ${total} ${p}. Nobody was marked as gone this time.`,
      });
      return;
    }
    const since = ps.startedAt ?? 0;
    const flag = p === 'followers' ? 'followsMe' : 'iFollow';
    const indexKey = p === 'followers' ? 'followerIndex' : 'followingIndex';
    const gone = await db.accounts.filter((a) => a[flag] === true && a.lastSeenAt < since).toArray();
    if (!gone.length) return;
    const t = this.now();
    await upsertAccounts(gone.map((a) => ({ id: a.id, [flag]: false, [indexKey]: undefined, goneAt: t })));
    bus.emit('accounts:changed', { count: gone.length });
  }

  private async engagementPhase(signal: AbortSignal): Promise<void> {
    const ps = this.st.phases.engagement;
    const viewerId = this.st.viewer!.id;
    let c: EngagementCursor;
    if (ps.cursor) c = JSON.parse(ps.cursor);
    else {
      await db.accounts.toCollection().modify((a) => {
        a.engagement = { ...a.engagement, likes: 0, comments: 0, storyViews: 0, dmThread: false };
      });
      c = { step: 'media', media: [], post: 0, dmPages: 0 };
      ps.fetched = 0;
      await this.saveCursor(c);
    }
    const want = (await getSettings()).scoring.engagementPosts;
    // what Instagram answered goes along, so an unreadable part can be told from a retired one
    const miss = (what: string, e?: unknown) => {
      const why = describe(e);
      const entry = why ? `${what} (${why})` : what;
      c.missed = [...(c.missed ?? []).filter((x) => x !== what && !x.startsWith(`${what} (`)), entry];
    };

    if (c.step === 'media') {
      while (c.media.length < want) {
        await this.pace(signal);
        let page;
        try {
          page = await this.api.myMedia(viewerId, c.mediaCursor);
        } catch (e) {
          if (signal.aborted || !(e instanceof IgError) || e.isBlocking) throw e;
          console.warn('[icn] could not read my posts', e);
          if (!c.media.length) miss('likes and comments', e);
          break;
        }
        this.guard(signal);
        await this.ok();
        c.media.push(...page.items.map((m) => ({ id: m.id, takenAt: m.takenAt })));
        c.mediaCursor = page.next;
        if (!page.next) break;
        await this.saveCursor(c);
      }
      c.media = c.media.slice(0, want);
      c.step = 'posts';
      ps.total = c.media.length;
      await this.saveCursor(c);
    }

    if (c.step === 'posts') {
      // likes and comments are read on their own: one failing does not cost the other
      let oddLikes = 0;
      let oddComments = 0;
      while (c.post < c.media.length && !(c.noLikes && c.noComments)) {
        const m = c.media[c.post];
        const hits = new Map<UserId, Hit>();
        let got = false;
        // a post is applied in one go, so a resume never counts it twice
        if (!c.noLikes) {
          try {
            await this.pace(signal);
            for (const u of await this.api.likers(m.id)) touch(hits, u.id, m.takenAt).likes++;
            this.guard(signal);
            await this.ok();
            got = true;
            oddLikes = 0;
          } catch (e) {
            // a deleted post or an odd answer only costs us that post
            if (signal.aborted || !(e instanceof IgError) || e.isBlocking) throw e;
            if (++oddLikes >= MAX_ODD) {
              c.noLikes = true;
              miss('likes', e);
            }
          }
        }
        if (!c.noComments) {
          try {
            let next: string | undefined;
            let pages = 0;
            do {
              await this.pace(signal);
              const page = await this.api.comments(m.id, next);
              this.guard(signal);
              for (const cm of page.items) touch(hits, cm.user.id, cm.at).comments++;
              next = page.next;
            } while (next && ++pages < COMMENT_PAGE_CAP);
            await this.ok();
            got = true;
            oddComments = 0;
          } catch (e) {
            if (signal.aborted || !(e instanceof IgError) || e.isBlocking) throw e;
            if (++oddComments >= MAX_ODD) {
              c.noComments = true;
              miss('comments', e);
            }
          }
        }
        if (got) c.read = (c.read ?? 0) + 1;
        await this.applyHits(hits, viewerId);
        c.post++;
        ps.fetched = c.read ?? 0;
        await this.saveCursor(c);
      }
      // "never engaged" counts only the posts that were really read
      ps.fetched = c.read ?? 0;
      c.step = 'stories';
      await this.saveCursor(c);
    }

    if (c.step === 'stories') {
      const hits = new Map<UserId, Hit>();
      try {
        await this.pace(signal);
        const t = this.now();
        for (const u of await this.api.storyViewers(viewerId)) touch(hits, u.id, t).storyViews++;
        this.guard(signal);
        await this.ok();
      } catch (e) {
        if (signal.aborted || !(e instanceof IgError) || e.isBlocking) throw e;
        miss('story viewers', e);
      }
      await this.applyHits(hits, viewerId);
      c.step = 'dms';
      await this.saveCursor(c);
    }

    if (c.step === 'dms') {
      while (c.dmPages < DM_PAGE_CAP) {
        let page;
        try {
          await this.pace(signal);
          page = await this.api.dmThreads(c.dmCursor);
        } catch (e) {
          if (signal.aborted || !(e instanceof IgError) || e.isBlocking) throw e;
          miss('DM threads', e);
          break;
        }
        this.guard(signal);
        await this.ok();
        const hits = new Map<UserId, Hit>();
        for (const th of page.items) for (const id of th.userIds) touch(hits, id, th.lastActivityAt).dm = true;
        await this.applyHits(hits, viewerId);
        c.dmPages++;
        c.dmCursor = page.next;
        await this.saveCursor(c);
        if (!page.next) break;
      }
    }
    ps.missed = c.missed?.length ? c.missed : undefined;
  }

  private async applyHits(hits: Map<UserId, Hit>, viewerId: UserId): Promise<void> {
    hits.delete(viewerId);
    if (!hits.size) return;
    const ids = [...hits.keys()];
    const rows = await db.accounts.bulkGet(ids);
    const patches: (Partial<Account> & { id: string })[] = [];
    rows.forEach((a, i) => {
      // only people already in my lists are tracked
      if (!a) return;
      const h = hits.get(ids[i])!;
      const e = a.engagement;
      const last = Math.max(e.lastInteractionAt ?? 0, h.last ?? 0);
      patches.push({
        id: a.id,
        engagement: {
          likes: e.likes + h.likes,
          comments: e.comments + h.comments,
          storyViews: e.storyViews + h.storyViews,
          dmThread: e.dmThread || h.dm,
          lastInteractionAt: last || undefined,
        },
      });
    });
    await upsertAccounts(patches);
  }

  private async profilesPhase(signal: AbortSignal): Promise<void> {
    const ps = this.st.phases.profiles;
    if (ps.total === undefined) {
      const settings = await getSettings();
      const t = this.now();
      const eng = this.st.phases.engagement;
      const ctx: ScoreContext = { now: t, engagementScanned: eng.status === 'done' && eng.fetched > 0, postsChecked: eng.status === 'done' ? eng.fetched : 0 };
      // accounts already waiting in a removal run would only cost a request
      const leaving = await soonGone();
      this.st.profileQueue = deepCandidates(await db.accounts.toArray(), this.st.profileScope ?? 'suspects', settings.scoring, ctx).filter((id) => !leaving.has(id));
      ps.total = this.st.profileQueue.length;
      ps.fetched = 0;
      await this.persist();
    }

    let first = true;
    // ids since the last profile that could be read
    let streak: { id: UserId; error: IgError }[] = [];
    while (this.st.profileQueue.length) {
      await this.waitForProfileBudget(signal);
      const settings = await getSettings();
      const p = settings.pacing;
      if (!first) {
        const [a, b] = p.profileDelaySec;
        if (b > 0) await this.sleepFn(rand(a, b, this.random) * 1000, signal);
      }
      first = false;
      // a few profiles at once when asked; never past today's budget
      const room = Math.max(1, p.profileDailyCap - (await this.profileChecksToday()));
      const ids = this.st.profileQueue.slice(0, Math.max(1, Math.min(p.profileParallel || 1, 8, room)));
      const results = await Promise.allSettled(ids.map((id) => this.checkOne(id, p, signal)));
      this.guard(signal);
      let blocking: unknown;
      for (const [i, r] of results.entries()) {
        const id = ids[i];
        if (r.status === 'rejected') {
          const e = r.reason;
          if (signal.aborted || !(e instanceof IgError) || e.isBlocking) {
            // stays in the queue for the next try
            blocking ??= e;
            continue;
          }
          streak.push({ id, error: e });
          if (streak.length >= MAX_GONE || streak.filter((x) => x.error.kind !== 'not_found').length >= MAX_ODD) {
            // don't trust any of these answers: take the marks back and ask for them again next time
            const before = streak.slice(0, -1).map((x) => x.id);
            await upsertAccounts(before.map((x) => ({ id: x, profileError: undefined, profileCheckedAt: undefined })));
            this.st.profileQueue = [...before, ...this.st.profileQueue.filter((x) => !before.includes(x))];
            ps.fetched = Math.max(0, ps.fetched - before.length);
            await this.persist();
            throw e.kind === 'not_found' ? Object.assign(new IgError('unknown', 'Too many empty profiles in a row', e.status), { path: e.path }) : e;
          }
          if (e.kind === 'not_found') await upsertAccounts([{ id, profileError: 'not_found', profileCheckedAt: this.now() }]);
        } else if (r.value) streak = [];
        this.st.profileQueue = this.st.profileQueue.filter((x) => x !== id);
        ps.fetched++;
      }
      await this.persist();
      if (blocking) throw blocking;
    }
  }

  /** read one profile and save it; resolves false when there was nothing to read */
  private async checkOne(id: UserId, p: PacingSettings, signal: AbortSignal): Promise<boolean> {
    const acc = await db.accounts.get(id);
    // removed or unfollowed since the list was made: nothing to check
    if (!acc || !(acc.followsMe || acc.iFollow)) return false;
    const t = this.now();
    await this.countProfileCheck();
    const info = await this.api.profile(acc.id);
    this.guard(signal);
    await this.ok();
    if (info.postsVisible && info.posts > 0 && info.id === acc.id) {
      await this.pace(signal, lastPostGap(p), p.profileParallel > 1 || p.profileDelaySec[1] <= 1);
      await this.countProfileCheck();
      try {
        info.lastPostAt = await this.api.lastPost(info.username);
      } catch (e) {
        if (signal.aborted || !(e instanceof IgError) || e.isBlocking) throw e;
      }
      this.guard(signal);
    }
    let patch: Partial<Account> & { id: string };
    if (info.id && info.id !== acc.id) {
      // the username now belongs to someone else
      patch = { id, profileError: 'username_changed', profileCheckedAt: t };
    } else {
      const { id: _id, username, fullName, isPrivate, isVerified, picUrl, defaultPic, ...profile } = info;
      patch = {
        id,
        username: username || acc.username,
        fullName,
        isPrivate,
        isVerified,
        picUrl: picUrl || acc.picUrl,
        // the profile answer does not always carry the flag, the list does
        defaultPic: defaultPic || acc.defaultPic,
        profile,
        profileCheckedAt: t,
        profileError: undefined,
      };
    }
    await upsertAccounts([patch]);
    return true;
  }

  private async waitForProfileBudget(signal: AbortSignal): Promise<void> {
    for (;;) {
      const cap = (await getSettings()).pacing.profileDailyCap;
      const t = this.now();
      const used = await this.profileChecksToday();
      if (used < cap) return;
      const ps = this.st.phases.profiles;
      this.st.resumeAt = nextLocalMidnight(t);
      ps.status = 'paused';
      ps.error = 'daily_cap';
      await this.persist();
      bus.emit('alert', {
        level: 'warn',
        title: 'Daily profile limit reached',
        body: `${used} profile requests today. The scan continues after midnight.`,
      });
      await this.waitResumeAt(signal);
      ps.status = 'running';
      ps.error = undefined;
      await this.persist();
    }
  }

  /** keep the numbers of a finished scan */
  private async record(phases: ScanPhase[]): Promise<void> {
    const ps = this.st.phases;
    const starts = phases.map((p) => ps[p].startedAt).filter((x): x is number => !!x);
    const rec: ScanRecord = {
      startedAt: starts.length ? Math.min(...starts) : this.now(),
      finishedAt: this.now(),
      phases,
      followers: phases.includes('followers') ? ps.followers.fetched : undefined,
      following: phases.includes('following') ? ps.following.fetched : undefined,
      postsRead: phases.includes('engagement') ? ps.engagement.fetched : undefined,
      profilesChecked: phases.includes('profiles') ? ps.profiles.fetched : undefined,
      profileScope: phases.includes('profiles') ? this.st.profileScope : undefined,
      missed: ps.engagement.missed && phases.includes('engagement') ? ps.engagement.missed : undefined,
    };
    const list = await kvGet<ScanRecord[]>(KV_HISTORY, []);
    await kvSet(KV_HISTORY, [rec, ...list].slice(0, HISTORY_MAX));
    bus.emit('scan:history', rec);
  }

  private async profileChecksToday(): Promise<number> {
    const rec = await kvGet<{ day: string; count: number }>(KV_PROFILE_DAY, { day: '', count: 0 });
    return rec.day === localDay(this.now()) ? rec.count : 0;
  }

  private async countProfileCheck(): Promise<void> {
    const today = localDay(this.now());
    const rec = await kvGet<{ day: string; count: number }>(KV_PROFILE_DAY, { day: '', count: 0 });
    await kvSet(KV_PROFILE_DAY, { day: today, count: rec.day === today ? rec.count + 1 : 1 });
  }

  // ---- helpers ----

  /** wait before a request: random gap, plus a long break every few dozen requests */
  private async pace(signal: AbortSignal, gap?: [number, number], noBreaks = false): Promise<void> {
    this.guard(signal);
    if (this.requests++ === 0) return;
    const [a, b] = gap ?? (await getSettings()).pacing.scanDelayMs;
    if (b > 0) await this.sleepFn(rand(a, b, this.random), signal);
    if (!noBreaks && this.longPause.every > 0 && this.requests % this.longPause.every === 0) {
      await this.sleepFn(rand(this.longPause.ms[0], this.longPause.ms[1], this.random), signal);
    }
  }

  /** a request went through: the block streak is over */
  private async ok(): Promise<void> {
    if (!this.hits) return;
    this.hits = 0;
    await kvSet(KV_HITS, 0);
  }

  private guard(signal: AbortSignal): void {
    if (signal.aborted) throw abortError();
  }

  private async saveCursor(c: EngagementCursor): Promise<void> {
    this.st.phases.engagement.cursor = JSON.stringify(c);
    await this.persist();
  }

  private async persist(): Promise<void> {
    await saveScanState(this.st);
    bus.emit('scan:state', structuredClone(this.st));
  }
}

function touch(map: Map<UserId, Hit>, id: UserId, at?: number): Hit {
  let h = map.get(id);
  if (!h) {
    h = { likes: 0, comments: 0, storyViews: 0, dm: false };
    map.set(id, h);
  }
  if (at && (!h.last || at > h.last)) h.last = at;
  return h;
}

