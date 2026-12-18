import { describe, expect, it } from 'vitest';
import { render } from 'preact';
import type { Account, Run, ScoreResult } from '../src/types';
import { PACING_PRESETS } from '../src/defaults';
import {
  EMPTY_FILTERS,
  appliesTo,
  filterAccounts,
  friendlyError,
  initials,
  pacingSummary,
  perDay,
  runState,
  tabCounts,
} from '../src/ui/model';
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

  it('counts tabs in one pass', () => {
    expect(tabCounts(list, scores)).toEqual({ ghosts: 1, notBack: 1, iDont: 2, followers: 3, following: 2, kept: 1 });
  });

  it('filters, searches and sorts', () => {
    expect(filterAccounts(list, scores, q).map((a) => a.id)).toEqual(['4', '1', '2']);
    expect(filterAccounts(list, scores, { ...q, sort: 'newest' }).map((a) => a.id)).toEqual(['1', '2', '4']);
    expect(filterAccounts(list, scores, { ...q, text: '@user2' }).map((a) => a.id)).toEqual(['2']);
    expect(filterAccounts(list, scores, { ...q, filters: { ...EMPTY_FILTERS, noPhoto: true } }).map((a) => a.id)).toEqual(['4']);
    expect(filterAccounts(list, scores, { ...q, filters: { ...EMPTY_FILTERS, scoreMin: 75 } }).map((a) => a.id)).toEqual(['4', '1']);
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

  it('describes waits honestly', () => {
    const base: Run = { id: 'r', createdAt: 0, type: 'unfollow', isUndo: false, status: 'paused', dryRun: false, total: 10, done: 1, failed: 0, skipped: 0 };
    expect(runState({ ...base, resumeAt: 1000 + 23 * 60000 + 10000 }, 1000).text).toBe('Cooling down, 23:10 left');
    expect(runState({ ...base, resumeAt: 1000 + 10 * 3600000 }, 1000).text).toMatch(/^Waiting until \d\d:\d\d$/);
    expect(runState({ ...base, pauseReason: 'checkpoint' }, 1000)).toMatchObject({ text: 'Paused', detail: 'checkpoint' });
  });

  it('makes friendly errors and initials', () => {
    expect(friendlyError(new Error('not implemented'))).toMatch(/isn’t available/);
    expect(initials({ username: 'anan_1097965' })).toBe('AN');
    expect(initials({ username: 'x', fullName: 'Sara Moss' })).toBe('SM');
  });
});

describe('components', () => {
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
});
