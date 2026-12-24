import { describe, expect, it } from 'vitest';
import { render } from 'preact';
import type { Account, Run, ScoreResult } from '../src/types';
import { PACING_PRESETS } from '../src/defaults';
import {
  EMPTY_FILTERS,
  appliesTo,
  deepPerDay,
  deepPresetOf,
  activeFilterLabels,
  filterAccounts,
  groupAccounts,
  fmtAgo,
  friendlyError,
  initials,
  pacingSummary,
  perDay,
  profileStats,
  runState,
  setRange,
  tabCounts,
  withActionPreset,
  withDeepPreset,
} from '../src/ui/model';
import { Card, Num } from '../src/ui/components';
import { act } from 'preact/test-utils';
import { VirtualList } from '../src/ui/vlist';
import { ReviewRow } from '../src/ui/screens/review';

const acc = (id: string, patch: Partial<Account> = {}): Account => ({
  id,
  username: `user${id}`,
  fullName: '',
  isPrivate: false,
  isVerified: false,
  picUrl: '',
  defaultPic: false,
  followsMe: true,
  iFollow: false,
  engagement: { likes: 0, comments: 0, storyViews: 0, dmThread: false },
  kept: false,
  firstSeenAt: 0,
  lastSeenAt: 0,
  ...patch,
});

const res = (score: number, patch: Partial<ScoreResult> = {}): ScoreResult => ({
  score,
  reasons: [],
  protections: [],
  suggested: score >= 60,
  ...patch,
});

describe('review model', () => {
  const list = [
    acc('1', { followerIndex: 0 }),
    acc('2', { followerIndex: 1, iFollow: true }),
    acc('3', { followsMe: false, iFollow: true }),
    acc('4', { followerIndex: 2, kept: true, defaultPic: true }),
  ];
  const scores = new Map([
    ['1', res(80)],
    ['2', res(70, { protections: ['mutual'], suggested: false })],
    ['3', res(10)],
    ['4', res(90, { protections: ['kept'], suggested: false })],
  ]);
  const q = { tab: 'followers' as const, text: '', filters: EMPTY_FILTERS, sort: 'score' as const, selected: new Set<string>() };

  it('filters by each kind of interaction', () => {
    const e = (x: Partial<Account['engagement']>) => ({ engagement: { likes: 0, comments: 0, storyViews: 0, dmThread: false, ...x } });
    const people = [acc('l', e({ likes: 2 })), acc('c', e({ comments: 1 })), acc('s', e({ storyViews: 1 })), acc('d', e({ dmThread: true })), acc('n')];
    const sc = new Map(people.map((a) => [a.id, res(50)]));
    const run = (f: Partial<typeof EMPTY_FILTERS>) => filterAccounts(people, sc, { ...q, sort: 'newest', filters: { ...EMPTY_FILTERS, ...f } }).map((x) => x.id).sort();
    expect(run({ liked: true })).toEqual(['l']);
    expect(run({ commented: true })).toEqual(['c']);
    expect(run({ viewedStory: true })).toEqual(['s']);
    expect(run({ dmThread: true })).toEqual(['d']);
    expect(activeFilterLabels({ ...EMPTY_FILTERS, viewedStory: true }).map((x) => x.label)).toEqual(['Viewed your story']);
  });

  it('counts tabs in one pass', () => {
    expect(tabCounts(list, scores)).toEqual({ ghosts: 1, notBack: 1, iDont: 2, followers: 3, following: 2, all: 4, kept: 1 });
  });

  it('filters, searches and sorts', () => {
    expect(filterAccounts(list, scores, q).map((a) => a.id)).toEqual(['4', '1', '2']);
    expect(filterAccounts(list, scores, { ...q, sort: 'newest' }).map((a) => a.id)).toEqual(['1', '2', '4']);
    expect(filterAccounts(list, scores, { ...q, text: '@user2' }).map((a) => a.id)).toEqual(['2']);
    expect(filterAccounts(list, scores, { ...q, filters: { ...EMPTY_FILTERS, noPhoto: true } }).map((a) => a.id)).toEqual(['4']);
    expect(filterAccounts(list, scores, { ...q, filters: { ...EMPTY_FILTERS, scoreMin: 75 } }).map((a) => a.id)).toEqual(['4', '1']);
  });

  it('filters by name, photo and numbers, and groups what is left', () => {
    const now = Date.UTC(2026, 11, 20);
    const yr = 365.25 * 86400000;
    const prof = (followers: number, following: number, posts: number, lastPostAt?: number) => ({ posts, followers, following, bio: '', externalUrl: '', postsVisible: true, lastPostAt });
    const people = [
      acc('a', { fullName: 'Ana', profile: prof(205, 4700, 22, now - 10 * yr) }),
      acc('b', { profile: prof(40, 6000, 0) }),
      acc('c', { fullName: 'Cy', profile: prof(3000, 300, 50, now - 0.2 * yr) }),
      acc('d'),
    ];
    const sc = new Map([
      ['a', res(58)],
      ['b', res(95, { reasons: [{ code: 'bot_name', label: 'Bot-like username', weight: 10 }] })],
      ['c', res(10)],
      ['d', res(30)],
    ]);
    const run = (f: Partial<typeof EMPTY_FILTERS>) => filterAccounts(people, sc, { ...q, filters: { ...EMPTY_FILTERS, ...f } }, now).map((x) => x.id);
    expect(run({ noName: true })).toEqual(['b', 'd']);
    expect(run({ botName: true })).toEqual(['b']);
    expect(run({ followingMin: 1000 })).toEqual(['b', 'a']);
    expect(run({ followersMax: 100 })).toEqual(['b']);
    expect(run({ quietYears: 5 })).toEqual(['b', 'a']);
    expect(run({ postsMax: 30, followersMin: 100 })).toEqual(['a']);
    expect(run({ lopsided: true })).toEqual(['b', 'a']);
    expect(run({ ratioMin: 100 })).toEqual(['b']);
    expect(run({ noBio: true })).toEqual(['b', 'a', 'c']);
    expect(activeFilterLabels({ ...EMPTY_FILTERS, followingMin: 1000, noName: true }).map((x) => x.label)).toEqual(['No name', 'Following 1K+']);

    const all = filterAccounts(people, sc, q, now);
    expect(groupAccounts(all, sc, 'score', now).map((g) => [g.label, g.items.map((x) => x.id)])).toEqual([
      ['Score 90–100', ['b']],
      ['Score 50–59', ['a']],
      ['Score 30–39', ['d']],
      ['Score 10–19', ['c']],
    ]);
    expect(groupAccounts(all, sc, 'following', now).map((g) => g.label)).toEqual(['Following 5K–49K', 'Following 1K–4.9K', 'Following 200–999', 'Not checked yet']);
    expect(groupAccounts(all, sc, 'lastPost', now).map((g) => g.label)).toEqual(['Never posted', 'No post in 5+ years', 'Posted in the last year', 'Not checked yet']);
    expect(groupAccounts(all, sc, 'none', now)[0].items).toHaveLength(4);
  });

  it('knows who an action applies to', () => {
    expect(appliesTo('remove_follower', list[2])).toBe(false);
    expect(appliesTo('unfollow', list[2])).toBe(true);
    expect(appliesTo('block', list[0])).toBe(true);
  });
});

