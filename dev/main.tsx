// Local playground: talks to the mock API (npm run mock) and can fill the database with sample data.
import type { Account, QueueItem, Run, ScanState } from '../src/types';
import { emptyScanState } from '../src/defaults';
import { db, saveScanState, saveSettings } from '../src/store/db';
import { mount } from '../src/main';
import type { Route } from '../src/ui/state';

localStorage.setItem('icn:apiBase', 'http://localhost:8787');

const q = new URLSearchParams(location.search);

function prng(seed: number): () => number {
  return () => {
    seed = (seed + 0x6d2b79f5) | 0;
    let t = Math.imul(seed ^ (seed >>> 15), 1 | seed);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

const SYL = ['ka', 'ri', 'mo', 'sa', 'le', 'na', 'to', 'vi', 'ra', 'el', 'an', 'jo', 'mi', 'da', 'lu', 'ne', 'so', 'ar', 'ti', 'be'];
const FIRST = ['Sara', 'Ali', 'Mina', 'Leo', 'Nora', 'Omid', 'Lena', 'Kian', 'Maya', 'Arman', 'Zoe', 'Dara', 'Ava', 'Reza', 'Ivy', 'Sam'];
const LAST = ['Rahimi', 'Stone', 'Karimi', 'Moss', 'Haddad', 'Lind', 'Nazari', 'Brook', 'Farah', 'Quinn'];
const COLORS = ['#e76f51', '#2a9d8f', '#264653', '#e9c46a', '#8e7dbe', '#f4a261', '#3a86ff', '#ef476f', '#06d6a0', '#118ab2'];
const DAY = 86400000;

const pic = (i: number, letters: string): string =>
  'data:image/svg+xml,' +
  encodeURIComponent(
    `<svg xmlns='http://www.w3.org/2000/svg' width='88' height='88'><rect width='88' height='88' fill='${COLORS[i % COLORS.length]}'/>` +
      `<text x='44' y='46' font-family='Arial' font-size='34' fill='#fff' text-anchor='middle' dominant-baseline='middle'>${letters}</text></svg>`,
  );

function demoAccounts(n: number): Account[] {
  const r = prng(42);
  const pick = <T,>(a: T[]): T => a[Math.floor(r() * a.length)];
  const now = Date.now();
  const nFollowers = Math.round(n * 0.93);
  const out: Account[] = [];
  for (let i = 0; i < n; i++) {
    const roll = r();
    const kind = roll < 0.3 ? 'ghost' : roll < 0.62 ? 'active' : roll < 0.8 ? 'dormant' : roll < 0.95 ? 'casual' : roll < 0.98 ? 'celeb' : 'gone';
    const bot = kind === 'ghost' && r() < 0.5;
    const username = bot
      ? `${pick(SYL)}${pick(SYL)}_${Math.floor(r() * 9e7 + 1e6)}`
      : `${pick(SYL)}${pick(SYL)}${pick(SYL)}${r() < 0.4 ? '.' + pick(SYL) + pick(SYL) : ''}${r() < 0.3 ? Math.floor(r() * 99) : ''}`;
    const fullName = kind === 'ghost' && r() < 0.6 ? '' : `${pick(FIRST)} ${pick(LAST)}`;
    const followsMe = i < nFollowers;
    const iFollow = followsMe ? r() < 0.06 || kind === 'celeb' : true;
    const defaultPic = kind === 'ghost' ? r() < 0.75 : r() < 0.03;
    const broken = !defaultPic && r() < 0.08;
    const letters = (fullName || username).slice(0, 2).toUpperCase();
    const checked = kind !== 'active' || r() < 0.4;
    const posts = kind === 'ghost' ? (r() < 0.8 ? 0 : 1 + Math.floor(r() * 3)) : kind === 'casual' ? 2 + Math.floor(r() * 8) : 10 + Math.floor(r() * 400);
    const lastPostAt = posts === 0 ? undefined : kind === 'dormant' ? now - (400 + r() * 1200) * DAY : now - r() * 300 * DAY;
    const engaged = kind === 'active' && r() < 0.6;
    out.push({
      id: String(100000 + i),
      username,
      fullName,
      isPrivate: r() < 0.3,
      isVerified: kind === 'celeb',
      picUrl: defaultPic ? '' : broken ? 'data:image/png;base64,AAAA' : pic(i, letters),
      defaultPic,
      followsMe,
      iFollow,
      followerIndex: followsMe ? i : undefined,
      followingIndex: iFollow ? i % 900 : undefined,
      followedMeAt: followsMe && r() < 0.65 ? now - (i / nFollowers) * 9 * 365 * DAY - r() * 20 * DAY : undefined,
      profile:
        checked && kind !== 'gone'
          ? {
              posts,
              followers: kind === 'celeb' ? 200000 + Math.floor(r() * 4e6) : kind === 'ghost' ? Math.floor(r() * 60) : 80 + Math.floor(r() * 3000),
              following: kind === 'ghost' ? 1000 + Math.floor(r() * 6500) : 100 + Math.floor(r() * 1500),
              bio: kind === 'active' && r() < 0.6 ? 'Photos and coffee' : '',
              externalUrl: '',
              lastPostAt,
              postsVisible: r() < 0.85,
              isBusiness: kind === 'active' && r() < 0.1,
            }
          : undefined,
      profileCheckedAt: checked ? now - r() * 5 * DAY : undefined,
      profileError: kind === 'gone' ? 'not_found' : undefined,
      engagement: {
        likes: engaged ? 1 + Math.floor(r() * 20) : 0,
        comments: engaged && r() < 0.3 ? 1 + Math.floor(r() * 4) : 0,
        storyViews: engaged && r() < 0.5 ? 1 : 0,
        dmThread: kind === 'active' && r() < 0.05,
      },
      kept: r() < 0.01,
      firstSeenAt: now - 20 * DAY,
      lastSeenAt: now,
    });
  }
  return out;
}

function demoRuns(list: Account[]): { runs: Run[]; items: QueueItem[] } {
  const now = Date.now();
  const r = prng(7);
  const ghosts = list.filter((a) => a.followsMe && !a.iFollow && a.defaultPic);
  const notBack = list.filter((a) => a.iFollow && !a.followsMe);
  const runs: Run[] = [];
  const items: QueueItem[] = [];
  const make = (id: string, type: Run['type'], targets: Account[], handled: number, status: Run['status'], at: number, dryRun: boolean, extra: Partial<Run> = {}) => {
    let done = 0;
    let failed = 0;
    let skipped = 0;
    targets.forEach((a, seq) => {
      let st: QueueItem['status'] = 'pending';
      if (seq < handled) {
        const x = r();
        st = x < 0.93 ? 'done' : x < 0.97 ? 'failed' : 'skipped';
      } else if (seq === handled && status === 'running') st = 'running';
      else if (status === 'stopped') st = 'cancelled';
      if (st === 'done') done++;
      if (st === 'failed') failed++;
      if (st === 'skipped') skipped++;
      items.push({
        id: `${id}:${a.id}`,
        runId: id,
        userId: a.id,
        username: a.username,
        picUrl: a.picUrl,
        type,
        status: st,
        attempts: st === 'failed' ? 3 : st === 'pending' ? 0 : 1,
        error: st === 'failed' ? 'Instagram answered 400: try again later' : st === 'skipped' ? 'No longer follows you' : undefined,
        doneAt: seq < handled ? at + seq * 95000 : undefined,
        seq,
        verified: st === 'done' && !dryRun && seq % 20 === 0 ? seq !== 40 : undefined,
      });
    });
    runs.push({ id, createdAt: at - 60000, startedAt: at, type, isUndo: false, status, dryRun, total: targets.length, done, failed, skipped, ...extra });
  };
  make('demo-run-1', 'remove_follower', ghosts.slice(0, 240), 87, 'paused', now - 2.5 * 3600000, true, { pauseReason: 'Instagram asked to slow down', resumeAt: now + 23 * 60000 + 10000 });
  make('demo-run-2', 'unfollow', notBack.slice(0, 60), 60, 'done', now - 30 * 3600000, false, { finishedAt: now - 28 * 3600000 });
  make('demo-run-3', 'block', ghosts.slice(300, 320), 6, 'stopped', now - 72 * 3600000, false, { finishedAt: now - 71 * 3600000 });
  return { runs, items };
}

function demoScan(list: Account[]): ScanState {
  const st = emptyScanState();
  const now = Date.now();
  const followers = list.filter((a) => a.followsMe).length;
  const following = list.filter((a) => a.iFollow).length;
  st.viewer = { id: '1000', username: 'demo.account', followers: followers + 184, following };
  st.phases.followers = { phase: 'followers', status: 'done', fetched: followers, total: followers + 184, startedAt: now - 5 * 3600000, finishedAt: now - 4 * 3600000 };
  st.phases.following = { phase: 'following', status: 'done', fetched: following, total: following, startedAt: now - 4 * 3600000, finishedAt: now - 3.9 * 3600000 };
  st.phases.engagement = { phase: 'engagement', status: 'done', fetched: 30, total: 30, startedAt: now - 3.9 * 3600000, finishedAt: now - 3.5 * 3600000 };
  st.phases.profiles = { phase: 'profiles', status: 'running', fetched: 2140, total: 3600, startedAt: now - 3.5 * 3600000 };
  st.lastFullScanAt = now - 3 * DAY;
  return st;
}

async function prepare(): Promise<void> {
  if (q.has('reset')) {
    await db.delete();
    await db.open();
    localStorage.removeItem('icn:launcherPos');
  }
  const theme = q.get('theme');
  if (theme === 'dark' || theme === 'light' || theme === 'auto') await saveSettings({ theme });
  if (q.has('accept')) await saveSettings({ acceptedRisk: true });
  const demo = Number(q.get('demo') || 0);
  if (demo > 0 && (await db.accounts.count()) < demo) {
    const list = demoAccounts(demo);
    const { runs, items } = demoRuns(list);
    await db.transaction('rw', db.accounts, db.runs, db.items, async () => {
      await db.accounts.clear();
      await db.accounts.bulkPut(list);
      await db.runs.bulkPut(runs);
      await db.items.bulkPut(items);
    });
    await saveScanState(demoScan(list));
    await saveSettings({ acceptedRisk: true });
  }
}

prepare()
  .catch((e) => console.error('[dev] prepare failed', e))
  .finally(() => {
    const open = q.get('open');
    mount({ open: !!open, route: (open || undefined) as Route | undefined });
  });
