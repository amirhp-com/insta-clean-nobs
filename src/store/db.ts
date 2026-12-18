import Dexie, { type Table } from 'dexie';
import type { Account, QueueItem, Run, ScanState, Settings } from '../types';
import { DEFAULT_SETTINGS, emptyScanState } from '../defaults';

interface KV {
  key: string;
  value: unknown;
}

export class AppDB extends Dexie {
  accounts!: Table<Account, string>;
  runs!: Table<Run, string>;
  items!: Table<QueueItem, string>;
  kv!: Table<KV, string>;

  constructor(name = 'insta-clean-nobs') {
    super(name);
    this.version(1).stores({
      accounts: 'id, username, followsMe, iFollow, kept, followerIndex',
      runs: 'id, createdAt, status',
      items: 'id, runId, userId, status, [runId+status], [runId+seq], doneAt, undoOf',
      kv: 'key',
    });
  }
}

/** The app's single database. Tests can swap it with setDb(new AppDB('test-x')). */
export let db = new AppDB();
export const setDb = (next: AppDB): void => {
  db = next;
};

export async function kvGet<T>(key: string, fallback: T): Promise<T> {
  const row = await db.kv.get(key);
  return row ? (row.value as T) : fallback;
}

export async function kvSet<T>(key: string, value: T): Promise<void> {
  await db.kv.put({ key, value });
}

const merge = <T extends object>(base: T, patch: Partial<T> | undefined): T => {
  const out: any = { ...base };
  for (const [k, v] of Object.entries(patch ?? {})) {
    out[k] = v && typeof v === 'object' && !Array.isArray(v) && base && typeof (base as any)[k] === 'object' && (base as any)[k] !== null
      ? merge((base as any)[k], v as any)
      : v;
  }
  return out;
};

export async function getSettings(): Promise<Settings> {
  return merge(DEFAULT_SETTINGS, await kvGet<Partial<Settings>>('settings', {}));
}

export async function saveSettings(patch: Partial<Settings>): Promise<Settings> {
  const next = merge(await getSettings(), patch);
  await kvSet('settings', next);
  return next;
}

export async function getScanState(): Promise<ScanState> {
  return merge(emptyScanState(), await kvGet<Partial<ScanState>>('scan', {}));
}

export async function saveScanState(state: ScanState): Promise<void> {
  await kvSet('scan', state);
}

/** Insert or update accounts, keeping fields the list doesn't carry (engagement, profile, kept, dates). */
export async function upsertAccounts(patches: (Partial<Account> & { id: string })[]): Promise<void> {
  if (!patches.length) return;
  await db.transaction('rw', db.accounts, async () => {
    const existing = await db.accounts.bulkGet(patches.map((p) => p.id));
    const t = Date.now();
    const rows = patches.map((p, i) => {
      const old = existing[i];
      const base: Account = old ?? {
        id: p.id,
        username: '',
        fullName: '',
        isPrivate: false,
        isVerified: false,
        picUrl: '',
        defaultPic: false,
        followsMe: false,
        iFollow: false,
        engagement: { likes: 0, comments: 0, storyViews: 0, dmThread: false },
        kept: false,
        firstSeenAt: t,
        lastSeenAt: t,
      };
      return { ...base, ...p, engagement: { ...base.engagement, ...(p.engagement ?? {}) } } as Account;
    });
    await db.accounts.bulkPut(rows);
  });
}

export const allAccounts = (): Promise<Account[]> => db.accounts.toArray();
