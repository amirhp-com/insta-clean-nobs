import { bus, type AlertLevel } from '../events';
import { db, getSettings, kvGet, kvSet } from '../store/db';
import {
  IgError,
  type Account,
  type ActionType,
  type FriendshipStatus,
  type IgApi,
  type IgErrorKind,
  type ItemStatus,
  type PacingSettings,
  type QueueItem,
  type Run,
  type RunStatus,
} from '../types';
import { fmtDuration, rand, sleep as realSleep, uid } from '../util';
import { countByStatus, runItems } from './journal';
import { runAsLeader } from './leader';
import {
  actionDelayMs,
  batchPauseMs,
  capResumeAt,
  cooldownMs,
  MINUTE,
  dayKey,
  estimateBreakdown,
  networkBackoffMs,
  nextActiveTime,
  SILENT_BLOCK_COOLDOWN_MS,
  type DurationEstimate,
} from './pacer';

export interface Target {
  id: string;
  username: string;
  picUrl?: string;
}

export interface SchedulerOptions {
  now?: () => number;
  random?: () => number;
  sleep?: (ms: number, signal?: AbortSignal) => Promise<void>;
  /** longest single sleep before the loop re-reads settings and state (default 60 s) */
  waitChunkMs?: number;
  /** wake other tabs and relay run state to them (default true) */
  broadcast?: boolean;
}

/** worker bookkeeping that must survive a reload */
export interface WorkerState {
  /** no action before this time (gap, batch pause, backoff, cap or cooldown) */
  nextAt?: number;
  /** why nextAt is set when it comes from the speed settings; missing for backoffs and cooldowns */
  hold?: 'gap' | 'break' | 'cap';
  sinceBatch: number;
  sinceVerify: number;
  /** consecutive rate-limit hits, reset by a successful action */
  rateHits: number;
}

type Step = 'again' | 'idle';
type Message = { kind: 'wake' } | { kind: 'state'; run: Run };

const LOCK_NAME = 'icn-scheduler';
const STATE_KEY = 'scheduler';
const ACTIVE: RunStatus[] = ['queued', 'running', 'paused'];
const MAX_NETWORK_ATTEMPTS = 3;
const VERIFY_SAMPLE = 3;
const IDLE_POLL_MS = 30_000;

const isActive = (r: Run): boolean => ACTIVE.includes(r.status);
const byCreated = (a: Run, b: Run): number => a.createdAt - b.createdAt;
const counterKey = (type: ActionType, dryRun: boolean): string => (dryRun ? `dry:${type}` : type);

/** show when the next action is due; on a paused run resumeAt means "auto-resume", so leave it */
const showNext = (r: Run, at: number | undefined): void => {
  if (r.status === 'running' || r.status === 'queued') r.resumeAt = at;
};

const ACCOUNT_EFFECT: Record<ActionType, Partial<Account> | undefined> = {
  remove_follower: { followsMe: false },
  unfollow: { iFollow: false },
  block: { followsMe: false, iFollow: false },
  follow: { iFollow: true },
  unblock: undefined,
};

const PAUSE_REASON: Partial<Record<IgErrorKind, string>> = {
  rate_limit: 'Instagram rate limit',
  feedback_required: 'Instagram blocked the action (feedback required)',
  checkpoint: 'Instagram wants a security check',
  login_required: 'Logged out of Instagram',
  unavailable: 'Instagram refused the action (it answered with a web page)',
};

/** skips worth another try: not the ones another run already handled */
export const canRetrySkip = (i: QueueItem): boolean => i.status === 'skipped' && !/^Already (done in an earlier run|queued in another run)/.test(i.error ?? '');

export const SILENT_BLOCK_REASON = 'Instagram is silently ignoring actions';

/** action that undoes `type`, or undefined when it cannot be undone */
export const undoActionFor = (type: ActionType): ActionType | undefined =>
  ({ unfollow: 'follow', block: 'unblock', remove_follower: 'follow', follow: 'unfollow', unblock: 'block' } as const)[type];

/** did `type` take effect, judging by the friendship status read back from Instagram */
export const actionStuck = (type: ActionType, f: FriendshipStatus): boolean => {
  switch (type) {
    case 'remove_follower':
      return !f.followedBy;
    case 'unfollow':
      return !f.following;
    case 'block':
      return f.blocking;
    case 'follow':
      return f.following || f.outgoingRequest;
    case 'unblock':
      return !f.blocking;
  }
};

/** today's action counts, keyed by ActionType (dry runs under `dry:<type>`) */
export const dailyCounts = (t: number = Date.now()): Promise<Record<string, number>> =>
  kvGet<Record<string, number>>(`daily:${dayKey(t)}`, {});

