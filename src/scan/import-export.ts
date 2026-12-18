import type { JournalExport } from '../types';

export interface MetaImportResult {
  followers: number;
  following: number;
  /** how many of them matched accounts we already have */
  matched: number;
}

/** Read Meta's "Download your information" export (zip or the JSON files) and set followedMeAt / iFollowedAt. */
export async function importMetaExport(_files: File[]): Promise<MetaImportResult> {
  throw new Error('not implemented');
}

/** Full backup of accounts, settings (without the Telegram token), runs and items as JSON. */
export async function exportBackup(): Promise<Blob> {
  throw new Error('not implemented');
}

export async function importBackup(_file: File): Promise<{ accounts: number; runs: number }> {
  throw new Error('not implemented');
}

export type { JournalExport };
