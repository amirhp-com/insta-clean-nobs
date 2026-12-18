import { describe, expect, it } from 'vitest';
import { getSettings, saveSettings, upsertAccounts, allAccounts } from '../src/store/db';

describe('store', () => {
  it('merges settings and upserts accounts', async () => {
    expect((await getSettings()).dryRun).toBe(true);
    await saveSettings({ dryRun: false });
    expect((await getSettings()).dryRun).toBe(false);
    await upsertAccounts([{ id: '1', username: 'a', followsMe: true }]);
    await upsertAccounts([{ id: '1', iFollow: true }]);
    const [a] = await allAccounts();
    expect(a.username).toBe('a');
    expect(a.followsMe && a.iFollow).toBe(true);
  });
});
