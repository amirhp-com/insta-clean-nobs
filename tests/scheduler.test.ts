import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { PACING_PRESETS } from '../src/defaults';
import { bus, type AppEvents } from '../src/events';
import { AppDB, db, kvGet, kvSet, saveSettings, setDb, upsertAccounts } from '../src/store/db';
import { exportJournal, itemsByStatus, listRuns, runSummary } from '../src/queue/journal';
import { DAY, HOUR, MINUTE, dayKey } from '../src/queue/pacer';
import {
  SILENT_BLOCK_REASON,
  Scheduler,
  estimateDuration,
  type Target,
  type WorkerState,
} from '../src/queue/scheduler';
import { IgError, type ActionType, type FriendshipStatus, type IgApi, type PacingSettings, type UserId } from '../src/types';

const START = new Date(2026, 0, 5, 10, 0).getTime();

interface Call {
  type: ActionType;
  userId: UserId;
  at: number;
}

/** a clock that only moves when the scheduler sleeps */
function fakeClock(start = START) {
  const c = {
    t: start,
    now: () => c.t,
    sleep: async (ms: number, signal?: AbortSignal) => {
      if (signal?.aborted) throw new DOMException('Aborted', 'AbortError');
      c.t += ms;
      await new Promise((r) => setTimeout(r, 0));
    },
  };
  return c;
}

/** seeded so every run picks the same "random" gaps */
const seeded = (seed = 7) => () => {
  seed = (seed * 16807) % 2147483647;
  return (seed - 1) / 2147483646;
};

type ActFn = (type: ActionType, userId: UserId, n: number) => Promise<void> | void;

function fakeApi(clock: { now: () => number }, act?: ActFn, friendship?: (id: UserId) => FriendshipStatus) {
  const calls: Call[] = [];
  const checks: UserId[] = [];
  const api = {
    act: async (type: ActionType, userId: UserId) => {
      calls.push({ type, userId, at: clock.now() });
      await act?.(type, userId, calls.length);
    },
    friendship: async (userId: UserId) => {
      checks.push(userId);
      return friendship?.(userId) ?? { following: false, followedBy: false, blocking: false, outgoingRequest: false };
    },
  } as unknown as IgApi;
  return { api, calls, checks };
}

const targets = (...ids: string[]): Target[] => ids.map((id) => ({ id, username: `user_${id}` }));

const pacing = (patch: Partial<PacingSettings> = {}): PacingSettings => ({
  ...PACING_PRESETS.safe,
  minDelaySec: 1,
  maxDelaySec: 2,
  batchSize: 100,
  batchPauseMin: 1,
  activeHours: null,
  verifyEvery: 1000,
  dailyCaps: { remove_follower: 1000, unfollow: 1000, block: 1000, follow: 1000, unblock: 1000 },
  ...patch,
});

let offs: (() => void)[] = [];
let schedulers: Scheduler[] = [];

function listen<K extends keyof AppEvents>(type: K): AppEvents[K][] {
  const seen: AppEvents[K][] = [];
  offs.push(bus.on(type, (p) => seen.push(p)));
  return seen;
}

function make(api: IgApi, clock = fakeClock(), sleep = clock.sleep) {
  const s = new Scheduler(api, { now: clock.now, sleep, random: seeded(), waitChunkMs: 2 * DAY, broadcast: false });
  schedulers.push(s);
  return s;
}

async function runToIdle(s: Scheduler): Promise<void> {
  await s.start();
  await s.whenIdle();
}

beforeEach(async () => {
  setDb(new AppDB('test-' + Math.random()));
  await saveSettings({ dryRun: false, pacing: pacing() });
});

afterEach(() => {
  for (const s of schedulers) s.dispose();
  for (const off of offs) off();
  schedulers = [];
  offs = [];
});

