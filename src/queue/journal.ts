// Read-only views over past runs, and the journal export.
import Dexie from 'dexie';
import { db } from '../store/db';
import type { ItemStatus, JournalExport, QueueItem, Run } from '../types';

export const ITEM_STATUSES: ItemStatus[] = ['pending', 'running', 'done', 'failed', 'skipped', 'cancelled'];

/** newest first */
export const listRuns = async (): Promise<Run[]> => db.runs.orderBy('createdAt').reverse().toArray();

/** items of a run in queue order */
export const runItems = (runId: string): Promise<QueueItem[]> =>
  db.items.where('[runId+seq]').between([runId, Dexie.minKey], [runId, Dexie.maxKey]).toArray();

export async function itemsByStatus(runId: string, status: ItemStatus | ItemStatus[]): Promise<QueueItem[]> {
  const list = Array.isArray(status) ? status : [status];
  const items = await db.items.where('[runId+status]').anyOf(list.map((s) => [runId, s])).toArray();
  return items.sort((a, b) => a.seq - b.seq);
}

export async function countByStatus(runId: string): Promise<Record<ItemStatus, number>> {
  const out = {} as Record<ItemStatus, number>;
  await Promise.all(
    ITEM_STATUSES.map(async (s) => {
      out[s] = await db.items.where('[runId+status]').equals([runId, s]).count();
    }),
  );
  return out;
}

export interface RunSummary {
  run: Run;
  counts: Record<ItemStatus, number>;
  /** ms from start to finish (or to now while still going); 0 if never started */
  durationMs: number;
  verified: { checked: number; ok: number; notStuck: number };
  undone: number;
}

export async function runSummary(runId: string, now: number = Date.now()): Promise<RunSummary | undefined> {
  const run = await db.runs.get(runId);
  if (!run) return undefined;
  const items = await db.items.where('runId').equals(runId).toArray();
  const counts = Object.fromEntries(ITEM_STATUSES.map((s) => [s, 0])) as Record<ItemStatus, number>;
  let ok = 0;
  let notStuck = 0;
  let undone = 0;
  for (const it of items) {
    counts[it.status]++;
    if (it.verified === true) ok++;
    if (it.verified === false) notStuck++;
    if (it.undoneBy) undone++;
  }
  const durationMs = run.startedAt ? Math.max(0, (run.finishedAt ?? now) - run.startedAt) : 0;
  return { run, counts, durationMs, verified: { checked: ok + notStuck, ok, notStuck }, undone };
}

export async function exportJournal(viewer?: string, now: number = Date.now()): Promise<JournalExport> {
  const [runs, items] = await Promise.all([db.runs.orderBy('createdAt').toArray(), db.items.toArray()]);
  items.sort((a, b) => (a.runId === b.runId ? a.seq - b.seq : a.runId < b.runId ? -1 : 1));
  return { app: 'insta-clean-nobs', version: 1, exportedAt: now, viewer, runs, items };
}