const loadState = async (): Promise<WorkerState> => ({
  sinceBatch: 0,
  sinceVerify: 0,
  rateHits: 0,
  ...(await kvGet<Partial<WorkerState>>(STATE_KEY, {})),
});
const saveState = (s: WorkerState): Promise<void> => kvSet(STATE_KEY, s);

const clockTime = (t: number): string =>
  new Date(t).toLocaleTimeString(undefined, { hour: '2-digit', minute: '2-digit' });

/**
 * Executes runs one action at a time with random gaps, batch pauses, daily caps, active hours,
 * auto-pause on Instagram push-back, silent-block checks, dry-run, and resume after reload.
 * Only one tab drives it (Web Locks leader).
 */
export class Scheduler {
  private readonly now: () => number;
  private readonly random: () => number;
  private readonly sleep: (ms: number, signal?: AbortSignal) => Promise<void>;
  private readonly chunkMs: number;
  private readonly broadcast: boolean;

  private started = false;
  private disposed = false;
  private leader = false;
  private life?: AbortController;
  private waitCtrl = new AbortController();
  private kicked = false;
  private idleNow = false;
  private idleWaiters: (() => void)[] = [];
  private wakeIdle?: () => void;
  private ops: Promise<void> = Promise.resolve();
  private channel?: BroadcastChannel;
  private activeRunId?: string;
  private lastCreatedAt = 0;
  /** resolves when the worker loop has ended (false = never became leader) */
  loop?: Promise<boolean>;

  constructor(
    private readonly api: IgApi,
    opts: SchedulerOptions = {},
  ) {
    this.now = opts.now ?? Date.now;
    this.random = opts.random ?? Math.random;
    this.sleep = opts.sleep ?? realSleep;
    this.chunkMs = opts.waitChunkMs ?? 60_000;
    this.broadcast = opts.broadcast ?? true;
  }

  /** true while this tab runs the worker loop */
  get isLeader(): boolean {
    return this.leader;
  }

  /** create a run for the given accounts; it starts when the scheduler is running */
  async createRun(type: ActionType, targets: Target[], opts: { dryRun?: boolean } = {}): Promise<Run> {
    const dryRun = opts.dryRun ?? (await getSettings()).dryRun;
    const runId = uid();
    const seen = new Set<string>();
    const unique = targets.filter((t) => t?.id && !seen.has(t.id) && !!seen.add(t.id));
    const skip = await this.skipReasons(type, dryRun, unique.map((t) => t.id));
    const items: QueueItem[] = unique.map((t, seq) => {
      const reason = skip.get(t.id);
      const item: QueueItem = {
        id: `${runId}:${t.id}`,
        runId,
        userId: t.id,
        username: t.username,
        type,
        status: reason ? 'skipped' : 'pending',
        attempts: 0,
        seq,
      };
      if (t.picUrl) item.picUrl = t.picUrl;
      if (reason) item.error = reason;
      return item;
    });
    const run: Run = {
      id: runId,
      createdAt: this.stamp(),
      type,
      isUndo: false,
      status: 'queued',
      dryRun,
      total: items.length,
      done: 0,
      failed: 0,
      skipped: items.filter((i) => i.status === 'skipped').length,
    };
    await db.transaction('rw', db.runs, db.items, async () => {
      await db.runs.put(run);
      await db.items.bulkPut(items);
    });
    this.emitState(run);
    this.kick();
    return run;
  }

  /** queue undo items for the given done items (from any run) as a new undo run */
  async undo(itemIds: string[]): Promise<Run | undefined> {
    return (await this.undoMany(itemIds))[0];
  }

  /** like undo(), but returns every run created (one per resulting action type) */
  async undoMany(itemIds: string[]): Promise<Run[]> {
    const found = (await db.items.bulkGet([...new Set(itemIds)])).filter(
      (i): i is QueueItem => !!i && i.status === 'done' && !i.undoneBy && !!undoActionFor(i.type),
    );
    if (!found.length) return [];
    const srcRuns = await this.runMap(found.map((i) => i.runId));
    const groups = new Map<string, { type: ActionType; dryRun: boolean; items: QueueItem[] }>();
    for (const it of found) {
      const type = undoActionFor(it.type)!;
      const dryRun = srcRuns.get(it.runId)?.dryRun ?? false;
      const key = `${type}|${dryRun}`;
      if (!groups.has(key)) groups.set(key, { type, dryRun, items: [] });
      groups.get(key)!.items.push(it);
    }

    const out: Run[] = [];
    for (const g of groups.values()) {
      const runId = uid();
      const byUser = new Map<string, QueueItem>();
      const links: [string, string][] = [];
      for (const orig of g.items) {
        let item = byUser.get(orig.userId);
        if (!item) {
          item = {
            id: `${runId}:${orig.userId}`,
            runId,
            userId: orig.userId,
            username: orig.username,
            type: g.type,
            status: 'pending',
            attempts: 0,
            seq: byUser.size,
            undoOf: orig.id,
          };
          if (orig.picUrl) item.picUrl = orig.picUrl;
          byUser.set(orig.userId, item);
        }
        links.push([orig.id, item.id]);
      }
      const items = [...byUser.values()];
      const run: Run = {
        id: runId,
        createdAt: this.stamp(),
        type: g.type,
        isUndo: true,
        status: 'queued',
        dryRun: g.dryRun,
        total: items.length,
        done: 0,
        failed: 0,
        skipped: 0,
      };
      await db.transaction('rw', db.runs, db.items, async () => {
        await db.runs.put(run);
        await db.items.bulkPut(items);
        for (const [origId, undoId] of links) await db.items.update(origId, { undoneBy: undoId });
      });
      this.emitState(run);
      out.push(run);
    }
    this.kick();
    return out;
  }

