import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { AppDB, db, getScanState, kvGet, saveSettings, setDb, upsertAccounts } from '../src/store/db';
import { PACING_PRESETS } from '../src/defaults';
import { bus, type AppEvents } from '../src/events';
import { IgError } from '../src/types';
import type { Account, FriendshipStatus, IgApi, IgErrorKind, ListUser, Page, ProfileInfo, ScanState, UserId } from '../src/types';
import { canKeepPrevious, scanHistory, Scanner, nextLocalMidnight } from '../src/scan/scanner';
import { needsDeepCheck } from '../src/score/ghost';

vi.mock('../src/score/ghost', () => ({ needsDeepCheck: vi.fn(() => true) }));

const MIN = 60_000;

const user = (n: number, extra: Partial<ListUser> = {}): ListUser => ({
  id: String(n),
  username: `u${n}`,
  fullName: '',
  isPrivate: false,
  isVerified: false,
  picUrl: '',
  defaultPic: n % 2 === 0,
  ...extra,
});

const range = (from: number, to: number) => Array.from({ length: to - from }, (_, i) => user(from + i));

type Method = keyof IgApi;

/** In-memory Instagram. Cursors are offsets, like the mock server. */
class FakeIg implements IgApi {
  followersList = range(1, 121);
  followingList = [...range(1, 21), ...range(500, 510)];
  gone = new Set(['u7']);
  media = [
    { id: 'm1', code: 'A', takenAt: 1_000_000 },
    { id: 'm2', code: 'B', takenAt: 2_000_000 },
    { id: 'm3', code: 'C', takenAt: 3_000_000 },
  ];
  likersOf: Record<string, number[]> = { m1: [1, 2, 3], m2: [1, 2], m3: [1, 999] };
  commentsOf: Record<string, { n: number; at: number }[]> = { m1: [{ n: 2, at: 5_000_000 }], m2: [], m3: [{ n: 3, at: 6_000 }, { n: 3, at: 7_000 }] };
  story = [4, 5];
  threads = [{ userIds: ['6'], lastActivityAt: 9_000_000 }, { userIds: ['8', '9'], lastActivityAt: 8_000_000 }];
  followerCount?: number;

  calls: string[] = [];
  /** errors to throw, consumed in order, keyed by method */
  failures: Partial<Record<Method, IgError[]>> = {};
  onCall?: (method: Method, arg?: string) => void;

  private hit(method: Method, arg?: string) {
    this.calls.push(arg === undefined ? method : `${method}:${arg}`);
    this.onCall?.(method, arg);
    const err = this.failures[method]?.shift();
    if (err) throw err;
  }

  private page<T>(list: T[], cursor: string | undefined, size: number): Page<T> {
    const at = Number(cursor ?? 0);
    const next = at + size < list.length ? String(at + size) : undefined;
    return { items: list.slice(at, at + size), next };
  }

  async viewer() {
    this.hit('viewer');
    return { id: '1000', username: 'me', followers: this.followerCount ?? this.followersList.length, following: this.followingList.length };
  }
  async followers(_id: UserId, cursor?: string) {
    this.hit('followers', cursor);
    return this.page(this.followersList, cursor, 50);
  }
  async following(_id: UserId, cursor?: string) {
    this.hit('following', cursor);
    return this.page(this.followingList, cursor, 50);
  }
  async profile(id: string): Promise<ProfileInfo & ListUser> {
    const username = `u${id}`;
    this.hit('profile', username);
    if (this.gone.has(username)) throw new IgError('not_found', 'gone', 404);
    const n = Number(username.slice(1));
    return { ...user(n), posts: n % 5, followers: n, following: n * 10, bio: '', externalUrl: '', postsVisible: true };
  }
  async lastPost(username: string) {
    this.hit('lastPost', username);
    return Number(username.slice(1)) * 1000;
  }
  async myMedia(_id: UserId, cursor?: string) {
    this.hit('myMedia', cursor);
    return this.page(this.media, cursor, 2);
  }
  async likers(mediaId: string) {
    this.hit('likers', mediaId);
    return (this.likersOf[mediaId] ?? []).map((n) => user(n));
  }
  async comments(mediaId: string, cursor?: string) {
    this.hit('comments', mediaId);
    const page = this.page(this.commentsOf[mediaId] ?? [], cursor, 1);
    return { items: page.items.map((c) => ({ user: user(c.n), at: c.at })), next: page.next };
  }
  async storyViewers() {
    this.hit('storyViewers');
    return this.story.map((n) => user(n));
  }
  async dmThreads(cursor?: string) {
    this.hit('dmThreads', cursor);
    return this.page(this.threads, cursor, 1);
  }
  async friendship(): Promise<FriendshipStatus> {
    return { following: false, followedBy: false, blocking: false, outgoingRequest: false };
  }
  async act() {}
}

