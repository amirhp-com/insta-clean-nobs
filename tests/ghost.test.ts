import { describe, expect, it } from 'vitest';
import type { Account, ScoreConfig } from '../src/types';
import { PRESET_THRESHOLDS, describeScore, needsDeepCheck, scoreAccount, scoreAll, type ScoreContext } from '../src/score/ghost';
import { compact, looksGenerated, protectionsFor } from '../src/score/rules';

const NOW = Date.UTC(2026, 5, 1);
const DAY = 86400000;
const ctx: ScoreContext = { now: NOW, engagementScanned: true, postsChecked: 30 };
const cfg: ScoreConfig = { preset: 'normal', threshold: 60, engagementPosts: 30 };

const acc = (over: Partial<Account> = {}): Account => ({
  id: '1',
  username: 'jane.doe',
  fullName: 'Jane Doe',
  isPrivate: false,
  isVerified: false,
  picUrl: 'x',
  defaultPic: false,
  followsMe: true,
  iFollow: false,
  engagement: { likes: 0, comments: 0, storyViews: 0, dmThread: false },
  kept: false,
  firstSeenAt: NOW,
  lastSeenAt: NOW,
  ...over,
});

const prof = (over: Partial<NonNullable<Account['profile']>> = {}) => ({
  posts: 40,
  followers: 300,
  following: 400,
  bio: '',
  externalUrl: '',
  postsVisible: true,
  ...over,
});

const codes = (a: Account, c = ctx) => scoreAccount(a, cfg, c).reasons.map((r) => r.code);
const labels = (a: Account, c = ctx) => scoreAccount(a, cfg, c).reasons.map((r) => r.label);

describe('username heuristics', () => {
  it('flags generated names', () => {
    for (const u of ['user83920171', 'name_1234567', 'xkqzvtrp', 'a8f3k2j9d1x']) expect(looksGenerated(u)).toBe(true);
  });
  it('leaves normal names alone', () => {
    for (const u of ['jane.doe', 'sara_2024', 'mohammadreza', 'shahrzad.m', 'john_smith1990', 'ab']) expect(looksGenerated(u)).toBe(false);
  });
  it('formats compact numbers', () => {
    expect([40, 999, 1000, 7500, 12000, 1250000].map(compact)).toEqual(['40', '999', '1K', '7.5K', '12K', '1.3M']);
  });
});

