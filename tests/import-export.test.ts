import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { beforeEach, describe, expect, it } from 'vitest';
import { zipSync, strToU8 } from 'fflate';
import { AppDB, db, getSettings, kvGet, saveSettings, setDb, upsertAccounts } from '../src/store/db';
import { exportBackup, importBackup, importMetaExport } from '../src/scan/import-export';

const FIX = join(__dirname, 'fixtures/meta-export');
const read = (p: string) => readFileSync(join(FIX, p), 'utf8');

const zipOf = (root: 'new' | 'old', paths: string[]) => {
  const tree: Record<string, Uint8Array> = {};
  for (const p of paths) tree[p.replace(/^(new|old|html)\//, '')] = strToU8(read(p));
  return new File([zipSync(tree)], `instagram-${root}.zip`, { type: 'application/zip' });
};

const seed = () =>
  upsertAccounts(
    ['anna.rose', 'bob_lee', 'carl99', 'dana_k', 'eve.none'].map((u, i) => ({ id: String(i + 1), username: u, followsMe: true })),
  );

beforeEach(() => {
  setDb(new AppDB('test-' + Math.random()));
});

describe('importMetaExport', () => {
  it('reads the newer zip (username in title for following)', async () => {
    await seed();
    const zip = zipOf('new', [
      'new/connections/followers_and_following/followers_1.json',
      'new/connections/followers_and_following/followers_2.json',
      'new/connections/followers_and_following/following.json',
    ]);
    const r = await importMetaExport([zip]);
    expect(r).toEqual({ followers: 4, following: 2, matched: 4 });
    const bob = await db.accounts.get('2');
    expect(bob?.followedMeAt).toBe(1700000000 * 1000);
    expect((await db.accounts.get('1'))?.iFollowedAt).toBe(1618000000 * 1000);
    expect((await db.accounts.get('4'))?.iFollowedAt).toBe(1660000000 * 1000);
    expect((await db.accounts.get('5'))?.followedMeAt).toBeUndefined();
  });

  it('reads the older format with value and wrapped followers', async () => {
    await seed();
    const zip = zipOf('old', ['old/followers_and_following/followers.json', 'old/followers_and_following/following.json']);
    const r = await importMetaExport([zip]);
    expect(r).toEqual({ followers: 2, following: 1, matched: 3 });
    expect((await db.accounts.get('4'))?.iFollowedAt).toBe(1660000000 * 1000);
  });

  it('accepts loose json files and matches case-insensitively', async () => {
    await seed();
    const f = new File([read('new/connections/followers_and_following/followers_1.json')], 'followers_1.json');
    const r = await importMetaExport([f]);
    expect(r.followers).toBe(3);
    expect(r.matched).toBe(2);
    expect((await db.accounts.get('2'))?.followedMeAt).toBe(1700000000 * 1000);
  });

  it('keeps other account fields untouched', async () => {
    await seed();
    await upsertAccounts([{ id: '1', kept: true, fullName: 'Anna' }]);
    await importMetaExport([new File([read('new/connections/followers_and_following/followers_1.json')], 'followers_1.json')]);
    const a = await db.accounts.get('1');
    expect(a?.kept).toBe(true);
    expect(a?.fullName).toBe('Anna');
    expect(a?.followedMeAt).toBe(1617235200 * 1000);
  });

  it('asks for the JSON format when given html', async () => {
    const zip = zipOf('new', []);
    const html = new File([read('html/connections/followers_and_following/followers_1.html')], 'followers_1.html');
    await expect(importMetaExport([html])).rejects.toThrow('Choose the JSON format when you request your data');
    const zipHtml = new File(
      [zipSync({ 'connections/followers_and_following/followers_1.html': strToU8(read('html/connections/followers_and_following/followers_1.html')) })],
      'x.zip',
    );
    await expect(importMetaExport([zipHtml])).rejects.toThrow('JSON format');
    await expect(importMetaExport([zip])).rejects.toThrow();
  });

  it('rejects unrelated files', async () => {
    await expect(importMetaExport([new File(['hi'], 'notes.txt')])).rejects.toThrow('No followers or following');
    await expect(importMetaExport([new File(['nope'], 'broken.zip')])).rejects.toThrow('zip');
  });
});

describe('backup', () => {
  it('round-trips accounts, runs, items and settings, keeping current Telegram creds', async () => {
    await seed();
    await upsertAccounts([{ id: '1', kept: true, followedMeAt: 123 }]);
    await db.runs.put({ id: 'r1', createdAt: 1, type: 'remove_follower', isUndo: false, status: 'done', dryRun: false, total: 1, done: 1, failed: 0, skipped: 0 });
    await db.items.put({ id: 'r1:1', runId: 'r1', userId: '1', username: 'anna.rose', type: 'remove_follower', status: 'done', attempts: 1, seq: 0 });
    await saveSettings({ theme: 'dark', telegram: { enabled: true, token: 'SECRET', chatId: '42' } });

    const blob = await exportBackup();
    const text = await blob.text();
    expect(text).not.toContain('SECRET');
    const parsed = JSON.parse(text);
    expect(parsed).toMatchObject({ app: 'insta-clean-nobs', kind: 'backup', version: 1 });
    expect(parsed.settings.telegram).toMatchObject({ token: '', chatId: '' });

    setDb(new AppDB('test-' + Math.random()));
    await saveSettings({ telegram: { enabled: false, token: 'MINE', chatId: '7' } });
    await upsertAccounts([{ id: 'old', username: 'to_be_replaced' }]);

    const r = await importBackup(new File([blob], 'backup.json'));
    expect(r).toMatchObject({ accounts: 5, runs: 1, items: 1 });
    expect(await db.accounts.get('old')).toBeUndefined();
    expect((await db.accounts.get('1'))?.kept).toBe(true);
    expect(await db.runs.count()).toBe(1);
    expect((await db.items.get('r1:1'))?.username).toBe('anna.rose');
    const s = await getSettings();
    expect(s.theme).toBe('dark');
    expect(s.telegram).toMatchObject({ token: 'MINE', chatId: '7' });
    expect(await kvGet('scan', null)).not.toBeNull();
  });

  it('rejects files that are not backups', async () => {
    await expect(importBackup(new File(['not json'], 'a.json'))).rejects.toThrow('not a valid backup');
    await expect(importBackup(new File(['{"app":"other"}'], 'a.json'))).rejects.toThrow('not an Insta Clean NoBS backup');
    const future = JSON.stringify({ app: 'insta-clean-nobs', kind: 'backup', version: 99, accounts: [], runs: [], items: [] });
    await expect(importBackup(new File([future], 'a.json'))).rejects.toThrow('newer version');
    const partial = JSON.stringify({ app: 'insta-clean-nobs', kind: 'backup', version: 1, accounts: [] });
    await expect(importBackup(new File([partial], 'a.json'))).rejects.toThrow('missing data');
  });
});
