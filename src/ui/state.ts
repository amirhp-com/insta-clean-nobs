// App state as signals. Data is loaded once into memory and refreshed from bus events, throttled.
import { computed, signal } from '@preact/signals';
import type { Account, IgApi, QueueItem, Run, ScanState, ScoreConfig, ScoreResult, Settings } from '../types';
import { DEFAULT_SETTINGS, emptyScanState } from '../defaults';
import { db, getScanState, getSettings, saveSettings } from '../store/db';
import { bus, type AlertLevel } from '../events';
import * as ghost from '../score/ghost';
import type { ScoreContext } from '../score/ghost';
import type { Scanner } from '../scan/scanner';
import type { Scheduler } from '../queue/scheduler';
import { friendlyError, isNotReady } from './model';

export interface Services {
  api: IgApi;
  scanner: Scanner;
  scheduler: Scheduler;
}

let services: Services | null = null;
export const svc = (): Services => {
  if (!services) throw new Error('services not ready');
  return services;
};
/** the scan loop is alive, also while it waits out a cooldown; false until the services are up */
export const scannerLive = (): boolean => services?.scanner.running ?? false;

export type Route = 'welcome' | 'review' | 'scan' | 'queue' | 'history' | 'settings' | 'about';

export const route = signal<Route>('review');
export const isOpen = signal(false);
export const settings = signal<Settings>(DEFAULT_SETTINGS);
export const settingsLoaded = signal(false);
export const scan = signal<ScanState>(emptyScanState());
export const accounts = signal<Account[]>([]);
export const accountsLoaded = signal(false);
export const runs = signal<Run[]>([]);
export const runsLoaded = signal(false);
/** recent items of all runs, newest first, fed by 'run:item' */
export const liveLog = signal<QueueItem[]>([]);
/** ticks every second while the overlay is open, for countdowns */
export const nowTick = signal(Date.now());
export const systemDark = signal(false);
/** run id shown in the history screen */
export const historyRun = signal<string | null>(null);

export const theme = computed<'dark' | 'light'>(() => {
  const t = settings.value.theme;
  return t === 'auto' ? (systemDark.value ? 'dark' : 'light') : t;
});

export const scanRunning = computed(() => Object.values(scan.value.phases).some((p) => p.status === 'running'));

export const activeRun = computed<Run | undefined>(() => {
  const list = runs.value;
  return list.find((r) => r.status === 'running') ?? list.find((r) => r.status === 'paused') ?? list.find((r) => r.status === 'queued');
});

export const busy = computed(() => scanRunning.value || activeRun.value?.status === 'running');

// Scores

type ScoreAllFn = (accounts: Account[], cfg: ScoreConfig, ctx: ScoreContext) => Map<string, ScoreResult>;

export function scoreMap(list: Account[], cfg: ScoreConfig, ctx: ScoreContext): Map<string, ScoreResult> {
  try {
    const all = (ghost as { scoreAll?: ScoreAllFn }).scoreAll;
    if (typeof all === 'function') return all(list, cfg, ctx);
    const out = new Map<string, ScoreResult>();
    for (const a of list) out.set(a.id, ghost.scoreAccount(a, cfg, ctx));
    return out;
  } catch (e) {
    if (!isNotReady(e)) console.error('[icn] scoring failed', e);
    return new Map();
  }
}

export const scores = computed(() => {
  const cfg = settings.value.scoring;
  const st = scan.value;
  return scoreMap(accounts.value, cfg, {
    now: Date.now(),
    engagementScanned: st.phases.engagement.status === 'done' && st.phases.engagement.fetched > 0,
    postsChecked: st.phases.engagement.fetched,
  });
});

// Toasts

export interface Toast {
  id: number;
  level: AlertLevel;
  title: string;
  body?: string;
}
export const toasts = signal<Toast[]>([]);
let toastId = 0;