  /** start the worker loop (acquire the leader lock) */
  async start(): Promise<void> {
    if (this.started) return;
    this.started = true;
    this.disposed = false;
    this.life = new AbortController();
    this.openChannel();
    this.loop = runAsLeader(LOCK_NAME, () => this.work(), this.life.signal).catch((e) => {
      console.error('[icn] scheduler stopped', e);
      return false;
    });
  }

  /** end the worker loop and release the leader lock; runs stay as they are in the store */
  dispose(): void {
    this.disposed = true;
    this.started = false;
    this.life?.abort();
    this.kick(false);
    this.channel?.close();
    this.channel = undefined;
    this.flushIdleWaiters();
  }

  pause(reason?: string): void {
    void this.op(async () => {
      const run = await this.currentRun();
      if (!run) return;
      const r = await this.patchRun(run.id, (r) => {
        if (!isActive(r)) return false;
        r.status = 'paused';
        r.pauseReason = reason ?? 'Paused';
        delete r.resumeAt;
      });
      if (r) this.alert('info', 'Run paused', r.pauseReason ?? 'Paused', r.id);
    });
  }

  /** resume the given run, or the oldest paused one */
  resume(runId?: string): void {
    void this.op(async () => {
      const run = runId
        ? await db.runs.get(runId)
        : (await db.runs.where('status').equals('paused').toArray()).sort(byCreated)[0];
      if (!run || run.status !== 'paused') return;
      const cooldownEnd = run.resumeAt;
      const r = await this.patchRun(run.id, (r) => {
        if (r.status !== 'paused') return false;
        r.status = r.startedAt ? 'running' : 'queued';
        delete r.pauseReason;
        delete r.resumeAt;
      });
      if (!r) return;
      const state = await loadState();
      if (cooldownEnd && state.nextAt === cooldownEnd) {
        delete state.nextAt;
        await saveState(state);
      }
      this.alert('info', 'Run resumed', `${r.total - r.done - r.failed - r.skipped} actions left.`, r.id);
    });
  }

  /** the speed settings changed: shorten a wait they caused. Cooldowns from Instagram stay as they are. */
  repace(): Promise<void> {
    return this.op(async () => {
      const state = await loadState();
      const t = this.now();
      if (!state.hold || !state.nextAt || state.nextAt <= t) return;
      const { pacing } = await getSettings();
      if (state.hold === 'cap') {
        const run = await this.currentRun();
        if (!run) return;
        const used = (await dailyCounts(t))[counterKey(run.type, run.dryRun)] ?? 0;
        if (used >= (pacing.dailyCaps[run.type] ?? Infinity)) return;
        state.hold = 'gap';
        state.nextAt = t + actionDelayMs(pacing, this.random);
      } else {
        const wait = state.hold === 'break' && pacing.batchPauseMin > 0 ? batchPauseMs(pacing, this.random) : actionDelayMs(pacing, this.random);
        state.nextAt = Math.min(state.nextAt, t + wait);
      }
      await saveState(state);
    });
  }

  /** stop the current run; pending items become 'cancelled' */
  async stop(runId?: string): Promise<void> {
    await this.op(async () => {
      const run = runId ? await db.runs.get(runId) : await this.currentRun();
      if (!run || !isActive(run)) return;
      await db.transaction('rw', db.items, () =>
        db.items.where('[runId+status]').equals([run.id, 'pending']).modify({ status: 'cancelled' }),
      );
      const r = await this.syncRun(run.id, (r) => {
        if (!isActive(r)) return false;
        r.status = 'stopped';
        r.finishedAt = this.now();
        delete r.resumeAt;
        delete r.pauseReason;
      });
      if (!r) return;
      bus.emit('run:done', r);
      this.alert('info', 'Run stopped', `${r.done} done before stopping.`, r.id);
    });
  }