describe('signals', () => {
  it('0 posts and few posts', () => {
    expect(labels(acc({ profile: prof({ posts: 0 }) }))).toContain('0 posts');
    expect(labels(acc({ profile: prof({ posts: 2 }) }))).toContain('Only 2 posts');
    expect(labels(acc({ profile: prof({ posts: 1 }) }))).toContain('Only 1 post');
    expect(codes(acc({ profile: prof({ posts: 4 }) }))).not.toContain('few_posts');
  });
  it('list-only signals', () => {
    const l = labels(acc({ defaultPic: true, fullName: '  ', username: 'user83920171' }));
    expect(l).toEqual(expect.arrayContaining(['No profile photo', 'No name', 'Bot-like username']));
  });
  it('follow ratio uses real numbers', () => {
    const l = labels(acc({ profile: prof({ following: 7500, followers: 40 }) }));
    expect(l).toContain('Follows 7.5K, 40 followers');
    expect(codes(acc({ profile: prof({ following: 900, followers: 10 }) }))).not.toContain('lopsided');
    expect(codes(acc({ profile: prof({ following: 2000, followers: 400 }) }))).not.toContain('lopsided');
  });
  it('stale last post', () => {
    expect(labels(acc({ profile: prof({ lastPostAt: NOW - 400 * DAY }) }))).toContain('No post in 1y');
    expect(labels(acc({ profile: prof({ lastPostAt: NOW - 800 * DAY }) }))).toContain('No post in 2y+');
  });
  it('hidden posts make no claim about the last post', () => {
    const c = codes(acc({ isPrivate: true, profile: prof({ postsVisible: false, lastPostAt: undefined }) }));
    expect(c).not.toContain('stale');
    expect(c).not.toContain('recent_post');
  });
  it('never engaged needs the engagement scan', () => {
    expect(labels(acc())).toContain('Never engaged (last 30 posts)');
    expect(codes(acc(), { ...ctx, engagementScanned: false })).not.toContain('never_engaged');
  });
  it('long-time follower never engaged', () => {
    const l = labels(acc({ followedMeAt: Date.UTC(2021, 2, 1) }));
    expect(l).toContain('Follower since 2021, never engaged');
    expect(codes(acc({ followedMeAt: NOW - 30 * DAY }))).not.toContain('long_never');
  });
  it('account gone is very strong', () => {
    const r = scoreAccount(acc({ profileError: 'not_found' }), cfg, ctx);
    expect(r.reasons.find((x) => x.code === 'gone')?.weight).toBeGreaterThanOrEqual(60);
    expect(r.score).toBeGreaterThanOrEqual(cfg.threshold);
  });
  it('private and empty', () => {
    expect(labels(acc({ isPrivate: true, profile: prof({ posts: 0, postsVisible: false }) }))).toContain('Private, empty');
    expect(codes(acc({ isPrivate: false, profile: prof({ posts: 0 }) }))).not.toContain('private_empty');
  });
  it('negative weights', () => {
    const base = scoreAccount(acc({ profile: prof() }), cfg, ctx).score;
    const bio = scoreAccount(acc({ profile: prof({ bio: 'hello' }) }), cfg, ctx);
    expect(bio.reasons.some((r) => r.code === 'has_bio' && r.weight < 0)).toBe(true);
    expect(bio.score).toBeLessThan(base);
    expect(codes(acc({ profile: prof({ externalUrl: 'https://a.b' }) }))).toContain('has_bio');
    expect(codes(acc({ profile: prof({ isBusiness: true }) }))).toContain('business');
    expect(labels(acc({ profile: prof({ lastPostAt: NOW - 10 * DAY }) }))).toContain('Posted recently');
    const liked = acc({ engagement: { likes: 7, comments: 0, storyViews: 0, dmThread: false } });
    expect(labels(liked)).toContain('Liked 7 of your posts');
    expect(codes(liked)).not.toContain('never_engaged');
  });
  it('does not invent profile reasons without a deep profile', () => {
    const c = codes(acc({ defaultPic: true }));
    for (const x of ['no_posts', 'few_posts', 'lopsided', 'stale', 'recent_post', 'has_bio', 'business']) expect(c).not.toContain(x);
  });
  it('clamps to 0..100', () => {
    const worst = acc({
      defaultPic: true, fullName: '', username: 'user83920171', followedMeAt: Date.UTC(2020, 0, 1), isPrivate: true,
      profile: prof({ posts: 0, following: 5000, followers: 1, lastPostAt: undefined }),
    });
    expect(scoreAccount(worst, cfg, ctx).score).toBe(100);
    const best = acc({ engagement: { likes: 9, comments: 4, storyViews: 0, dmThread: false }, profile: prof({ bio: 'x', isBusiness: true, lastPostAt: NOW - DAY }) });
    expect(scoreAccount(best, cfg, ctx).score).toBe(0);
  });
  it('is deterministic', () => {
    const a = acc({ defaultPic: true, profile: prof({ posts: 0 }) });
    expect(scoreAccount(a, cfg, ctx)).toEqual(scoreAccount(a, cfg, ctx));
    expect(describeScore(scoreAccount(a, cfg, ctx))).toContain('0 posts');
  });
});

describe('protections', () => {
  const ghost = { defaultPic: true, fullName: '', profile: prof({ posts: 0 }) };
  it('lists each reason', () => {
    expect(protectionsFor(acc({ iFollow: true }))).toEqual(['mutual']);
    expect(protectionsFor(acc({ isVerified: true }))).toEqual(['verified']);
    expect(protectionsFor(acc({ engagement: { likes: 0, comments: 0, storyViews: 1, dmThread: false } }))).toEqual(['engaged']);
    expect(protectionsFor(acc({ engagement: { likes: 0, comments: 0, storyViews: 0, dmThread: true } }))).toEqual(['dm']);
    expect(protectionsFor(acc({ kept: true }))).toEqual(['kept']);
    expect(protectionsFor(acc())).toEqual([]);
  });
  it('blocks suggestion unless overridden', () => {
    expect(scoreAccount(acc(ghost), cfg, ctx).suggested).toBe(true);
    const mutual = scoreAccount(acc({ ...ghost, iFollow: true }), cfg, ctx);
    expect(mutual.score).toBeGreaterThanOrEqual(60);
    expect(mutual.suggested).toBe(false);
    expect(scoreAccount(acc({ ...ghost, iFollow: true, overrideProtection: true }), cfg, ctx).suggested).toBe(true);
  });
});