describe('createRun', () => {
  it('dedupes targets, keeps order and takes dryRun from settings', async () => {
    await saveSettings({ dryRun: true });
    const s = make(fakeApi(fakeClock()).api);
    const run = await s.createRun('unfollow', targets('a', 'b', 'a', 'c'));
    expect(run.status).toBe('queued');
    expect(run.dryRun).toBe(true);
    expect(run.total).toBe(3);
    const items = await s.items(run.id);
    expect(items.map((i) => [i.userId, i.seq, i.status])).toEqual([
      ['a', 0, 'pending'],
      ['b', 1, 'pending'],
      ['c', 2, 'pending'],
    ]);
    expect((await s.createRun('unfollow', targets('a'), { dryRun: false })).dryRun).toBe(false);
  });

  it('skips accounts already handled in an earlier run unless undone', async () => {
    const clock = fakeClock();
    const s = make(fakeApi(clock).api, clock);
    const first = await s.createRun('unfollow', targets('a', 'b'));
    await runToIdle(s);

    const again = await s.createRun('unfollow', targets('a', 'b', 'c'));
    expect(again.skipped).toBe(2);
    const items = await s.items(again.id);
    expect(items.map((i) => i.status)).toEqual(['skipped', 'skipped', 'pending']);
    expect(items[0].error).toMatch(/already done/i);

    const [a] = await s.items(first.id);
    await s.undo([a.id]);
    const third = await s.createRun('unfollow', targets('a', 'b'));
    expect((await s.items(third.id)).map((i) => i.status)).toEqual(['pending', 'skipped']);
  });
});