  /** re-queue failed items of a run */
  async retryFailed(runId: string, opts: { skipped?: boolean } = {}): Promise<number> {
    let count = 0;
    await this.op(async () => {
      const statuses: ItemStatus[] = opts.skipped ? ['failed', 'skipped'] : ['failed'];
      count = await db.items
        .where('[runId+status]')
        .anyOf(statuses.map((s) => [runId, s]))
        .filter((i) => i.status === 'failed' || canRetrySkip(i))
        .modify((i) => {
          i.status = 'pending';
          i.attempts = 0;
          delete i.error;
          delete i.doneAt;
        });
      if (!count) return;
      await this.syncRun(runId, (r) => {
        if (r.status === 'done' || r.status === 'stopped') {
          r.status = r.startedAt ? 'running' : 'queued';
          delete r.finishedAt;
        }
      });
    });
    return count;
  }

  /** queue the skipped items of every real run again; returns how many */
  async retrySkippedEverywhere(): Promise<number> {
    let total = 0;
    const runs = (await db.runs.toArray()).filter((r) => !r.dryRun).sort(byCreated);
    for (const r of runs) {
      const n = await db.items.where('[runId+status]').equals([r.id, 'skipped']).filter(canRetrySkip).count();
      if (n) total += await this.retryFailed(r.id, { skipped: true });
    }
    return total;
  }

  /** the run being worked on, else the oldest running, paused or queued one */
  async currentRun(): Promise<Run | undefined> {
    const runs = (await db.runs.where('status').anyOf(ACTIVE).toArray()).sort(byCreated);
    return (
      runs.find((r) => r.id === this.activeRunId) ??
      runs.find((r) => r.status === 'running') ??
      runs.find((r) => r.status === 'paused') ??
      runs[0]
    );
  }

  async items(runId: string): Promise<QueueItem[]> {
    return runItems(runId);
  }

  /** resolves once the worker has nothing to do (all runs finished, paused or none) */
  whenIdle(): Promise<void> {
    if (this.idleNow || this.disposed) return Promise.resolve();
    return new Promise((resolve) => this.idleWaiters.push(resolve));
  }

  /** resolves after queued pause / resume / stop calls have been written */
  flush(): Promise<void> {
    return this.ops;
  }

  // ---- worker loop ----

  private async work(): Promise<void> {
    this.leader = true;
    try {
      await this.recover();
      while (!this.disposed) {
        this.kicked = false;
        this.waitCtrl = new AbortController();
        const signal = this.waitCtrl.signal;
        let next: Step;
        try {
          next = await this.step(signal);
        } catch (e) {
          if (this.disposed) break;
          if (signal.aborted || (e as Error)?.name === 'AbortError') next = 'again';
          else {
            console.error('[icn] scheduler step failed', e);
            next = 'idle';
          }
        }
        if (this.disposed) break;
        if (next === 'idle' && !this.kicked) await this.idle();
      }
    } finally {
      this.leader = false;
      this.activeRunId = undefined;
    }
  }

/** runs that Instagram paused before "try again on its own" existed (or was on) get a wait instead */
  private async retryStuckPauses(): Promise<void> {
    const settings = await getSettings();
    if (!settings.autoRetry) return;
    const reasons = Object.values(PAUSE_REASON);
    const stuck = (await db.runs.where('status').equals('paused').toArray()).filter(
      (r) => !r.resumeAt && !!r.pauseReason && reasons.some((x) => r.pauseReason!.startsWith(x)),
    );
    const at = this.now() + Math.max(1, settings.retryWaitMin) * MINUTE;
    for (const r of stuck) await this.patchRun(r.id, (x) => void (x.resumeAt = at));
  }

    /** after a reload: an item caught mid-call goes back to the queue */
  private async recover(): Promise<void> {
    await this.retryStuckPauses();
    const stuck = await db.items.where('status').equals('running').toArray();
    if (!stuck.length) return;
    const runs = await this.runMap(stuck.map((i) => i.runId));
    await db.items.bulkPut(
      stuck.map((i) => {
        const run = runs.get(i.runId);
        return { ...i, status: run && isActive(run) ? 'pending' : 'cancelled' } as QueueItem;
      }),
    );
    for (const id of runs.keys()) await this.syncRun(id);
  }