export function toast(level: AlertLevel, title: string, body?: string): void {
  const id = ++toastId;
  toasts.value = [...toasts.value.slice(-3), { id, level, title, body }];
  setTimeout(() => dismissToast(id), level === 'error' ? 9000 : 5000);
}
export const dismissToast = (id: number): void => {
  toasts.value = toasts.value.filter((t) => t.id !== id);
};

/** Run an engine call; on failure show a toast instead of crashing. */
export async function attempt<T>(label: string, fn: () => Promise<T> | T): Promise<T | undefined> {
  try {
    return await fn();
  } catch (e) {
    toast(isNotReady(e) ? 'warn' : 'error', label, friendlyError(e));
    return undefined;
  }
}

// Loaders

const throttle = (fn: () => Promise<void>, ms: number): (() => void) => {
  let timer: ReturnType<typeof setTimeout> | null = null;
  let last = 0;
  let running = false;
  const run = async () => {
    timer = null;
    if (running) {
      timer = setTimeout(run, ms);
      return;
    }
    running = true;
    last = Date.now();
    try {
      await fn();
    } catch (e) {
      console.error('[icn] refresh failed', e);
    } finally {
      running = false;
    }
  };
  return () => {
    if (timer) return;
    timer = setTimeout(run, Math.max(0, ms - (Date.now() - last)));
  };
};

export async function loadAccounts(): Promise<void> {
  accounts.value = await db.accounts.toArray();
  accountsLoaded.value = true;
}

export async function loadRuns(): Promise<void> {
  runs.value = await db.runs.orderBy('createdAt').reverse().toArray();
  runsLoaded.value = true;
}

export const refreshAccounts = throttle(async () => {
  if (accountsLoaded.value) await loadAccounts();
}, 2000);
const refreshRuns = throttle(loadRuns, 800);

/** Patch one account in Dexie and in memory without a full reload. */
export async function patchAccount(id: string, patch: Partial<Account>): Promise<void> {
  accounts.value = accounts.value.map((a) => (a.id === id ? { ...a, ...patch } : a));
  try {
    await db.accounts.update(id, patch);
  } catch (e) {
    toast('error', 'Could not save', friendlyError(e));
  }
}

export async function updateSettings(patch: Partial<Settings>): Promise<void> {
  settings.value = { ...settings.value, ...patch };
  try {
    settings.value = await saveSettings(patch);
    if (patch.pacing) await Promise.all([svc().scheduler.repace(), svc().scanner.repace()]);
  } catch (e) {
    toast('error', 'Could not save settings', friendlyError(e));
  }
}

let dataRequested = false;
/** Load the heavy data the first time the overlay opens. */
export function ensureData(): void {
  if (dataRequested) return;
  dataRequested = true;
  loadAccounts().catch((e) => {
    accountsLoaded.value = true;
    toast('error', 'Could not read saved accounts', friendlyError(e));
  });
  loadRuns().catch(() => (runsLoaded.value = true));
}

export async function initState(s: Services): Promise<void> {
  services = s;
  const mq = window.matchMedia?.('(prefers-color-scheme: dark)');
  if (mq) {
    systemDark.value = mq.matches;
    mq.addEventListener?.('change', (e) => (systemDark.value = e.matches));
  }

  bus.on('scan:state', (st) => {
    scan.value = st;
    refreshAccounts();
  });
  bus.on('scan:done', (st) => {
    scan.value = st;
    refreshAccounts();
  });
  bus.on('accounts:changed', () => refreshAccounts());
  bus.on('run:state', () => refreshRuns());
  bus.on('run:done', () => {
    refreshRuns();
    refreshAccounts();
  });
  bus.on('run:item', ({ item }) => {
    liveLog.value = [item, ...liveLog.value.filter((x) => x.id !== item.id)].slice(0, 60);
    refreshRuns();
  });
  bus.on('alert', (a) => toast(a.level, a.title, a.body));

  try {
    settings.value = await getSettings();
  } catch (e) {
    console.error('[icn] settings', e);
  }
  settingsLoaded.value = true;
  if (!settings.value.acceptedRisk) route.value = 'welcome';
  try {
    scan.value = await getScanState();
  } catch {}
}