describe('pacing and state text', () => {
  it('explains the safe preset in removals a day', () => {
    expect(perDay(PACING_PRESETS.safe)).toBe(150);
    expect(pacingSummary(PACING_PRESETS.safe)).toMatch(/^About 150 removals a day/);
  });

  it('reaches about 10K a day at Max', () => {
    expect(perDay(PACING_PRESETS.max)).toBe(10_000);
  });

  it('keeps the two speeds apart', () => {
    const fast = withActionPreset(PACING_PRESETS.safe, 'fast');
    expect(fast).toMatchObject({ preset: 'fast', minDelaySec: 20, profileDelaySec: [8, 20], profileDailyCap: 1200 });
    const deep = withDeepPreset(PACING_PRESETS.safe, 'fast');
    expect(deep).toMatchObject({ preset: 'safe', minDelaySec: 60, profileDelaySec: [2, 5], profileDailyCap: 4000 });
    expect(deepPresetOf(deep)).toBe('fast');
    expect(deepPresetOf(withDeepPreset(deep, 'custom'))).toBe('custom');
    // saved by an older version: balanced numbers, default preset name
    expect(deepPresetOf({ ...PACING_PRESETS.balanced, profilePreset: 'safe' })).toBe('balanced');
    expect(deepPerDay(PACING_PRESETS.safe)).toEqual([600, 1200]);
    expect(setRange([8, 20], { lo: 30 })).toEqual([30, 30]);
    expect(setRange([8, 20], { hi: 5 })).toEqual([5, 5]);
  });

  it('tells the last post apart from hidden, missing and unread ones', () => {
    const now = Date.UTC(2026, 11, 19);
    const day = 86400000;
    const profile = { posts: 5, followers: 103, following: 3900, bio: '', externalUrl: '', postsVisible: true };
    const last = (patch: object) => profileStats(acc('1', { profile: { ...profile, ...patch } }), now)?.[3];
    expect(last({ lastPostAt: now - 800 * day })).toMatchObject({ value: '2 yr ago', bad: true });
    expect(last({ posts: 0 })).toMatchObject({ value: 'Never', bad: true });
    expect(last({ postsVisible: false })).toMatchObject({ value: 'Hidden' });
    expect(last({})).toMatchObject({ value: 'Unknown' });
    expect(profileStats(acc('1'), now)).toBeUndefined();
    expect([0, 1, 12, 150, 364, 365].map((d) => fmtAgo(now - d * day, now))).toEqual(['Today', '1 day ago', '12 days ago', '4 mo ago', '11 mo ago', '1 yr ago']);
  });

  it('describes waits honestly', () => {
    const base: Run = { id: 'r', createdAt: 0, type: 'unfollow', isUndo: false, status: 'paused', dryRun: false, total: 10, done: 1, failed: 0, skipped: 0 };
    expect(runState({ ...base, resumeAt: 1000 + 23 * 60000 + 10000 }, 1000).text).toBe('Cooling down, 23:10 left');
    expect(runState({ ...base, resumeAt: 1000 + 10 * 3600000 }, 1000).text).toMatch(/^Waiting until \d\d:\d\d$/);
    const running = { ...base, status: 'running' as const };
    expect(runState({ ...running, resumeAt: 11000 }, 1000)).toMatchObject({ text: 'Running, next one in 0:10', tone: 'accent' });
    expect(runState({ ...running, resumeAt: 1000 + 20 * 60000 }, 1000).text).toBe('On a break, 20:00 left');
    expect(runState({ ...base, pauseReason: 'checkpoint' }, 1000)).toMatchObject({ text: 'Paused', detail: 'checkpoint' });
  });

  it('makes friendly errors and initials', () => {
    expect(friendlyError(new Error('not implemented'))).toMatch(/isn’t available/);
    expect(initials({ username: 'anan_1097965' })).toBe('AN');
    expect(initials({ username: 'x', fullName: 'Sara Moss' })).toBe('SM');
  });
});