  private async step(signal: AbortSignal): Promise<Step> {
    const runs = (await db.runs.where('status').anyOf(ACTIVE).toArray()).sort(byCreated);
    const cooling = runs
      .filter((r) => r.status === 'paused' && r.resumeAt)
      .sort((a, b) => a.resumeAt! - b.resumeAt!)[0];
    if (cooling) {
      this.activeRunId = cooling.id;
      if (cooling.resumeAt! > this.now()) {
        await this.nap(cooling.resumeAt!, signal);
        return 'again';
      }
      const r = await this.patchRun(cooling.id, (r) => {
        if (r.status !== 'paused' || !r.resumeAt) return false;
        r.status = r.startedAt ? 'running' : 'queued';
        delete r.pauseReason;
        delete r.resumeAt;
      });
      if (r) this.alert('info', 'Run resumed', 'The cooldown is over, continuing.', r.id);
      return 'again';
    }
    const run = runs.find((r) => r.status === 'queued' || r.status === 'running');
    this.activeRunId = run?.id;
    if (!run) return 'idle';
    return this.advance(run, signal);
  }

  private async advance(run: Run, signal: AbortSignal): Promise<Step> {
    const item = await this.nextPending(run.id);
    if (!item) {
      await this.finish(run.id);
      return 'again';
    }
    if (run.status === 'queued') {
      const started = await this.patchRun(run.id, (r) => {
        if (r.status !== 'queued') return false;
        r.status = 'running';
        r.startedAt ??= this.now();
      });
      if (!started) return 'again';
      run = started;
    }

    const { pacing } = await getSettings();
    const state = await loadState();
    const t = this.now();

    // a gap, batch pause, backoff or cap wait set earlier (possibly before a reload)
    if (state.nextAt && state.nextAt > t) {
      if (run.resumeAt !== state.nextAt) await this.patchRun(run.id, (r) => showNext(r, state.nextAt));
      await this.nap(state.nextAt, signal);
      return 'again';
    }

    const open = nextActiveTime(t, pacing.activeHours);
    if (open > t) {
      if (run.resumeAt !== open) {
        await this.patchRun(run.id, (r) => showNext(r, open));
        this.alert('info', 'Outside active hours', `Waiting until ${clockTime(open)}.`, run.id);
      }
      await this.nap(open, signal);
      return 'again';
    }

    const cap = pacing.dailyCaps[run.type] ?? Infinity;
    const used = (await dailyCounts(t))[counterKey(run.type, run.dryRun)] ?? 0;
    if (used >= cap) {
      const at = capResumeAt(t, this.random);
      state.nextAt = at;
      state.hold = 'cap';
      await saveState(state);
      await this.patchRun(run.id, (r) => showNext(r, at));
      this.alert('info', 'Daily limit reached', `${used} done today. Continuing after midnight (${clockTime(at)}).`, run.id);
      await this.nap(at, signal);
      return 'again';
    }

    return this.execute(run.id, item.id, pacing, signal);
  }

  private async execute(runId: string, itemId: string, pacing: PacingSettings, signal: AbortSignal): Promise<Step> {
    // check and claim in one transaction so a pause or stop can't slip in between
    const claimed = await db.transaction('rw', db.runs, db.items, async () => {
      const run = await db.runs.get(runId);
      const item = await db.items.get(itemId);
      if (!run || run.status !== 'running' || !item || item.status !== 'pending') return undefined;
      item.status = 'running';
      item.attempts += 1;
      await db.items.put(item);
      return { run, item };
    });
    if (!claimed) return 'again';
    const { run, item } = claimed;
    try {
      if (!run.dryRun) await this.api.act(run.type, item.userId);
    } catch (e) {
      await this.failed(run, item, pacing, e);
      return 'again';
    }
    await this.succeeded(run, item, pacing, signal);
    return 'again';
  }

  /** after a "not found": gone for real, already done, or a refusal */
  private async lookAgain(item: QueueItem): Promise<'gone' | 'done' | 'refused'> {
    try {
      const f = await this.api.friendship(item.userId);
      return actionStuck(item.type, f) ? 'done' : 'refused';
    } catch (e) {
      return e instanceof IgError && e.kind === 'not_found' ? 'gone' : 'refused';
    }
  }

  private async succeeded(run: Run, item: QueueItem, pacing: PacingSettings, signal: AbortSignal, note?: string): Promise<void> {
    const t = this.now();
    const done: QueueItem = { ...item, status: 'done', doneAt: t };
    delete done.error;
    if (note) done.error = note;
    await db.items.put(done);
    if (!run.dryRun) await this.applyToAccount(run.type, item.userId);
    await this.bumpDaily(t, counterKey(run.type, run.dryRun));

    const state = await loadState();
    state.rateHits = 0;
    state.sinceBatch += 1;
    if (!run.dryRun) state.sinceVerify += 1;
    let gap: number;
    const full = state.sinceBatch >= Math.max(1, pacing.batchSize);
    if (full) state.sinceBatch = 0;
    // a break of 0 minutes means no breaks, the normal gap still applies
    if (full && pacing.batchPauseMin > 0) {
      state.hold = 'break';
      gap = batchPauseMs(pacing, this.random);
    } else {
      state.hold = 'gap';
      gap = actionDelayMs(pacing, this.random);
    }
    state.nextAt = t + gap;
    await saveState(state);

    const updated = await this.syncRun(run.id, (r) => showNext(r, state.nextAt));
    bus.emit('run:item', { run: updated ?? run, item: done });

    if (!run.dryRun && pacing.verifyEvery > 0 && state.sinceVerify >= pacing.verifyEvery) {
      await this.verify(run.id, signal);
    }
  }