let clock = 0;
let sleeps: number[] = [];
/** sleeps at or above this length wait until aborted */
let blockAt = Infinity;
let alerts: AppEvents['alert'][] = [];
let states: ScanState[] = [];
let offs: (() => void)[] = [];

const opts = () => ({
  now: () => ++clock,
  random: () => 0.5,
  longPause: { every: 25, ms: [0, 0] as [number, number] },
  sleep: (ms: number, signal: AbortSignal) =>
    new Promise<void>((resolve, reject) => {
      if (signal.aborted) return reject(new DOMException('Aborted', 'AbortError'));
      sleeps.push(ms);
      if (ms >= blockAt) {
        signal.addEventListener('abort', () => reject(new DOMException('Aborted', 'AbortError')), { once: true });
        return;
      }
      clock += ms;
      setTimeout(resolve, 0);
    }),
});

const account = (id: string) => db.accounts.get(id) as Promise<Account>;
const ig = (kind: IgErrorKind) => new IgError(kind, kind);

beforeEach(async () => {
  setDb(new AppDB('test-' + Math.random()));
  await saveSettings({ pacing: { ...PACING_PRESETS.safe, scanDelayMs: [0, 0], profileDelaySec: [0, 0], profileDailyCap: 10_000 } });
  clock = new Date(2026, 5, 10, 9, 0, 0).getTime();
  sleeps = [];
  blockAt = Infinity;
  alerts = [];
  states = [];
  offs = [bus.on('alert', (a) => alerts.push(a)), bus.on('scan:state', (s) => states.push(s))];
  vi.mocked(needsDeepCheck).mockReset().mockImplementation(() => true);
});

afterEach(() => offs.forEach((off) => off()));