describe('components', () => {
  it('folds a titled card and remembers it', () => {
    const el = document.createElement('div');
    render(<Card title="Fold test"><p class="body">hi</p></Card>, el);
    const btn = el.querySelector<HTMLButtonElement>('.card__fold')!;
    expect(btn.getAttribute('aria-expanded')).toBe('true');
    act(() => btn.click());
    expect(el.querySelector('.body')).toBeNull();
    render(null, el);
    render(<Card title="Fold test"><p class="body">hi</p></Card>, el);
    expect(el.querySelector('.body')).toBeNull();
    act(() => el.querySelector<HTMLButtonElement>('.card__fold')!.click());
    expect(el.querySelector('.body')).not.toBeNull();
    render(null, el);
  });

  it('renders only the visible window of a long list', () => {
    const el = document.createElement('div');
    document.body.append(el);
    const items = Array.from({ length: 12000 }, (_, i) => String(i));
    render(<VirtualList items={items} rowHeight={100} getKey={(s) => s} label="test" render={(s) => <span>{s}</span>} />, el);
    const rows = el.querySelectorAll('.vrow').length;
    expect(rows).toBeGreaterThan(0);
    expect(rows).toBeLessThan(40);
    render(null, el);
  });

  it('locks protected rows and links the username', () => {
    const el = document.createElement('div');
    const a = acc('9', { username: 'ghost.one', iFollow: true });
    render(<ReviewRow a={a} r={res(50, { protections: ['mutual'] })} t="ghosts" checked={false} threshold={60} onToggle={() => {}} />, el);
    expect(el.querySelector('.check')?.getAttribute('aria-disabled')).toBe('true');
    expect(el.querySelector('a.uname')?.getAttribute('href')).toBe('https://www.instagram.com/ghost.one/');
    expect(el.textContent).toContain('Override');
    render(null, el);
  });

  it('selects on a row click, but not on its links or when protected', () => {
    const el = document.createElement('div');
    document.body.append(el);
    const got: string[] = [];
    const a = acc('9', { fullName: 'Ghost One' });
    const show = (r: ScoreResult) => render(<ReviewRow a={a} r={r} t="ghosts" checked={false} threshold={60} onToggle={(id) => got.push(id)} />, el);
    const press = (q: string) => {
      const x = el.querySelector(q)!;
      x.addEventListener('click', (e) => e.preventDefault(), { once: true });
      x.dispatchEvent(new MouseEvent('click', { bubbles: true, cancelable: true }));
    };
    show(res(80));
    press('.arow__stats');
    expect(got).toEqual(['9']);
    press('.check');
    expect(got).toEqual(['9', '9']);
    for (const q of ['.arow__pic', 'a.uname', 'a.fname']) {
      expect(el.querySelector(q)?.getAttribute('target')).toBe('_blank');
      press(q);
    }
    expect(got).toHaveLength(2);
    show(res(80, { protections: ['mutual'] }));
    press('.arow__stats');
    expect(got).toHaveLength(2);
    render(null, el);
    el.remove();
  });

  it('shows the exact number behind a shortened one', async () => {
    const el = document.createElement('div');
    render(<Num n={3658} />, el);
    const num = el.querySelector('.num') as HTMLElement;
    expect([num.textContent, num.dataset.full]).toEqual(['3.7K', '3,658']);
    num.click();
    await new Promise((r) => setTimeout(r, 20));
    expect(el.textContent).toBe('3,658');
    render(<Num n={150} />, el);
    expect([el.textContent, el.querySelector('.num')]).toEqual(['150', null]);
    render(null, el);
  });
});