  private async failed(run: Run, item: QueueItem, pacing: PacingSettings, e: unknown): Promise<void> {
    const kind: IgErrorKind = e instanceof IgError ? e.kind : 'unknown';
    const message = e instanceof Error ? e.message : String(e);
    const t = this.now();
    const next: QueueItem = { ...item, error: message };

    if (PAUSE_REASON[kind]) {
      // not the item's fault: give the attempt back and keep it for later
      next.status = 'pending';
      next.attempts = Math.max(0, item.attempts - 1);
      await this.putRequeued(next);
      await this.block(run.id, kind, message);
      bus.emit('run:item', { run: (await db.runs.get(run.id)) ?? run, item: next });
      return;
    }

    const state = await loadState();
    let gap = actionDelayMs(pacing, this.random);
    if (kind === 'not_found') {
      // Instagram also says "not found" when it refuses: ask how things stand before writing anyone off
      const check = await this.lookAgain(item);
      if (check === 'done') {
        await this.succeeded(run, { ...item, error: undefined }, pacing, new AbortController().signal, 'Already done on Instagram');
        return;
      }
      if (check === 'refused') {
        next.status = 'pending';
        next.attempts = Math.max(0, item.attempts - 1);
        await this.putRequeued(next);
        await this.block(run.id, 'feedback_required', 'Instagram answered "not found" for an account that is there');
        bus.emit('run:item', { run: (await db.runs.get(run.id)) ?? run, item: next });
        return;
      }
      next.status = 'skipped';
      next.error = 'Account not found or deactivated';
      next.doneAt = t;
    } else if (kind === 'network' && item.attempts < MAX_NETWORK_ATTEMPTS) {
      next.status = 'pending';
      gap = networkBackoffMs(item.attempts, this.random);
    } else {
      next.status = 'failed';
      next.doneAt = t;
    }
    if (next.status === 'pending') await this.putRequeued(next);
    else await db.items.put(next);
    state.nextAt = Math.max(state.nextAt ?? 0, t + gap);
    if (next.status === 'pending') delete state.hold;
    else state.hold = 'gap';
    await saveState(state);
    const updated = await this.syncRun(run.id, (r) => showNext(r, state.nextAt));
    bus.emit('run:item', { run: updated ?? run, item: next });
  }

  /** an item going back to pending is cancelled instead if the run was stopped meanwhile */
  private async putRequeued(item: QueueItem): Promise<void> {
    const run = await db.runs.get(item.runId);
    if (!run || !isActive(run)) item.status = 'cancelled';
    await db.items.put(item);
  }

  /** Instagram pushed back: cooldown with auto-resume, or wait for the user */
  private async block(runId: string, kind: IgErrorKind, message: string): Promise<void> {
    const base = PAUSE_REASON[kind] ?? message;
    // keep what Instagram said, it tells a block from a logout
    const reason = message && message !== base && !base.includes(message) ? `${base}: ${message}` : base;
    const settings = await getSettings();
    const needsYou = kind === 'checkpoint' || kind === 'login_required';
    if (kind === 'rate_limit' || kind === 'feedback_required' || (settings.autoRetry && kind === 'unavailable') || (settings.autoRetry && needsYou)) {
      const state = await loadState();
      state.rateHits += 1;
      // a security check or a logout needs you; trying again now and then costs little
      const cd = cooldownMs(state.rateHits, Math.max(needsYou ? 60 : 1, settings.retryWaitMin) * MINUTE);
      const at = this.now() + cd;
      state.nextAt = Math.max(state.nextAt ?? 0, at);
      delete state.hold;
      await saveState(state);
      await this.syncRun(runId, (r) => {
        // a run the user paused stays paused; the cooldown still holds through nextAt
        if (!isActive(r) || (r.status === 'paused' && !r.resumeAt)) return;
        r.status = 'paused';
        r.pauseReason = reason;
        r.resumeAt = at;
      });
      this.alert(
        needsYou ? 'error' : 'warn',
        needsYou ? 'Paused: needs you' : 'Paused: Instagram is limiting actions',
        needsYou
          ? `${reason}. Open Instagram and sort it out. The app tries again in ${fmtDuration(cd)}, or press Resume.`
          : `${reason}. Waiting ${fmtDuration(cd)}, then trying again on its own.`,
        runId,
      );
      return;
    }
    await this.syncRun(runId, (r) => {
      if (!isActive(r)) return;
      r.status = 'paused';
      r.pauseReason = reason;
      delete r.resumeAt;
    });
    this.alert('error', 'Paused: needs you', `${reason}. Open Instagram, sort it out, then press Resume.`, runId);
  }

