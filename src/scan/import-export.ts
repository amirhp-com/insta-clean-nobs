import { unzipSync } from 'fflate';
import type { Account, JournalExport, QueueItem, Run, ScanState, Settings } from '../types';
import { db, getScanState, getSettings, kvSet, saveSettings, upsertAccounts } from '../store/db';

export interface MetaImportResult {
  followers: number;
  following: number;
  /** how many of them matched accounts we already have */
  matched: number;
}

export const BACKUP_VERSION = 1;

export interface BackupFile {
  app: 'insta-clean-nobs';
  kind: 'backup';
  version: number;
  exportedAt: number;
  accounts: Account[];
  settings: Settings;
  scan: ScanState;
  runs: Run[];
  items: QueueItem[];
}

async function readBytes(f: Blob): Promise<Uint8Array> {
  if (typeof f.arrayBuffer === 'function') return new Uint8Array(await f.arrayBuffer());
  return new Promise((resolve, reject) => {
    const r = new FileReader();
    r.onload = () => resolve(new Uint8Array(r.result as ArrayBuffer));
    r.onerror = () => reject(r.error);
    r.readAsArrayBuffer(f);
  });
}

async function readText(f: Blob): Promise<string> {
  return new TextDecoder().decode(await readBytes(f));
}

const FOLLOW_FILE = /(^|\/)(followers(_\d+)?|following)\.(json|html?)$/i;
const fileLabel = (f: File): string => (f as File & { webkitRelativePath?: string }).webkitRelativePath || f.name;

interface Entry {
  name: string;
  text: string;
}

async function collectEntries(files: File[]): Promise<Entry[]> {
  const out: Entry[] = [];
  for (const f of files) {
    const label = fileLabel(f);
    if (/\.zip$/i.test(f.name)) {
      let tree: Record<string, Uint8Array>;
      try {
        tree = unzipSync(await readBytes(f), { filter: (z) => FOLLOW_FILE.test(z.name) });
      } catch {
        throw new Error('This zip file could not be read. Download it again from Instagram.');
      }
      for (const [name, data] of Object.entries(tree)) out.push({ name, text: new TextDecoder().decode(data) });
    } else if (FOLLOW_FILE.test(label)) {
      out.push({ name: label, text: await readText(f) });
    }
  }
  return out;
}

interface Parsed {
  username: string;
  at?: number;
}

function parseList(text: string, key: string): Parsed[] {
  let data: unknown;
  try {
    data = JSON.parse(text);
  } catch {
    return [];
  }
  const list: any[] = Array.isArray(data) ? data : Array.isArray((data as any)?.[key]) ? (data as any)[key] : [];
  const out: Parsed[] = [];
  for (const row of list) {
    const sld = row?.string_list_data?.[0];
    const username = String(sld?.value || row?.title || '').trim().toLowerCase();
    if (!username) continue;
    const ts = Number(sld?.timestamp);
    out.push({ username, at: ts > 0 ? ts * 1000 : undefined });
  }
  return out;
}

function mergeInto(map: Map<string, number | undefined>, rows: Parsed[]): void {
  for (const r of rows) {
    const old = map.get(r.username);
    if (!map.has(r.username) || (old === undefined && r.at !== undefined)) map.set(r.username, r.at);
  }
}

/** Read Meta's "Download your information" export (zip or the JSON files) and set followedMeAt / iFollowedAt. */
export async function importMetaExport(files: File[]): Promise<MetaImportResult> {
  const entries = await collectEntries(files);
  const followers = new Map<string, number | undefined>();
  const following = new Map<string, number | undefined>();
  let sawHtml = false;
  let sawJson = false;
  for (const e of entries) {
    if (/\.html?$/i.test(e.name)) {
      sawHtml = true;
      continue;
    }
    sawJson = true;
    if (/(^|\/)following\.json$/i.test(e.name)) mergeInto(following, parseList(e.text, 'relationships_following'));
    else mergeInto(followers, parseList(e.text, 'relationships_followers'));
  }
  if (!sawJson) {
    if (sawHtml) throw new Error('Choose the JSON format when you request your data');
    throw new Error('No followers or following file found in this export');
  }

  const accounts = await db.accounts.toArray();
  const patches: (Partial<Account> & { id: string })[] = [];
  for (const a of accounts) {
    const key = a.username.toLowerCase();
    const patch: Partial<Account> & { id: string } = { id: a.id };
    if (followers.get(key) !== undefined) patch.followedMeAt = followers.get(key);
    if (following.get(key) !== undefined) patch.iFollowedAt = following.get(key);
    if (followers.has(key) || following.has(key)) patches.push(patch);
  }
  await upsertAccounts(patches);
  return { followers: followers.size, following: following.size, matched: patches.length };
}

/** Full backup of accounts, settings (without the Telegram token), runs and items as JSON. */
export async function exportBackup(): Promise<Blob> {
  const settings = await getSettings();
  const body: BackupFile = {
    app: 'insta-clean-nobs',
    kind: 'backup',
    version: BACKUP_VERSION,
    exportedAt: Date.now(),
    accounts: await db.accounts.toArray(),
    settings: { ...settings, telegram: { ...settings.telegram, token: '', chatId: '', liveMessageId: undefined } },
    scan: await getScanState(),
    runs: await db.runs.toArray(),
    items: await db.items.toArray(),
  };
  return new Blob([JSON.stringify(body)], { type: 'application/json' });
}

export async function importBackup(file: File): Promise<{ accounts: number; runs: number; items: number }> {
  let data: Partial<BackupFile>;
  try {
    data = JSON.parse(await readText(file));
  } catch {
    throw new Error('This file is not a valid backup');
  }
  if (!data || data.app !== 'insta-clean-nobs' || data.kind !== 'backup') {
    throw new Error('This file is not an Insta Clean NoBS backup');
  }
  if (typeof data.version !== 'number' || data.version > BACKUP_VERSION) {
    throw new Error('This backup was made by a newer version of the app');
  }
  if (!Array.isArray(data.accounts) || !Array.isArray(data.runs) || !Array.isArray(data.items)) {
    throw new Error('This backup is missing data');
  }
  const { accounts, runs, items } = data;
  await db.transaction('rw', [db.accounts, db.runs, db.items], async () => {
    await Promise.all([db.accounts.clear(), db.runs.clear(), db.items.clear()]);
    await db.accounts.bulkPut(accounts);
    await db.runs.bulkPut(runs);
    await db.items.bulkPut(items);
  });
  if (data.scan) await kvSet('scan', data.scan);
  if (data.settings) {
    const { telegram: _keep, ...rest } = data.settings;
    await saveSettings(rest);
  }
  return { accounts: accounts.length, runs: runs.length, items: items.length };
}

export type { JournalExport };