describe('Scheduler', () => {
  it('runs a full batch with paced gaps and updates the accounts', async () => {
    const clock = fakeClock();
    const { api, calls } = fakeApi(clock);
    await upsertAccounts(['a', 'b', 'c', 'd', 'e'].map((id) => ({ id, username: id, followsMe: true, iFollow: true })));
    const itemsSeen = listen('run:item');
    const done = listen('run:done');
    const s = make(api, clock);
    const run = await s.createRun('remove_follower', targets('a', 'b', 'c', 'd', 'e'));
    await runToIdle(s);

    expect(calls.map((c) => c.userId)).toEqual(['a', 'b', 'c', 'd', 'e']);
    for (let i = 1; i < calls.length; i++) {
      const gap = calls[i].at - calls[i - 1].at;
      expect(gap).toBeGreaterThanOrEqual(1000);
      expect(gap).toBeLessThanOrEqual(2000);
    }
    const final = await db.runs.get(run.id);
    expect(final).toMatchObject({ status: 'done', done: 5, failed: 0, skipped: 0 });
    expect(final!.startedAt).toBe(START);
    expect(final!.resumeAt).toBeUndefined();
    expect(itemsSeen).toHaveLength(5);
    expect(done).toHaveLength(1);
    const accounts = await db.accounts.toArray();
    expect(accounts.every((a) => !a.followsMe && a.iFollow)).toBe(true);
    expect(await kvGet(`daily:${dayKey(START)}`, {})).toEqual({ remove_follower: 5 });

    const sum = await runSummary(run.id);
    expect(sum!.counts.done).toBe(5);
    expect(sum!.durationMs).toBe(final!.finishedAt! - START);
    expect((await listRuns())[0].id).toBe(run.id);
    expect((await exportJournal('me')).items).toHaveLength(5);
  });

  it('takes a batch pause after batchSize actions', async () => {
    await saveSettings({ pacing: pacing({ batchSize: 2, batchPauseMin: 10 }) });
    const clock = fakeClock();
    const { api, calls } = fakeApi(clock);
    const s = make(api, clock);
    await s.createRun('unfollow', targets('a', 'b', 'c'));
    await runToIdle(s);
    const gap = calls[2].at - calls[1].at;
    expect(gap).toBeGreaterThanOrEqual(8 * MINUTE);
    expect(gap).toBeLessThanOrEqual(12 * MINUTE);
  });

  it('dry run makes no act() calls but still finishes the items', async () => {
    await saveSettings({ dryRun: true });
    await upsertAccounts([{ id: 'a', username: 'a', followsMe: true }]);
    const clock = fakeClock();
    const { api, calls, checks } = fakeApi(clock);
    const s = make(api, clock);
    const run = await s.createRun('remove_follower', targets('a', 'b'));
    await runToIdle(s);
    expect(calls).toHaveLength(0);
    expect(checks).toHaveLength(0);
    const items = await s.items(run.id);
    expect(items.every((i) => i.status === 'done' && i.verified === undefined)).toBe(true);
    expect((await db.accounts.get('a'))!.followsMe).toBe(true);
    expect(clock.t - START).toBeGreaterThanOrEqual(1000);
    expect(await kvGet(`daily:${dayKey(START)}`, {})).toEqual({ 'dry:remove_follower': 2 });
  });

  it('waits for the next day when the daily cap is reached', async () => {
    await saveSettings({ pacing: pacing({ dailyCaps: { ...pacing().dailyCaps, remove_follower: 2 } }) });
    const clock = fakeClock();
    const { api, calls } = fakeApi(clock);
    const alerts = listen('alert');
    const s = make(api, clock);
    const run = await s.createRun('remove_follower', targets('a', 'b', 'c', 'd', 'e'));
    await runToIdle(s);

    expect(calls.map((c) => dayKey(c.at))).toEqual(['2026-01-05', '2026-01-05', '2026-01-06', '2026-01-06', '2026-01-07']);
    const midnight = new Date(2026, 0, 6).getTime();
    expect(calls[2].at).toBeGreaterThanOrEqual(midnight + 5 * MINUTE);
    expect(calls[2].at).toBeLessThanOrEqual(midnight + 30 * MINUTE + 2000);
    expect(alerts.filter((a) => a.title === 'Daily limit reached' && a.level === 'info')).toHaveLength(2);
    expect((await db.runs.get(run.id))!.done).toBe(5);
  });

  it('takes no breaks when the break length is 0, and keeps the normal gap', async () => {
    await saveSettings({ pacing: pacing({ batchSize: 1, batchPauseMin: 0 }) });
    const clock = fakeClock();
    const { api, calls } = fakeApi(clock);
    const s = make(api, clock);
    await s.createRun('remove_follower', targets('a', 'b', 'c'));
    await runToIdle(s);
    const gaps = calls.slice(1).map((c, i) => c.at - calls[i].at);
    for (const g of gaps) expect(g).toBeGreaterThanOrEqual(1000);
    for (const g of gaps) expect(g).toBeLessThan(2100);
  });

  it('applies a new speed to the wait it is in, but never shortens a cooldown', async () => {
    const clock = fakeClock();
    const { api } = fakeApi(clock);
    const s = make(api, clock);
    const run = await s.createRun('remove_follower', targets('a', 'b'));
    const nextAt = async () => (await kvGet<{ nextAt?: number }>('scheduler', {})).nextAt;

    await kvSet('scheduler', { nextAt: clock.t + 3_600_000, hold: 'break' });
    await s.repace();
    expect(await nextAt()).toBeLessThanOrEqual(clock.t + 1.2 * MINUTE);

    const midnight = clock.t + 10 * 3_600_000;
    await kvSet(`daily:${dayKey(clock.t)}`, { remove_follower: 150 });
    await kvSet('scheduler', { nextAt: midnight, hold: 'cap' });
    await saveSettings({ pacing: pacing({ dailyCaps: { ...pacing().dailyCaps, remove_follower: 150 } }) });
    await s.repace();
    expect(await nextAt()).toBe(midnight);
    await saveSettings({ pacing: pacing() });
    await s.repace();
    expect(await nextAt()).toBeLessThanOrEqual(clock.t + 2000);

    await kvSet('scheduler', { nextAt: midnight });
    await s.repace();
    expect(await nextAt()).toBe(midnight);
    expect((await db.runs.get(run.id))!.done).toBe(0);
  });

  it('waits for the active hours window', async () => {
    await saveSettings({ pacing: pacing({ activeHours: { start: 9, end: 17 } }) });
    const clock = fakeClock(new Date(2026, 0, 5, 20, 0).getTime());
    const { api, calls } = fakeApi(clock);
    const alerts = listen('alert');
    const states = listen('run:state');
    const s = make(api, clock);
    await s.createRun('unfollow', targets('a', 'b'));
    await runToIdle(s);
    const nine = new Date(2026, 0, 6, 9, 0).getTime();
    expect(calls[0].at).toBe(nine);
    expect(calls[1].at - nine).toBeLessThan(3000);
    expect(alerts.some((a) => a.title === 'Outside active hours')).toBe(true);
    expect(states.some((r) => r.status === 'running' && r.resumeAt === nine)).toBe(true);
  });

  it('cools down after a rate limit, doubling per hit, then resumes on its own', async () => {
    const clock = fakeClock();
    const { api, calls } = fakeApi(clock, (_t, _u, n) => {
      if (n === 2 || n === 3) throw new IgError('rate_limit', 'Please wait a few minutes', 429);
    });
    const alerts = listen('alert');
    const states = listen('run:state');
    const s = make(api, clock);
    const run = await s.createRun('unfollow', targets('a', 'b', 'c'));
    await runToIdle(s);

    expect(calls.map((c) => c.userId)).toEqual(['a', 'b', 'b', 'b', 'c']);
    expect(calls[2].at - calls[1].at).toBeGreaterThanOrEqual(30 * MINUTE);
    expect(calls[2].at - calls[1].at).toBeLessThan(31 * MINUTE);
    expect(calls[3].at - calls[2].at).toBeGreaterThanOrEqual(60 * MINUTE);
    expect(calls[3].at - calls[2].at).toBeLessThan(61 * MINUTE);
    expect(alerts.filter((a) => a.level === 'warn')).toHaveLength(2);
    expect(states.some((r) => r.status === 'paused' && r.pauseReason?.startsWith('Instagram rate limit') && !!r.resumeAt)).toBe(true);
    const final = await db.runs.get(run.id);
    expect(final).toMatchObject({ status: 'done', done: 3, failed: 0 });
    expect((await s.items(run.id))[1].attempts).toBe(1);
    expect((await kvGet<WorkerState>('scheduler', {} as WorkerState)).rateHits).toBe(0);
  });

  it('pauses instead of failing everyone when Instagram stops taking the action', async () => {
    await saveSettings({ autoRetry: false });
    const clock = fakeClock();
    const { api, calls } = fakeApi(clock, () => {
      throw new IgError('unavailable', 'Instagram answered with a web page', 200);
    });
    const s = make(api, clock);
    const run = await s.createRun('remove_follower', targets('a', 'b', 'c'));
    await runToIdle(s);
    expect(await db.runs.get(run.id)).toMatchObject({ status: 'paused', failed: 0 });
    expect(calls).toHaveLength(1);
  });

  it('tries again on its own after a refusal, with the wait from the settings', async () => {
    await saveSettings({ autoRetry: true, retryWaitMin: 5 });
    const clock = fakeClock();
    const { api, calls } = fakeApi(clock, (_t, _u, n) => {
      if (n === 2) throw new IgError('feedback_required', "You can't use this feature at the moment", 200);
      if (n === 3) throw new IgError('unavailable', 'Instagram answered with a web page', 200);
    });
    const states = listen('run:state');
    const s = make(api, clock);
    const run = await s.createRun('remove_follower', targets('a', 'b', 'c'));
    await runToIdle(s);
    expect(await db.runs.get(run.id)).toMatchObject({ status: 'done', done: 3, failed: 0 });
    const paused = states.filter((r) => r.status === 'paused' && r.resumeAt);
    expect(paused.some((r) => /can't use this feature/.test(r.pauseReason ?? ''))).toBe(true);
    // 5 min, then 10 min for the second refusal in a row
    expect(calls[2].at - calls[1].at).toBeGreaterThanOrEqual(5 * MINUTE);
    expect(calls[3].at - calls[2].at).toBeGreaterThanOrEqual(10 * MINUTE);
  });

  it('gives a run paused by an older version a wait instead of leaving it', async () => {
    await saveSettings({ autoRetry: true, retryWaitMin: 5 });
    const clock = fakeClock();
    const { api } = fakeApi(clock);
    const s = make(api, clock);
    const run = await s.createRun('remove_follower', targets('a'));
    await db.runs.update(run.id, { status: 'paused', startedAt: clock.t, pauseReason: 'Instagram refused the action (it answered with a web page)' });
    const other = await s.createRun('unfollow', targets('b'));
    await db.runs.update(other.id, { status: 'paused', pauseReason: 'Paused from Telegram' });
    await runToIdle(s);
    expect((await db.runs.get(run.id))!.status).toBe('done');
    expect((await db.runs.get(other.id))!.status).toBe('paused');
  });

  it('pauses on a checkpoint and waits for the user', async () => {
    await saveSettings({ autoRetry: false });
    let blocked = true;
    const clock = fakeClock();
    const { api, calls } = fakeApi(clock, (_t, _u, n) => {
      if (blocked && n === 2) throw new IgError('checkpoint', 'challenge_required', 400);
    });
    const alerts = listen('alert');
    const s = make(api, clock);
    const run = await s.createRun('block', targets('a', 'b', 'c'));
    await runToIdle(s);

    let r = await db.runs.get(run.id);
    expect(r!.status).toBe('paused');
    expect(r!.resumeAt).toBeUndefined();
    expect(r!.pauseReason).toMatch(/security check/);
    expect(alerts.some((a) => a.level === 'error')).toBe(true);
    const items = await s.items(run.id);
    expect(items[1]).toMatchObject({ status: 'pending', attempts: 0 });
    expect(calls).toHaveLength(2);

    clock.t += 3 * DAY;
    await new Promise((res) => setTimeout(res, 20));
    expect(calls).toHaveLength(2);

    blocked = false;
    s.resume();
    await s.flush();
    await s.whenIdle();
    r = await db.runs.get(run.id);
    expect(r).toMatchObject({ status: 'done', done: 3 });
  });

  it('pauses when Instagram silently ignores actions', async () => {
    await saveSettings({ pacing: pacing({ verifyEvery: 3 }) });
    const clock = fakeClock();
    const { api, calls, checks } = fakeApi(clock, undefined, () => ({
      following: false,
      followedBy: true,
      blocking: false,
      outgoingRequest: false,
    }));
    const alerts = listen('alert');
    const states = listen('run:state');
    const s = make(api, clock);
    const run = await s.createRun('remove_follower', targets('a', 'b', 'c', 'd'));
    await runToIdle(s);

    expect(checks.sort()).toEqual(['a', 'b', 'c']);
    expect(states.some((r) => r.status === 'paused' && r.pauseReason === SILENT_BLOCK_REASON)).toBe(true);
    expect(alerts.some((a) => a.level === 'error' && /not sticking/.test(a.title))).toBe(true);
    expect(calls[3].at - calls[2].at).toBeGreaterThanOrEqual(12 * HOUR);
    const items = await s.items(run.id);
    expect(items.slice(0, 3).every((i) => i.verified === false)).toBe(true);
    expect(items[3].verified).toBeUndefined();
    expect(await runSummary(run.id).then((x) => x!.verified)).toEqual({ checked: 3, ok: 0, notStuck: 3 });
  });

  it('marks checked actions as verified when they stuck', async () => {
    await saveSettings({ pacing: pacing({ verifyEvery: 2 }) });
    const clock = fakeClock();
    const { api, checks } = fakeApi(clock);
    const s = make(api, clock);
    const run = await s.createRun('unfollow', targets('a', 'b'));
    await runToIdle(s);
    expect(checks).toHaveLength(2);
    expect((await s.items(run.id)).every((i) => i.verified === true)).toBe(true);
    expect((await db.runs.get(run.id))!.status).toBe('done');
  });

  it('continues after a reload where the previous tab left off', async () => {
    const clock = fakeClock();
    let hung!: () => void;
    const reachedThird = new Promise<void>((res) => (hung = res));
    const first = fakeApi(clock, (_t, _u, n) => {
      if (n === 3) {
        hung();
        return new Promise<void>(() => {});
      }
    });
    const a = make(first.api, clock);
    const run = await a.createRun('unfollow', targets('a', 'b', 'c', 'd', 'e'));
    await a.start();
    await reachedThird;
    a.dispose();

    let items = await a.items(run.id);
    expect(items.map((i) => i.status)).toEqual(['done', 'done', 'running', 'pending', 'pending']);

    const second = fakeApi(clock);
    const b = make(second.api, clock);
    await runToIdle(b);
    expect(second.calls.map((c) => c.userId)).toEqual(['c', 'd', 'e']);
    items = await b.items(run.id);
    expect(items.every((i) => i.status === 'done')).toBe(true);
    expect((await db.runs.get(run.id))!.done).toBe(5);
  });

  it('honours a cooldown saved before a reload', async () => {
    const clock = fakeClock();
    const first = fakeApi(clock, () => {
      throw new IgError('feedback_required', 'Try again later', 400);
    });
    // this tab never wakes up from its cooldown: it is "closed" while waiting
    const stuck = (_ms: number, signal?: AbortSignal) =>
      new Promise<void>((_res, rej) => signal?.addEventListener('abort', () => rej(new DOMException('Aborted', 'AbortError'))));
    const a = make(first.api, clock, stuck);
    const run = await a.createRun('follow', targets('a'));
    await a.start();
    while (!(await db.runs.get(run.id))?.resumeAt || (await db.runs.get(run.id))!.status !== 'paused') {
      await new Promise((r) => setTimeout(r, 5));
    }
    a.dispose();
    const until = (await db.runs.get(run.id))!.resumeAt!;
    expect(until - first.calls[0].at).toBe(30 * MINUTE);

    const second = fakeApi(clock);
    const b = make(second.api, clock);
    await runToIdle(b);
    expect(second.calls[0].at).toBeGreaterThanOrEqual(until);
    expect((await db.runs.get(run.id))!.status).toBe('done');
  });

  it('stop cancels the pending items', async () => {
    const clock = fakeClock();
    let s!: Scheduler;
    const { api, calls } = fakeApi(clock, async (_t, _u, n) => {
      if (n === 2) await s.stop();
    });
    const done = listen('run:done');
    s = make(api, clock);
    const run = await s.createRun('unfollow', targets('a', 'b', 'c', 'd', 'e'));
    await runToIdle(s);

    expect(calls).toHaveLength(2);
    const r = await db.runs.get(run.id);
    expect(r).toMatchObject({ status: 'stopped', done: 2 });
    expect((await itemsByStatus(run.id, 'cancelled')).map((i) => i.userId)).toEqual(['c', 'd', 'e']);
    expect(done.map((x) => x.status)).toEqual(['stopped']);
  });

  it('retryFailed re-queues failed items and re-opens the run', async () => {
    let broken = true;
    const clock = fakeClock();
    const { api } = fakeApi(clock, (_t, userId) => {
      if (broken && userId === 'b') throw new IgError('unknown', 'Something odd', 500);
    });
    const s = make(api, clock);
    const run = await s.createRun('unfollow', targets('a', 'b', 'c'));
    await runToIdle(s);
    expect(await db.runs.get(run.id)).toMatchObject({ status: 'done', done: 2, failed: 1 });
    expect((await s.items(run.id))[1]).toMatchObject({ status: 'failed', error: 'Something odd' });

    broken = false;
    expect(await s.retryFailed(run.id)).toBe(1);
    await s.whenIdle();
    expect(await db.runs.get(run.id)).toMatchObject({ status: 'done', done: 3, failed: 0 });
  });

  it('retries network errors up to three attempts and skips missing accounts', async () => {
    const clock = fakeClock();
    let bTries = 0;
    const { api } = fakeApi(clock, (_t, userId) => {
      if (userId === 'a' && bTries++ < 2) throw new IgError('network', 'offline');
      if (userId === 'b') throw new IgError('network', 'offline');
      if (userId === 'c') throw new IgError('not_found', 'gone', 404);
    }, (id) => {
      if (id === 'c') throw new IgError('not_found', 'gone', 404);
      return { following: false, followedBy: false, blocking: false, outgoingRequest: false };
    });
    const s = make(api, clock);
    const run = await s.createRun('unfollow', targets('a', 'b', 'c', 'd'));
    await runToIdle(s);
    const items = await s.items(run.id);
    expect(items.map((i) => [i.status, i.attempts])).toEqual([
      ['done', 3],
      ['failed', 3],
      ['skipped', 1],
      ['done', 1],
    ]);
    expect(await db.runs.get(run.id)).toMatchObject({ done: 2, failed: 1, skipped: 1 });
  });

  it('looks again after "not found": done already, a refusal, or really gone', async () => {
    const clock = fakeClock();
    let refuse = true;
    const { api } = fakeApi(
      clock,
      (_t, userId) => {
        if (userId === 'a' || userId === 'c' || (userId === 'b' && refuse)) throw new IgError('not_found', 'Not found', 404);
      },
      (id) => {
        if (id === 'c') throw new IgError('not_found', 'gone', 404);
        if (id === 'b' && refuse) {
          // still follows: Instagram refused; it takes it the next time
          refuse = false;
          return { following: false, followedBy: true, blocking: false, outgoingRequest: false };
        }
        return { following: false, followedBy: false, blocking: false, outgoingRequest: false };
      },
    );
    const states = listen('run:state');
    const s = make(api, clock);
    const run = await s.createRun('remove_follower', targets('a', 'b', 'c'));
    await runToIdle(s);
    expect(states.some((r) => r.status === 'paused' && /not found/.test(r.pauseReason ?? '') && !!r.resumeAt)).toBe(true);
    const items = await s.items(run.id);
    expect(items.map((i) => i.status)).toEqual(['done', 'done', 'skipped']);
    expect(items[0].error).toBe('Already done on Instagram');
    expect(await db.runs.get(run.id)).toMatchObject({ status: 'done', done: 2, skipped: 1 });
  });

  it('queues skipped items again, but not the ones another run handled', async () => {
    const clock = fakeClock();
    let gone = true;
    const { api } = fakeApi(
      clock,
      (_t, userId) => {
        if (userId === 'b' && gone) throw new IgError('not_found', 'Not found', 404);
      },
      (id) => {
        if (id === 'b' && gone) throw new IgError('not_found', 'gone', 404);
        return { following: false, followedBy: true, blocking: false, outgoingRequest: false };
      },
    );
    const s = make(api, clock);
    await s.createRun('remove_follower', targets('a'));
    await runToIdle(s);
    const run = await s.createRun('remove_follower', targets('a', 'b'));
    await s.whenIdle();
    expect((await s.items(run.id)).map((i) => i.status)).toEqual(['skipped', 'skipped']);
    gone = false;
    expect(await s.retrySkippedEverywhere()).toBe(1);
    await s.whenIdle();
    expect((await s.items(run.id)).map((i) => i.status)).toEqual(['skipped', 'done']);
  });

  it('undo creates reverse runs grouped by action', async () => {
    const clock = fakeClock();
    const { api, calls } = fakeApi(clock);
    const s = make(api, clock);
    const r1 = await s.createRun('remove_follower', targets('a', 'b'));
    const r2 = await s.createRun('unfollow', targets('c', 'a'));
    const r3 = await s.createRun('block', targets('d'));
    await runToIdle(s);
    const done = [...(await s.items(r1.id)), ...(await s.items(r2.id)), ...(await s.items(r3.id))];
    expect(done.every((i) => i.status === 'done')).toBe(true);

    const runs = await s.undoMany(done.map((i) => i.id));
    expect(runs.map((r) => [r.type, r.isUndo, r.total])).toEqual([
      ['follow', true, 3],
      ['unblock', true, 1],
    ]);
    const follow = await s.items(runs[0].id);
    expect(follow.map((i) => i.userId)).toEqual(['a', 'b', 'c']);
    expect(follow[0].undoOf).toBe(`${r1.id}:a`);
    const originals = await db.items.bulkGet(done.map((i) => i.id));
    expect(originals.every((i) => !!i!.undoneBy)).toBe(true);
    expect(originals.find((i) => i!.id === `${r2.id}:a`)!.undoneBy).toBe(follow[0].id);

    expect(await s.undo(done.map((i) => i.id))).toBeUndefined();

    calls.length = 0;
    await s.whenIdle();
    expect(calls.map((c) => `${c.type}:${c.userId}`)).toEqual(['follow:a', 'follow:b', 'follow:c', 'unblock:d']);
  });

  it('pause and resume from the outside', async () => {
    const clock = fakeClock();
    let s!: Scheduler;
    const { api, calls } = fakeApi(clock, async (_t, _u, n) => {
      if (n === 1) {
        s.pause('Lunch');
        await s.flush();
      }
    });
    s = make(api, clock);
    const run = await s.createRun('unfollow', targets('a', 'b'));
    await runToIdle(s);
    expect(calls).toHaveLength(1);
    expect(await db.runs.get(run.id)).toMatchObject({ status: 'paused', pauseReason: 'Lunch' });
    expect((await s.currentRun())!.id).toBe(run.id);
    s.resume();
    await s.flush();
    await s.whenIdle();
    expect(await db.runs.get(run.id)).toMatchObject({ status: 'done', done: 2 });
    expect(await s.currentRun()).toBeUndefined();
  });
});

describe('estimateDuration', () => {
  it('gives sane numbers for the safe preset', async () => {
    await saveSettings({ pacing: PACING_PRESETS.safe });
    const big = await estimateDuration(3000, 'remove_follower');
    expect(big / DAY).toBeGreaterThan(17);
    expect(big / DAY).toBeLessThan(23);
    const small = await estimateDuration(10, 'remove_follower');
    expect(small / MINUTE).toBeGreaterThan(10);
    expect(small / MINUTE).toBeLessThan(30);
  });
});