  /** re-read the friendship of a few recent actions to catch Instagram quietly dropping them */
  private async verify(runId: string, signal: AbortSignal): Promise<void> {
    const state = await loadState();
    state.sinceVerify = 0;
    await saveState(state);

    const done = await db.items.where('[runId+status]').equals([runId, 'done']).toArray();
    const sample = done
      .filter((i) => i.verified === undefined && !i.undoneBy)
      .sort((a, b) => (b.doneAt ?? 0) - (a.doneAt ?? 0))
      .slice(0, VERIFY_SAMPLE);
    let notStuck = 0;
    for (const [n, it] of sample.entries()) {
      if (n > 0) await this.sleep(Math.round(rand(2, 6, this.random) * 1000), signal);
      let f: FriendshipStatus;
      try {
        f = await this.api.friendship(it.userId);
      } catch (e) {
        if (e instanceof IgError && PAUSE_REASON[e.kind]) {
          await this.block(runId, e.kind, e.message);
          return;
        }
        continue;
      }
      const ok = actionStuck(it.type, f);
      await db.items.update(it.id, { verified: ok });
      if (!ok) notStuck++;
    }
    if (notStuck < 2) return;

    const at = this.now() + SILENT_BLOCK_COOLDOWN_MS;
    const s = await loadState();
    s.nextAt = Math.max(s.nextAt ?? 0, at);
    delete s.hold;
    await saveState(s);
    await this.syncRun(runId, (r) => {
      if (!isActive(r) || (r.status === 'paused' && !r.resumeAt)) return;
      r.status = 'paused';
      r.pauseReason = SILENT_BLOCK_REASON;
      r.resumeAt = at;
    });
    this.alert(
      'error',
      'Paused: actions are not sticking',
      `${notStuck} of ${sample.length} checked accounts were unchanged on Instagram. Waiting ${fmtDuration(SILENT_BLOCK_COOLDOWN_MS)} before trying again.`,
      runId,
    );
  }

  private async finish(runId: string): Promise<void> {
    const r = await this.syncRun(runId, (r) => {
      if (r.status !== 'running' && r.status !== 'queued') return false;
      r.status = 'done';
      r.finishedAt = this.now();
      r.startedAt ??= r.finishedAt;
      delete r.resumeAt;
      delete r.pauseReason;
    });
    if (!r) return;
    bus.emit('run:done', r);
    const what = r.dryRun ? 'Dry run finished' : 'Run finished';
    this.alert('success', what, `${r.done} done, ${r.failed} failed, ${r.skipped} skipped.`, r.id);
  }

  // ---- helpers ----

  private async skipReasons(type: ActionType, dryRun: boolean, ids: string[]): Promise<Map<string, string>> {
    const out = new Map<string, string>();
    if (!ids.length) return out;
    const reverse = undoActionFor(type);
    const prior = (await db.items.where('userId').anyOf(ids).toArray()).filter(
      (i) => i.type === type || i.type === reverse,
    );
    if (!prior.length) return out;
    const runs = await this.runMap(prior.map((i) => i.runId));
    const real = (i: QueueItem): boolean => runs.get(i.runId)?.dryRun === false;
    // newest real "reverse" action per user, to tell whether an older action still holds
    const reversedAt = new Map<string, number>();
    for (const i of prior) {
      if (i.type === reverse && i.type !== type && i.status === 'done' && real(i)) {
        reversedAt.set(i.userId, Math.max(reversedAt.get(i.userId) ?? 0, i.doneAt ?? 0));
      }
    }
    for (const i of prior) {
      if (i.type !== type) continue;
      const run = runs.get(i.runId);
      if (!run) continue;
      if (i.status === 'done' && !i.undoneBy && real(i) && (i.doneAt ?? 0) >= (reversedAt.get(i.userId) ?? 0)) {
        out.set(i.userId, 'Already done in an earlier run');
      } else if ((i.status === 'pending' || i.status === 'running') && isActive(run) && run.dryRun === dryRun) {
        if (!out.has(i.userId)) out.set(i.userId, 'Already queued in another run');
      }
    }
    return out;
  }

  private async runMap(ids: string[]): Promise<Map<string, Run>> {
    const runs = await db.runs.bulkGet([...new Set(ids)]);
    return new Map(runs.filter((r): r is Run => !!r).map((r) => [r.id, r]));
  }

