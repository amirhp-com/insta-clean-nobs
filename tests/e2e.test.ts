// @vitest-environment node
// Whole flow against the mock server: scan → score → remove on a schedule → undo.
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { createMockServer, type MockServer } from '../mock/server.mjs';
import { createIgApi } from '../src/ig/api';
import { Scanner } from '../src/scan/scanner';
import { Scheduler } from '../src/queue/scheduler';
import { scoreAll } from '../src/score/ghost';
import { AppDB, allAccounts, getScanState, getSettings, saveSettings, setDb } from '../src/store/db';
import { PACING_PRESETS } from '../src/defaults';
import type { IgApi } from '../src/types';

const NOW = Date.UTC(2026, 5, 15, 12, 0, 0);
const COOKIE = 'csrftoken=tok; ds_user_id=1000';
const memory = () => {
  const m = new Map<string, string>();
  return { getItem: (k: string) => m.get(k) ?? null, setItem: (k: string, v: string) => void m.set(k, v) };
};
const noSleep = async () => {};

let mock: MockServer;
let api: IgApi;

beforeAll(async () => {
  mock = createMockServer({ now: NOW });
  const port = await mock.listen(0, '127.0.0.1');
  api = createIgApi({ base: `http://127.0.0.1:${port}`, fetch, cookie: () => COOKIE, storage: memory() });
  setDb(new AppDB('e2e-' + Math.random()));
  await saveSettings({
    dryRun: false,
    pacing: {
      ...PACING_PRESETS.safe,
      minDelaySec: 0,
      maxDelaySec: 0,
      batchPauseMin: 0,
      activeHours: null,
      scanDelayMs: [0, 0],
      profileDelaySec: [0, 0],
      profileDailyCap: 100_000,
    },
  });
});

afterAll(() => mock.close());

describe('end to end on the mock', () => {
  it('scans, suggests ghosts, removes them on a schedule and undoes', async () => {
    const scanner = new Scanner(api, { sleep: noSleep, longPause: { every: 1000, ms: [0, 0] } });
    await scanner.start();

    const state = await getScanState();
    expect(state.phases.followers.status).toBe('done');
    expect(state.phases.profiles.status).toBe('done');

    const accounts = await allAccounts();
    const followers = accounts.filter((a) => a.followsMe);
    expect(followers.length).toBeGreaterThan(11_000);

    const settings = await getSettings();
    const scores = scoreAll(accounts, settings.scoring, {
      now: NOW,
      engagementScanned: true,
      postsChecked: state.phases.engagement.fetched,
    });
    const suggested = followers.filter((a) => scores.get(a.id)?.suggested);
    // the mock is ghost-heavy; real active followers must not be suggested
    expect(suggested.length).toBeGreaterThan(2000);
    const kinds = suggested.map((a) => mock.world.users.get(a.id)?.kind);
    const wrong = kinds.filter((k) => k === 'active' || k === 'celeb').length;
    expect(wrong / suggested.length).toBeLessThan(0.02);

    const targets = suggested.slice(0, 40).map((a) => ({ id: a.id, username: a.username }));
    const scheduler = new Scheduler(api, { sleep: noSleep, broadcast: false, now: () => NOW });
    const run = await scheduler.createRun('remove_follower', targets);
    await scheduler.start();
    await scheduler.whenIdle();

    const items = await scheduler.items(run.id);
    expect(items.filter((i) => i.status === 'done')).toHaveLength(40);
    for (const t of targets) expect(mock.world.followerSet.has(t.id)).toBe(false);

    const undoRun = await scheduler.undo(items.slice(0, 5).map((i) => i.id));
    expect(undoRun?.type).toBe('follow');
    await scheduler.start();
    await scheduler.whenIdle();
    for (const i of items.slice(0, 5)) {
      const followed = mock.world.followingSet.has(i.userId) || mock.world.requested.has(i.userId);
      expect(followed).toBe(true);
    }
    scheduler.dispose();
  }, 120_000);
});