describe('presets', () => {
  it('lower threshold suggests more', () => {
    expect(PRESET_THRESHOLDS.strict).toBeLessThan(PRESET_THRESHOLDS.normal);
    expect(PRESET_THRESHOLDS.normal).toBeLessThan(PRESET_THRESHOLDS.gentle);
    const mid = acc({ username: 'user83920171', defaultPic: true, profile: prof({ posts: 2 }) });
    const at = (p: ScoreConfig['preset']) => scoreAccount(mid, { ...cfg, preset: p, threshold: PRESET_THRESHOLDS[p] }, ctx);
    const s = at('normal').score;
    expect(s).toBeGreaterThanOrEqual(PRESET_THRESHOLDS.strict);
    expect(at('strict').suggested).toBe(true);
    expect(at('gentle').suggested).toBe(s >= PRESET_THRESHOLDS.gentle);
    expect(at('strict').suggested && !at('gentle').suggested).toBe(s < PRESET_THRESHOLDS.gentle);
  });
  it('a typical ghost reaches the normal threshold, a casual follower does not', () => {
    const ghost = acc({ defaultPic: true, fullName: '', profile: prof({ posts: 0 }) });
    const casual = acc({ profile: prof({ posts: 12, lastPostAt: NOW - 200 * DAY }) });
    expect(scoreAccount(ghost, cfg, ctx).score).toBeGreaterThanOrEqual(60);
    expect(scoreAccount(casual, cfg, ctx).score).toBeLessThan(40);
  });
});

describe('needsDeepCheck', () => {
  it('skips protected accounts and ones already checked', () => {
    const g = { defaultPic: true, username: 'user83920171' };
    expect(needsDeepCheck(acc(g), cfg, ctx)).toBe(true);
    expect(needsDeepCheck(acc({ ...g, iFollow: true }), cfg, ctx)).toBe(false);
    expect(needsDeepCheck(acc({ ...g, kept: true }), cfg, ctx)).toBe(false);
    expect(needsDeepCheck(acc({ ...g, followsMe: false }), cfg, ctx)).toBe(false);
    expect(needsDeepCheck(acc({ ...g, profile: prof() }), cfg, ctx)).toBe(false);
  });
  it('checks a sensible share of a ghost-heavy list', () => {
    let seed = 7;
    const rnd = () => ((seed = (seed * 16807) % 2147483647) / 2147483647);
    const list: Account[] = [];
    for (let i = 0; i < 4000; i++) {
      const ghost = rnd() < 0.5;
      const engaged = !ghost && rnd() < 0.15;
      list.push(acc({
        id: String(i),
        username: ghost && rnd() < 0.4 ? `user${10000000 + i * 7}` : `person.${i}x`,
        defaultPic: ghost ? rnd() < 0.6 : rnd() < 0.03,
        fullName: ghost && rnd() < 0.4 ? '' : 'Some Name',
        iFollow: !ghost && rnd() < 0.1,
        engagement: { likes: engaged ? 3 : 0, comments: 0, storyViews: 0, dmThread: false },
        followedMeAt: NOW - Math.floor(rnd() * 5 * 365) * DAY,
      }));
    }
    const n = list.filter((a) => needsDeepCheck(a, cfg, ctx)).length;
    const share = n / list.length;
    expect(share).toBeGreaterThan(0.15);
    expect(share).toBeLessThan(0.5);
  });
});

describe('scoreAll', () => {
  it('handles 12K accounts fast', () => {
    const list = Array.from({ length: 12000 }, (_, i) =>
      acc({ id: String(i), username: i % 3 ? `user${i}abc` : `user${80000000 + i}`, defaultPic: i % 4 === 0, profile: i % 2 ? prof({ posts: i % 5 }) : undefined }),
    );
    scoreAll(list, cfg, ctx);
    const t = performance.now();
    const map = scoreAll(list, cfg, ctx);
    expect(performance.now() - t).toBeLessThan(100);
    expect(map.size).toBe(12000);
    expect(map.get('5')?.score).toBe(scoreAccount(list[5], cfg, ctx).score);
  });
});