  private async nextPending(runId: string): Promise<QueueItem | undefined> {
    const list = await db.items.where('[runId+status]').equals([runId, 'pending']).toArray();
    let best: QueueItem | undefined;
    for (const i of list) if (!best || i.seq < best.seq) best = i;
    return best;
  }

  private async applyToAccount(type: ActionType, userId: string): Promise<void> {
    const patch = ACCOUNT_EFFECT[type];
    if (!patch) return;
    if (await db.accounts.update(userId, patch)) bus.emit('accounts:changed', { count: 1 });
  }

  private async bumpDaily(t: number, key: string): Promise<void> {
    const k = `daily:${dayKey(t)}`;
    const counts = await kvGet<Record<string, number>>(k, {});
    counts[key] = (counts[key] ?? 0) + 1;
    await kvSet(k, counts);
  }

  /** read-modify-write a run; `fn` returning false skips the write */
  private async patchRun(id: string, fn: (r: Run) => void | false): Promise<Run | undefined> {
    let out: Run | undefined;
    await db.transaction('rw', db.runs, async () => {
      const r = await db.runs.get(id);
      if (!r || fn(r) === false) return;
      await db.runs.put(r);
      out = r;
    });
    if (out) this.emitState(out);
    return out;
  }

  /** patchRun that also recounts done / failed / skipped from the items */
  private async syncRun(id: string, fn?: (r: Run) => void | false): Promise<Run | undefined> {
    const c = await countByStatus(id);
    let changed = false;
    const r = await this.patchRun(id, (r) => {
      changed = r.done !== c.done || r.failed !== c.failed || r.skipped !== c.skipped;
      r.done = c.done;
      r.failed = c.failed;
      r.skipped = c.skipped;
      const res = fn?.(r);
      if (res === false && !changed) return false;
    });
    return r;
  }

  /** sleep toward `until`, in chunks so settings and state are re-read on long waits */
  private async nap(until: number, signal: AbortSignal): Promise<void> {
    const ms = Math.min(until - this.now(), this.chunkMs);
    if (ms > 0) await this.sleep(ms, signal);
  }

  private stamp(): number {
    this.lastCreatedAt = Math.max(this.now(), this.lastCreatedAt + 1);
    return this.lastCreatedAt;
  }

  private op(fn: () => Promise<void>): Promise<void> {
    const p = this.ops.then(fn).then(
      () => this.kick(),
      (e) => console.error('[icn] scheduler command failed', e),
    );
    this.ops = p;
    return p;
  }

  private kick(broadcast = true): void {
    this.kicked = true;
    this.idleNow = false;
    this.waitCtrl.abort();
    this.wakeIdle?.();
    if (broadcast) this.post({ kind: 'wake' });
  }

  private idle(): Promise<void> {
    this.idleNow = true;
    this.flushIdleWaiters();
    return new Promise((resolve) => {
      const done = (): void => {
        clearTimeout(timer);
        this.wakeIdle = undefined;
        resolve();
      };
      // other tabs may add runs without a broadcast reaching us; look again now and then
      const timer = setTimeout(done, IDLE_POLL_MS);
      this.wakeIdle = done;
    });
  }

  private flushIdleWaiters(): void {
    for (const fn of this.idleWaiters.splice(0)) fn();
  }

  private alert(level: AlertLevel, title: string, body: string, runId?: string): void {
    bus.emit('alert', { level, title, body, runId });
  }

  private emitState(run: Run): void {
    bus.emit('run:state', run);
    this.post({ kind: 'state', run });
  }

  private openChannel(): void {
    if (!this.broadcast || this.channel || typeof BroadcastChannel === 'undefined') return;
    try {
      this.channel = new BroadcastChannel(LOCK_NAME);
      this.channel.onmessage = (e: MessageEvent<Message>) => {
        if (e.data?.kind === 'wake') this.kick(false);
        else if (e.data?.kind === 'state') bus.emit('run:state', e.data.run);
      };
    } catch {
      this.channel = undefined;
    }
  }

  private post(msg: Message): void {
    try {
      this.channel?.postMessage(msg);
    } catch {
      // closed channel or a value that can't be cloned: other tabs just poll
    }
  }
}

/** estimated wall-clock time to finish `count` actions with the current pacing (ms) */
export async function estimateDuration(count: number, type: ActionType): Promise<number> {
  return (await estimate(count, type)).totalMs;
}

/** the numbers behind estimateDuration, for the confirm dialog */
export async function estimate(count: number, type: ActionType): Promise<DurationEstimate> {
  const { pacing } = await getSettings();
  return estimateBreakdown(count, type, pacing);
}