describe('scanner', () => {
  it('runs a full scan through every phase', async () => {
    const api = new FakeIg();
    vi.mocked(needsDeepCheck).mockImplementation((a) => a.followsMe && !a.iFollow);
    const done = vi.fn();
    offs.push(bus.on('scan:done', done));
    await new Scanner(api, opts()).start();

    const st = await getScanState();
    expect(Object.values(st.phases).map((p) => p.status)).toEqual(['done', 'done', 'done', 'done']);
    expect(st.lastFullScanAt).toBeDefined();
    expect(st.viewer).toMatchObject({ id: '1000', followers: 120 });
    expect(st.phases.followers.fetched).toBe(120);
    expect(api.calls.filter((c) => c.startsWith('followers'))).toEqual(['followers', 'followers:50', 'followers:100']);
    expect(done).toHaveBeenCalledTimes(1);

    expect(await db.accounts.count()).toBe(130);
    const a1 = await account('1');
    expect(a1).toMatchObject({ followsMe: true, iFollow: true, followerIndex: 0, followingIndex: 0 });
    expect(a1.engagement).toMatchObject({ likes: 3, comments: 0 });
    expect(a1.engagement.lastInteractionAt).toBe(3_000_000);
    expect((await account('2')).engagement).toMatchObject({ likes: 2, comments: 1, lastInteractionAt: 5_000_000 });
    expect((await account('3')).engagement).toMatchObject({ likes: 1, comments: 2 });
    expect((await account('4')).engagement.storyViews).toBe(1);
    expect((await account('9')).engagement.dmThread).toBe(true);
    expect(await account('999')).toBeUndefined();
    expect((await account('505')).followsMe).toBe(false);

    // deep check only for followers I don't follow back
    expect(st.phases.profiles.total).toBe(100);
    expect(st.profileQueue).toEqual([]);
    const a30 = await account('30');
    expect(a30.profile).toMatchObject({ posts: 0, followers: 30, following: 300 });
    expect((await account('31')).profile?.lastPostAt).toBe(31_000);
    expect(api.calls).not.toContain('lastPost:u30');
    expect(a30.profileCheckedAt).toBeDefined();
    expect((await account('7')).profile).toBeUndefined();
    expect((await account('1')).profileCheckedAt).toBeUndefined();
    expect((await account('77')).profileError).toBeUndefined();

    const ctx = vi.mocked(needsDeepCheck).mock.calls[0][2];
    expect(ctx).toMatchObject({ engagementScanned: true, postsChecked: 3 });
  });

  it('marks a profile that no longer exists as not_found', async () => {
    const api = new FakeIg();
    api.gone = new Set(['u21']);
    await new Scanner(api, opts()).start();
    const a = await account('21');
    expect(a.profileError).toBe('not_found');
    expect(a.profileCheckedAt).toBeDefined();
    expect(a.followsMe).toBe(true);
  });

  it('resumes the followers list from the saved cursor', async () => {
    const api = new FakeIg();
    const first = new Scanner(api, opts());
    api.onCall = (m, arg) => {
      if (m === 'followers' && arg === '100') first.pause();
    };
    await first.start(['followers', 'following']);

    let st = await getScanState();
    expect(st.phases.followers).toMatchObject({ status: 'paused', cursor: '100', fetched: 100 });
    expect(st.phases.following.status).toBe('idle');
    expect(first.running).toBe(false);
    expect(await db.accounts.count()).toBe(100);

    api.onCall = undefined;
    api.calls = [];
    await new Scanner(api, opts()).start(['followers', 'following']);
    expect(api.calls).toEqual(['followers:100', 'following']);
    st = await getScanState();
    expect(st.phases.followers).toMatchObject({ status: 'done', fetched: 120 });
    expect(st.phases.following.status).toBe('done');
    expect(await db.accounts.count()).toBe(130);
    expect((await account('120')).followerIndex).toBe(119);
  });

  it('marks people who left a list, only after a complete pass', async () => {
    const api = new FakeIg();
    await new Scanner(api, opts()).start(['followers', 'following']);

    // five followers leave and one account I followed is gone from my following
    api.followersList = api.followersList.filter((u) => !['3', '40', '41', '99', '120'].includes(u.id));
    api.followingList = api.followingList.filter((u) => u.id !== '505');

    // an interrupted pass marks nobody
    const s = new Scanner(api, opts());
    api.onCall = (m, arg) => {
      if (m === 'followers' && arg === '50') s.pause();
    };
    await s.start(['followers', 'following']);
    expect(await db.accounts.filter((a) => !!a.goneAt).count()).toBe(0);

    api.onCall = undefined;
    await new Scanner(api, opts()).start(['followers', 'following']);
    const gone = await db.accounts.filter((a) => !!a.goneAt).toArray();
    expect(gone.map((a) => a.id).sort()).toEqual(['120', '3', '40', '41', '505', '99']);
    expect(await account('40')).toMatchObject({ followsMe: false, followerIndex: undefined });
    expect(await account('3')).toMatchObject({ followsMe: false, iFollow: true });
    expect(await account('505')).toMatchObject({ iFollow: false, followsMe: false });
    expect((await account('4')).followsMe).toBe(true);

    // someone who comes back loses the gone mark
    api.followersList.push(user(40));
    await new Scanner(api, opts()).start(['followers']);
    expect(await account('40')).toMatchObject({ followsMe: true, goneAt: undefined });
  });

  it('does not mark anyone gone when the list came back far too short', async () => {
    const api = new FakeIg();
    await new Scanner(api, opts()).start(['followers']);
    api.followersList = api.followersList.slice(0, 50);
    api.followerCount = 120;
    await new Scanner(api, opts()).start(['followers']);
    expect(await db.accounts.filter((a) => !!a.goneAt).count()).toBe(0);
    expect(alerts.some((a) => a.title === 'List looked incomplete')).toBe(true);
  });

  it('pauses on a rate limit, backs off with doubling, then carries on', async () => {
    await saveSettings({ retryWaitMin: 15 });
    const api = new FakeIg();
    api.failures.followers = [ig('rate_limit')];
    let pausedState: ScanState | undefined;
    offs.push(bus.on('alert', () => (pausedState ??= structuredClone(states.at(-1)!))));
    const started = clock;
    await new Scanner(api, opts()).start(['followers']);

    expect(alerts[0]).toMatchObject({ level: 'warn', title: 'Instagram asked to slow down' });
    expect(pausedState!.phases.followers).toMatchObject({ status: 'paused', error: 'rate_limit' });
    expect(pausedState!.resumeAt! - started).toBeGreaterThanOrEqual(15 * MIN);
    expect(pausedState!.resumeAt! - started).toBeLessThan(15 * MIN + 1000);
    expect(sleeps.some((ms) => ms > 15 * MIN - 1000 && ms <= 15 * MIN)).toBe(true);

    const st = await getScanState();
    expect(st.phases.followers).toMatchObject({ status: 'done', fetched: 120 });
    expect(st.resumeAt).toBeUndefined();
    expect(await kvGet('scan:blockHits', -1)).toBe(0);

    // two in a row: 15 then 30 minutes
    sleeps = [];
    api.failures.followers = [ig('feedback_required'), ig('rate_limit')];
    await new Scanner(api, opts()).start(['followers']);
    const long = sleeps.filter((ms) => ms > MIN);
    expect(long).toHaveLength(2);
    expect(long[1]).toBeGreaterThan(long[0] * 1.9);
    expect(long[1]).toBeLessThanOrEqual(30 * MIN);
  });

  it('keeps the cooldown when paused during it', async () => {
    const api = new FakeIg();
    api.failures.followers = [undefined as never, ig('rate_limit')];
    blockAt = MIN;
    const s = new Scanner(api, opts());
    const run = s.start(['followers']);
    await vi.waitFor(() => expect(alerts).toHaveLength(1));
    expect(s.running).toBe(true);
    s.stop();
    await run;

    const st = await getScanState();
    expect(st.phases.followers).toMatchObject({ status: 'paused', cursor: '50', fetched: 50 });
    expect(st.resumeAt).toBeGreaterThan(clock);

    // the next start waits out what is left of the cooldown first
    blockAt = Infinity;
    sleeps = [];
    api.calls = [];
    await new Scanner(api, opts()).start(['followers']);
    expect(sleeps[0]).toBeGreaterThan(14 * MIN);
    expect(api.calls).toEqual(['followers:50', 'followers:100']);
  });

  it('can skip a cooldown, in the same tab', async () => {
    const api = new FakeIg();
    api.failures.followers = [ig('rate_limit')];
    blockAt = MIN;
    const s = new Scanner(api, opts());
    const run = s.start(['followers']);
    await vi.waitFor(() => expect(alerts).toHaveLength(1));
    expect((await getScanState()).phases.followers.errorDetail).toContain('rate_limit');
    s.resume();
    expect(s.running).toBe(true);
    await vi.waitFor(() => expect(sleeps.some((ms) => ms >= MIN)).toBe(true));
    await s.retryNow();
    await run;
    expect((await getScanState()).phases.followers).toMatchObject({ status: 'done', fetched: 120 });
  });

  it('resumes or retries after a reload, with a new scanner', async () => {
    for (const how of ['resume', 'retryNow'] as const) {
      const api = new FakeIg();
      api.failures.followers = [ig('rate_limit')];
      blockAt = MIN;
      alerts = [];
      const before = new Scanner(api, opts());
      const run = before.start(['followers']);
      await vi.waitFor(() => expect(alerts).toHaveLength(1));
      before.pause();
      await run;

      blockAt = how === 'resume' ? Infinity : MIN;
      api.calls = [];
      new Scanner(api, opts())[how]();
      await vi.waitFor(async () => expect((await getScanState()).phases.followers.status).toBe('done'));
      expect(api.calls.some((c) => c.startsWith('following'))).toBe(false);
    }
  });

  it('stops for a checkpoint and resumes from the cursor afterwards', async () => {
    const api = new FakeIg();
    api.failures.followers = [undefined as never, ig('checkpoint')];
    await new Scanner(api, opts()).start();
    let st = await getScanState();
    expect(st.phases.followers).toMatchObject({ status: 'error', error: 'checkpoint', cursor: '50' });
    expect(st.phases.following.status).toBe('idle');
    expect(alerts.at(-1)).toMatchObject({ level: 'error' });

    api.calls = [];
    await new Scanner(api, opts()).start(['followers']);
    expect(api.calls[0]).toBe('followers:50');
    st = await getScanState();
    expect(st.phases.followers.status).toBe('done');
  });

  it('retries a list page after an odd answer', async () => {
    const api = new FakeIg();
    api.failures.followers = [undefined as never, ig('unknown')];
    await new Scanner(api, opts()).start(['followers']);
    expect(api.calls.filter((c) => c === 'followers:50')).toHaveLength(2);
    expect((await getScanState()).phases.followers.status).toBe('done');
  });

  it('waits for local midnight once the daily profile cap is used up', async () => {
    await saveSettings({ pacing: { ...PACING_PRESETS.safe, scanDelayMs: [0, 0], profileDelaySec: [0, 0], profileDailyCap: 3 } });
    await upsertAccounts([10, 15, 20, 25, 30, 35, 40].map((n) => user(n)).map((u) => ({ ...u, followsMe: true })));
    const api = new FakeIg();
    const dayOne = clock;
    const capStates: ScanState[] = [];
    offs.push(bus.on('alert', (a) => a.title === 'Daily profile limit reached' && capStates.push(structuredClone(states.at(-1)!))));

    await new Scanner(api, opts()).start(['profiles']);

    expect(capStates).toHaveLength(2);
    expect(capStates[0].resumeAt).toBe(nextLocalMidnight(dayOne));
    expect(capStates[0].phases.profiles).toMatchObject({ status: 'paused', error: 'daily_cap', fetched: 3 });
    expect(capStates[1].resumeAt).toBe(nextLocalMidnight(capStates[0].resumeAt!));
    expect(api.calls.filter((c) => c.startsWith('profile:'))).toHaveLength(7);
    for (const id of ['10', '25', '40']) expect((await account(id)).profileCheckedAt).toBeDefined();
    const rec = await kvGet<{ day: string; count: number }>('scan:profileChecks', { day: '', count: 0 });
    expect(rec.count).toBe(1);
    expect((await getScanState()).phases.profiles.status).toBe('done');
  });

  it('can call off a list refresh started over a finished scan', async () => {
    const api = new FakeIg();
    await new Scanner(api, opts()).start();
    const before = await getScanState();
    const saved = await account('1');
    expect(before.phases.profiles.status).toBe('done');
    expect(canKeepPrevious(before)).toBe(false);

    const s = new Scanner(api, opts());
    let pages = 0;
    api.onCall = (m) => m === 'followers' && ++pages === 2 && s.pause();
    await s.start(['followers', 'following']);
    const mid = await getScanState();
    expect(mid.phases.followers).toMatchObject({ status: 'paused', fetched: 50 });
    expect(canKeepPrevious(mid)).toBe(true);
    // the same state as left by a version that kept no copy
    const { previous: _, ...legacy } = structuredClone(mid);

    expect(await s.keepPrevious()).toBe(true);
    expect((await getScanState()).phases).toEqual(before.phases);
    expect((await account('1')).profile).toEqual(saved.profile);

    await db.kv.put({ key: 'scan', value: legacy });
    expect(await new Scanner(api, opts()).keepPrevious()).toBe(true);
    const st = await getScanState();
    expect(st.phases.followers).toMatchObject({ status: 'done', fetched: api.followersList.length });
    expect(st.phases.following).toMatchObject({ status: 'done', fetched: api.followingList.length });
    expect(canKeepPrevious(st)).toBe(false);
  });

  it('never offers a previous scan when there is none, or once engagement was cleared', async () => {
    const st = await getScanState();
    st.phases.followers.status = 'paused';
    expect(canKeepPrevious(st)).toBe(false);
    const done = (phase: 'followers' | 'following' | 'engagement' | 'profiles') => ({ phase, status: 'done' as const, fetched: 1 });
    st.previous = { followers: done('followers'), following: done('following'), engagement: done('engagement'), profiles: done('profiles') };
    expect(canKeepPrevious(st)).toBe(true);
    st.phases.engagement.status = 'paused';
    expect(canKeepPrevious(st)).toBe(false);
  });

  it('goes on the same day when the daily limit is raised', async () => {
    const limit = (profileDailyCap: number) =>
      saveSettings({ pacing: { ...PACING_PRESETS.safe, scanDelayMs: [0, 0], profileDelaySec: [0, 0], profileDailyCap } });
    await limit(2);
    await upsertAccounts([10, 15, 20, 25].map((n) => user(n)).map((u) => ({ ...u, followsMe: true })));
    const api = new FakeIg();
    let s: Scanner;
    const forever = (ms: number, signal: AbortSignal) =>
      ms < 1000
        ? Promise.resolve()
        : new Promise<void>((_, no) => {
            signal.addEventListener('abort', () => no(new DOMException('Aborted', 'AbortError')), { once: true });
            // still over the limit, then raised
            void s
              .repace()
              .then(() => expect(signal.aborted).toBe(false))
              .then(() => limit(100))
              .then(() => s.repace());
          });
    s = new Scanner(api, { ...opts(), sleep: forever });
    await s.start(['profiles']);
    expect(api.calls.filter((c) => c.startsWith('profile:'))).toHaveLength(4);
    expect((await getScanState()).phases.profiles.status).toBe('done');
  });

  it('skips profiles checked in the last 14 days', async () => {
    const recent = clock - 3 * 86_400_000;
    const old = clock - 20 * 86_400_000;
    await upsertAccounts([
      { ...user(1), followsMe: true, profileCheckedAt: recent },
      { ...user(2), followsMe: true, profileCheckedAt: old },
      { ...user(3), followsMe: true },
    ]);
    const api = new FakeIg();
    await new Scanner(api, opts()).start(['profiles']);
    expect(api.calls.filter((c) => c.startsWith('profile:'))).toEqual(['profile:u2', 'profile:u3']);
  });

  it('goes on without the parts of the engagement scan Instagram has retired', async () => {
    const api = new FakeIg();
    const retired = (n: number) => Array.from({ length: n }, () => new IgError('unavailable', 'gone', 404));
    api.failures = { myMedia: retired(1), storyViewers: retired(1), dmThreads: retired(1) };
    await new Scanner(api, opts()).start();
    const st = await getScanState();
    expect(st.phases.engagement).toMatchObject({ status: 'done', fetched: 0, missed: ['likes and comments (404: gone)', 'story viewers (404: gone)', 'DM threads (404: gone)'] });
    expect(st.phases.profiles.status).toBe('done');
    // nobody is called "never engaged" when no post could be read
    expect(vi.mocked(needsDeepCheck).mock.calls[0][2]).toMatchObject({ engagementScanned: false });
  });

  it('reads comments when likes are refused, and says why likes are missing', async () => {
    const api = new FakeIg();
    api.failures = { likers: Array.from({ length: 3 }, () => new IgError('unavailable', 'Instagram no longer offers this', 404)) };
    await new Scanner(api, opts()).start(['followers', 'engagement']);
    const st = await getScanState();
    expect(st.phases.engagement.fetched).toBe(3);
    expect(st.phases.engagement.missed?.[0]).toMatch(/^likes \(404/);
    expect((await account('3')).engagement.comments).toBe(2);
  });

  it('keeps a record of each scan, and the deep check skips accounts on their way out', async () => {
    await upsertAccounts([10, 15, 20].map((n) => ({ ...user(n), followsMe: true })));
    await db.runs.put({ id: 'r1', createdAt: 1, type: 'remove_follower', isUndo: false, status: 'running', dryRun: false, total: 1, done: 0, failed: 0, skipped: 0 });
    await db.items.put({ id: 'r1:10', runId: 'r1', userId: '10', username: 'u10', type: 'remove_follower', status: 'pending', attempts: 0, seq: 0 });
    const api = new FakeIg();
    let removed = false;
    api.onCall = (m, arg) => {
      // removed while the deep check runs
      if (m === 'profile' && !removed) {
        removed = true;
        void upsertAccounts([{ id: '20', followsMe: false }]);
      }
      void arg;
    };
    await new Scanner(api, opts()).start(['profiles']);
    const asked = api.calls.filter((c) => c.startsWith('profile:'));
    expect(asked).toEqual(['profile:u15']);
    const hist = await scanHistory();
    expect(hist).toHaveLength(1);
    expect(hist[0]).toMatchObject({ phases: ['profiles'], profilesChecked: 2, profileScope: 'suspects' });

    await new Scanner(api, opts()).start(['profiles'], { profileScope: 'all' });
    expect((await scanHistory())[0]).toMatchObject({ profileScope: 'all' });
  });

  it('reads several profiles at once at the Max speed, and waits the set minutes after a limit', async () => {
    await saveSettings({ retryWaitMin: 1, pacing: { ...PACING_PRESETS.max, scanDelayMs: [0, 0] } });
    await upsertAccounts(range(1, 31).map((u) => ({ ...u, followsMe: true })));
    const api = new FakeIg();
    let open = 0;
    let most = 0;
    const slow = api.profile.bind(api);
    api.profile = async (id: string) => {
      most = Math.max(most, ++open);
      await new Promise((r) => setTimeout(r, 1));
      try {
        return await slow(id);
      } finally {
        open--;
      }
    };
    api.failures.profile = [undefined as never, undefined as never, ig('rate_limit')];
    await new Scanner(api, opts()).start(['profiles']);
    expect(most).toBe(6);
    // one minute, not the default half hour
    expect(sleeps.some((ms) => ms > 59_000 && ms <= 60_000)).toBe(true);
    const st = await getScanState();
    expect(st.phases.profiles).toMatchObject({ status: 'done' });
    expect(await db.accounts.filter((a) => !!a.profileCheckedAt).count()).toBeGreaterThanOrEqual(29);
  });

  it('marks nobody as gone when every profile comes back empty', async () => {
    const api = new FakeIg();
    api.gone = new Set(range(1, 121).map((u) => u.username));
    await new Scanner(api, opts()).start(['followers', 'profiles']);
    const st = await getScanState();
    expect(st.phases.profiles).toMatchObject({ status: 'error', fetched: 0 });
    expect(st.profileQueue).toHaveLength(120);
    expect(await db.accounts.filter((a) => !!a.profileError || !!a.profileCheckedAt).count()).toBe(0);

    api.gone = new Set();
    await new Scanner(api, opts()).start(['followers', 'profiles']);
    expect((await getScanState()).phases.profiles).toMatchObject({ status: 'done', fetched: 120 });
  });

  it('stops the deep check after a few odd answers in a row', async () => {
    const api = new FakeIg();
    api.failures = { profile: Array.from({ length: 3 }, () => new IgError('unavailable', 'gone', 404)) };
    await new Scanner(api, opts()).start(['followers', 'profiles']);
    const st = await getScanState();
    expect(st.phases.profiles).toMatchObject({ status: 'error', error: 'unavailable' });
    expect(st.profileQueue).toHaveLength(120);
  });

  it('resets engagement counters on a new engagement pass', async () => {
    const api = new FakeIg();
    await new Scanner(api, opts()).start(['followers', 'engagement']);
    await new Scanner(api, opts()).start(['engagement']);
    expect((await account('1')).engagement.likes).toBe(3);
    expect((await account('3')).engagement.comments).toBe(2);
  });

  it('resumes engagement without counting a post twice', async () => {
    const api = new FakeIg();
    await new Scanner(api, opts()).start(['followers']);
    const s = new Scanner(api, opts());
    api.onCall = (m, arg) => {
      if (m === 'comments' && arg === 'm2') s.pause();
    };
    await s.start(['engagement']);
    const mid = await getScanState();
    expect(mid.phases.engagement.status).toBe('paused');
    expect(mid.phases.engagement.fetched).toBe(1);

    api.onCall = undefined;
    await new Scanner(api, opts()).start(['engagement']);
    expect((await account('1')).engagement.likes).toBe(3);
    expect((await account('2')).engagement).toMatchObject({ likes: 2, comments: 1 });
  });

  it('paces list pages with the configured delay and a long break every 25 requests', async () => {
    await saveSettings({ pacing: { ...PACING_PRESETS.safe, scanDelayMs: [100, 300] } });
    const api = new FakeIg();
    api.followersList = range(1, 1501);
    await new Scanner(api, { ...opts(), longPause: { every: 25, ms: [30_000, 90_000] } }).start(['followers']);
    // viewer + 30 pages = 31 requests: 30 gaps, one long break
    expect(sleeps.filter((ms) => ms === 200)).toHaveLength(30);
    expect(sleeps.filter((ms) => ms === 60_000)).toHaveLength(1);
  });

  it('estimates the time left', () => {
    const pacing = { ...PACING_PRESETS.safe };
    const fresh: ScanState = {
      viewer: { id: '1', username: 'me', followers: 12_000, following: 900 },
      phases: {
        followers: { phase: 'followers', status: 'idle', fetched: 0 },
        following: { phase: 'following', status: 'idle', fetched: 0 },
        engagement: { phase: 'engagement', status: 'idle', fetched: 0 },
        profiles: { phase: 'profiles', status: 'idle', fetched: 0 },
      },
      profileQueue: [],
    };
    const eta = Scanner.eta(fresh, pacing, { now: clock });
    // 258 list pages at ~4.75 s plus breaks: roughly half an hour
    expect(eta).toBeGreaterThan(20 * MIN);
    expect(eta).toBeLessThan(60 * MIN);

    const done = structuredClone(fresh);
    for (const p of Object.values(done.phases)) p.status = 'done';
    expect(Scanner.eta(done, pacing, { now: clock })).toBe(0);

    const profiles = structuredClone(done);
    profiles.phases.profiles = { phase: 'profiles', status: 'running', fetched: 0, total: 3000 };
    profiles.profileQueue = Array.from({ length: 3000 }, (_, i) => String(i));
    expect(Scanner.eta(profiles, pacing, { now: clock, profilesCheckedToday: 1200 })).toBeGreaterThan(86_400_000);
  });
});
