// @vitest-environment node
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { createMockServer, type MockServer } from '../mock/server.mjs';
import { createIgApi, mapIgError } from '../src/ig/api';
import { IgError, type IgApi, type IgErrorKind } from '../src/types';

const NOW = Date.UTC(2026, 5, 15, 12, 0, 0);
const COOKIE = 'mid=x; csrftoken=tok123; ds_user_id=1000; rur=abc';

const memoryStorage = () => {
  const m = new Map<string, string>();
  return { getItem: (k: string) => m.get(k) ?? null, setItem: (k: string, v: string) => void m.set(k, v), m };
};

let mock: MockServer;
let base = '';
let api: IgApi;

beforeAll(async () => {
  mock = createMockServer({ now: NOW });
  const port = await mock.listen(0, '127.0.0.1');
  base = `http://127.0.0.1:${port}`;
});

afterAll(() => mock.close());

beforeEach(() => {
  mock.reset({ rateLimitAfter: undefined, readRateLimitAfter: undefined, feedback: false, silent: false, checkpoint: false, loggedOut: false });
  api = createIgApi({ base, fetch, cookie: () => COOKIE, storage: memoryStorage() });
});

const kindOf = async (p: Promise<unknown>): Promise<IgErrorKind | 'resolved'> => {
  try {
    await p;
    return 'resolved';
  } catch (e) {
    expect(e).toBeInstanceOf(IgError);
    return (e as IgError).kind;
  }
};

describe('ig api against the mock server', () => {
  it('reads the viewer from the cookie and counts from the user info', async () => {
    const v = await api.viewer();
    expect(v).toEqual({ id: '1000', username: 'demo.account', followers: 12000, following: mock.world.following.length });
  });

  it('still knows who I am when the profile request is refused', async () => {
    const calls: string[] = [];
    const refuse: typeof fetch = async (input) => {
      calls.push(String(input));
      return new Response(JSON.stringify({ message: 'Please wait a few minutes before you try again.', status: 'fail' }), { status: 429 });
    };
    const limited = createIgApi({ base, fetch: refuse, cookie: () => COOKIE, storage: memoryStorage() });
    expect(await limited.viewer()).toEqual({ id: '1000', username: '', followers: undefined, following: undefined });
    expect(calls.length).toBeLessThanOrEqual(2);
    await expect(limited.followers('1000')).rejects.toMatchObject({ kind: 'rate_limit', status: 429, path: expect.stringContaining('/friendships/{id}/followers/') });
  });

  it('finds the viewer without a ds_user_id cookie', async () => {
    const noCookie = createIgApi({ base, fetch, cookie: () => 'csrftoken=t', storage: memoryStorage() });
    expect((await noCookie.viewer()).id).toBe('1000');
  });

  it('pages through all followers with the cursor', async () => {
    const ids = new Set<string>();
    let cursor: string | undefined;
    let pages = 0;
    do {
      const page = await api.followers('1000', cursor);
      expect(page.items.length).toBeLessThanOrEqual(50);
      page.items.forEach((u) => ids.add(u.id));
      cursor = page.next;
      pages++;
    } while (cursor);
    expect(ids.size).toBe(12000);
    expect(pages).toBe(240);
  });

  it('maps list users, including default avatars', async () => {
    const { items } = await api.followers('1000');
    for (const u of items) {
      const src = mock.world.users.get(u.id)!;
      expect(u.username).toBe(src.username);
      expect(u.defaultPic).toBe(src.defaultPic);
      expect(u.picUrl.startsWith('data:image/svg+xml')).toBe(true);
    }
    const first = await api.following('1000');
    expect(first.items[0].id).toBe(mock.world.following[0]);
    expect(first.next).toBe('50');
  });

  it('parses a full profile', async () => {
    const w = mock.world;
    const active = [...w.users.values()].find((u) => u.kind === 'active' && !u.isPrivate && u.posts > 0)!;
    const p = await api.profile(active.id);
    expect(p.id).toBe(active.id);
    expect(p.posts).toBe(active.posts);
    expect(p.followers).toBe(active.followers);
    expect(p.postsVisible).toBe(true);
    expect(await api.lastPost(active.username)).toBe(Math.floor(Math.max(...active.postTimes) / 1000) * 1000);

    const hidden = [...w.users.values()].find((u) => u.isPrivate && !w.followingSet.has(u.id) && u.posts > 0 && !u.deactivated)!;
    const h = await api.profile(hidden.id);
    expect(h.postsVisible).toBe(false);

    const ghost = [...w.users.values()].find((u) => u.kind === 'ghost' && u.defaultPic)!;
    const g = await api.profile(ghost.id);
    expect(g.defaultPic).toBe(true);
  });

  it('maps a deactivated profile to not_found', async () => {
    const gone = [...mock.world.users.values()].find((u) => u.deactivated)!;
    expect(await kindOf(api.profile(gone.id))).toBe('not_found');
    expect(await kindOf(api.profile('999999999'))).toBe('not_found');
  });

  it('pages my media and reads likers and comments', async () => {
    const media = [];
    let cursor: string | undefined;
    do {
      const page = await api.myMedia('1000', cursor);
      media.push(...page.items);
      cursor = page.next;
    } while (cursor);
    expect(media).toHaveLength(30);
    expect(media[0].takenAt).toBe(Math.floor(mock.world.media[0].takenAt / 1000) * 1000);

    const busiest = mock.world.media.reduce((a, b) => (b.comments.length > a.comments.length ? b : a));
    const likers = await api.likers(busiest.pk);
    expect(likers.map((u) => u.id).sort()).toEqual([...busiest.likers].sort());

    const comments = [];
    cursor = undefined;
    do {
      const page = await api.comments(busiest.pk, cursor);
      comments.push(...page.items);
      cursor = page.next;
    } while (cursor);
    expect(comments).toHaveLength(busiest.comments.length);
    expect(comments[0].at).toBe(Math.floor(busiest.comments[0].at / 1000) * 1000);
  });

  it('unions story viewers over every story and page', async () => {
    const expected = new Set(mock.world.stories.flatMap((s) => s.viewers));
    const viewers = await api.storyViewers('1000');
    expect(new Set(viewers.map((u) => u.id))).toEqual(expected);
  });

  it('pages DM threads with the inbox cursor', async () => {
    const p1 = await api.dmThreads();
    expect(p1.items).toHaveLength(20);
    expect(p1.next).toBeDefined();
    const p2 = await api.dmThreads(p1.next);
    expect(p2.items).toHaveLength(20);
    expect(p2.next).toBeUndefined();
    expect(p1.items[0].lastActivityAt).toBe(mock.world.threads[0].lastActivityAt);
    expect(p1.items[0].userIds).toEqual(mock.world.threads[0].userIds);
  });

  it('runs actions and reads friendship back', async () => {
    const w = mock.world;
    const follower = w.followers[0];
    expect((await api.friendship(follower)).followedBy).toBe(true);
    await api.act('remove_follower', follower);
    expect((await api.friendship(follower)).followedBy).toBe(false);
    expect(w.followers).toHaveLength(11999);

    const priv = [...w.users.values()].find((u) => u.isPrivate && !w.followingSet.has(u.id))!;
    await api.act('follow', priv.id);
    expect((await api.friendship(priv.id)).outgoingRequest).toBe(true);

    const pub = w.following[0];
    await api.act('unfollow', pub);
    expect((await api.friendship(pub)).following).toBe(false);

    await api.act('block', follower);
    expect((await api.friendship(follower)).blocking).toBe(true);
    await api.act('unblock', follower);
    expect((await api.friendship(follower)).blocking).toBe(false);
  });

  it('silent mode answers ok but changes nothing', async () => {
    mock.configure({ silent: true });
    const id = mock.world.followers[0];
    await api.act('remove_follower', id);
    expect((await api.friendship(id)).followedBy).toBe(true);
  });

  it('maps mock failures to error kinds', async () => {
    const id = mock.world.followers[0];
    mock.configure({ rateLimitAfter: 1 });
    expect(await kindOf(api.act('remove_follower', id))).toBe('resolved');
    expect(await kindOf(api.act('remove_follower', mock.world.followers[0]))).toBe('rate_limit');

    mock.reset({ rateLimitAfter: undefined, feedback: true });
    expect(await kindOf(api.act('unfollow', mock.world.following[0]))).toBe('feedback_required');

    mock.reset({ feedback: false, readRateLimitAfter: 0 });
    expect(await kindOf(api.followers('1000'))).toBe('rate_limit');

    mock.reset({ readRateLimitAfter: undefined, checkpoint: true });
    expect(await kindOf(api.followers('1000'))).toBe('checkpoint');

    mock.reset({ checkpoint: false, loggedOut: true });
    expect(await kindOf(api.viewer())).toBe('login_required');
  });

  it('reports a refused connection as network', async () => {
    const dead = createIgApi({ base: 'http://127.0.0.1:1', fetch, cookie: () => COOKIE });
    expect(await kindOf(dead.followers('1000'))).toBe('network');
  });
});

describe('ig api request shape', () => {
  const PAGE = '["DTSGInitialData",[],{"token":"T1"},1],["LSD",[],{"token":"L1"},2]';
  const capture = (respond: (url: string) => Response) => {
    const calls: { url: string; init: RequestInit }[] = [];
    const f = (async (url: string, init: RequestInit) => {
      calls.push({ url, init });
      return respond(url);
    }) as unknown as typeof fetch;
    return { calls, f };
  };

  it('sends the Instagram headers and stores the www-claim', async () => {
    const storage = memoryStorage();
    const { calls, f } = capture(
      (url) => new Response(url === 'https://ig.test/' ? PAGE : '{"status":"ok","users":[]}', { headers: { 'x-ig-set-www-claim': 'hmac.AR3' } }),
    );
    const a = createIgApi({ base: 'https://ig.test', fetch: f, cookie: () => COOKIE, storage });
    await a.followers('42', 'CUR');
    await a.act('unfollow', '42');

    const [get, , post] = calls;
    expect(get.url).toBe('https://ig.test/api/v1/friendships/42/followers/?count=50&max_id=CUR&search_surface=follow_list_page');
    expect(get.init.credentials).toBe('include');
    expect(get.init.headers).toMatchObject({
      'x-ig-app-id': '936619743392459',
      'x-csrftoken': 'tok123',
      'x-requested-with': 'XMLHttpRequest',
      'x-asbd-id': '359341',
      'x-ig-www-claim': '0',
    });
    expect(post.url).toBe('https://ig.test/api/v1/friendships/destroy/42/');
    expect(post.init.method).toBe('POST');
    expect(post.init.headers).toMatchObject({ 'content-type': 'application/x-www-form-urlencoded', 'x-ig-www-claim': 'hmac.AR3' });
    expect(String(post.init.body)).toContain('user_id=42');
    expect(String(post.init.body)).toContain('fb_dtsg=T1');
    expect(storage.m.get('www-claim-v2')).toBe('hmac.AR3');
  });

  it('asks for posts like the website does', async () => {
    const calls: { url: string; init: RequestInit }[] = [];
    const a = createIgApi({
      base: 'https://ig.test',
      cookie: () => COOKIE,
      fetch: (async (url: string, init: RequestInit) => {
        calls.push({ url, init });
        if (url.endsWith('/')) return new Response(PAGE);
        return new Response(
          'for (;;);{"data":{"xdt_api__v1__feed__user_timeline_graphql_connection":{"edges":[{"node":{"pk":"5","code":"x","taken_at":7}}],"page_info":{"has_next_page":false,"end_cursor":"z"}}}}',
        );
      }) as unknown as typeof fetch,
    });
    expect(await a.lastPost('someone')).toBe(7000);
    const form = new URLSearchParams(String(calls[1].init.body));
    expect(calls[1].url).toBe('https://ig.test/api/graphql');
    expect(calls[1].init.headers).toMatchObject({ 'x-fb-lsd': 'L1', 'x-csrftoken': 'tok123' });
    expect(form.get('fb_dtsg')).toBe('T1');
    expect(JSON.parse(form.get('variables')!)).toMatchObject({ username: 'someone', data: { count: 12 } });
    expect(JSON.parse(form.get('variables')!)).not.toHaveProperty('after');
  });

  const askProfile = (...answers: unknown[]) => {
    const urls: string[] = [];
    const a = createIgApi({
      base: 'https://ig.test',
      cookie: () => COOKIE,
      fetch: (async (url: string) => {
        urls.push(url);
        return url.endsWith('/') ? new Response(PAGE) : new Response(JSON.stringify(answers.length > 1 ? answers.shift() : answers[0]));
      }) as unknown as typeof fetch,
    });
    return { urls, result: a.profile('7') };
  };
  const full = { pk: '7', username: 'u', media_count: 0, follower_count: 1, following_count: 2 };

  it('loads new form tokens once when the old ones have expired', async () => {
    const { urls, result } = askProfile({ error: 1357004, errorSummary: 'Sorry' }, { data: { user: full } });
    expect((await result).posts).toBe(0);
    expect(urls.filter((u) => u.endsWith('/'))).toHaveLength(2);
  });

  it('calls a profile gone only on a clean empty answer', async () => {
    expect(await kindOf(askProfile({ data: { user: null } }).result)).toBe('not_found');
    expect(await kindOf(askProfile({ data: { user: null }, errors: [{ message: 'execution error' }] }).result)).toBe('unknown');
    expect(await kindOf(askProfile({ data: { user: { ...full, media_count: undefined } } }).result)).toBe('unknown');
    expect(await kindOf(askProfile({ errors: [{ message: 'Rate limit exceeded' }] }).result)).toBe('rate_limit');
  });

  const json = (status: number, body: unknown) => () => new Response(JSON.stringify(body), { status });
  const run = async (respond: () => Response, call: (a: IgApi) => Promise<unknown> = (a) => a.followers('1')) =>
    kindOf(call(createIgApi({ fetch: capture(respond).f, cookie: () => COOKIE })));

  it.each([
    ['429', json(429, { message: 'rate limited', status: 'fail' }), 'rate_limit'],
    ['please wait on 400', json(400, { message: 'Please wait a few minutes before you try again.', status: 'fail' }), 'rate_limit'],
    ['please wait on 401', json(401, { message: 'Please wait a few minutes before you try again.', require_login: true }), 'rate_limit'],
    ['feedback_required', json(400, { message: 'feedback_required', status: 'fail' }), 'feedback_required'],
    ['spam flag', json(400, { message: 'Try again later', spam: true, status: 'fail' }), 'feedback_required'],
    ['checkpoint_required', json(400, { message: 'checkpoint_required', status: 'fail' }), 'checkpoint'],
    ['checkpoint_url', json(400, { message: 'challenge', checkpoint_url: '/challenge/1/', status: 'fail' }), 'checkpoint'],
    ['login_required 403', json(403, { message: 'login_required', status: 'fail' }), 'login_required'],
    ['require_login 401', json(401, { message: 'Unauthorized', require_login: true }), 'login_required'],
    ['404', json(404, { message: 'Not found', status: 'fail' }), 'not_found'],
    ['404 web page', () => new Response('<html>Page Not Found</html>', { status: 404 }), 'unavailable'],
    ['500', () => new Response('oops', { status: 500 }), 'unknown'],
    ['status fail on 200', json(200, { status: 'fail', message: 'odd' }), 'unknown'],
    ['html on 200', () => new Response('<html></html>', { status: 200 }), 'unavailable'],
  ] as const)('maps %s', async (_name, respond, kind) => {
    expect(await run(respond)).toBe(kind);
  });

  it('maps a redirect to the login page', async () => {
    const fake = (async () => ({
      status: 200,
      ok: true,
      redirected: true,
      url: 'https://www.instagram.com/accounts/login/?next=%2F',
      headers: new Headers(),
      text: async () => '<html>login</html>',
    })) as unknown as typeof fetch;
    const a = createIgApi({ fetch: fake, cookie: () => COOKIE });
    expect(await kindOf(a.followers('1'))).toBe('login_required');
  });

  it('maps a thrown fetch to network', async () => {
    const a = createIgApi({
      fetch: (async () => {
        throw new TypeError('Failed to fetch');
      }) as unknown as typeof fetch,
      cookie: () => COOKIE,
    });
    expect(await kindOf(a.friendship('1'))).toBe('network');
  });

  it('treats an action without status ok as a failure', async () => {
    const { f } = capture((url) => new Response(url === 'https://ig.test/' ? PAGE : '{"status":"pending"}'));
    const a = createIgApi({ base: 'https://ig.test', fetch: f, cookie: () => COOKIE });
    await expect(a.act('follow', '1')).rejects.toMatchObject({ kind: 'unknown', message: 'follow was not accepted' });
  });

  it('repeats an action once with a new token when Instagram answers with a web page', async () => {
    let posts = 0;
    const { calls, f } = capture((url) => new Response(url === 'https://ig.test/' ? PAGE : ++posts === 1 ? '<html></html>' : '{"status":"ok"}'));
    await createIgApi({ base: 'https://ig.test', fetch: f, cookie: () => COOKIE }).act('remove_follower', '1');
    expect(calls).toHaveLength(4);

    const never = capture((url) => new Response(url === 'https://ig.test/' ? PAGE : '<html></html>'));
    expect(await kindOf(createIgApi({ base: 'https://ig.test', fetch: never.f, cookie: () => COOKIE }).act('remove_follower', '1'))).toBe('unavailable');
    expect(never.calls).toHaveLength(4);
  });

  it('only blocking kinds stop work', () => {
    expect(mapIgError({ status: 429 }, {})?.isBlocking).toBe(true);
    expect(mapIgError({ status: 404 }, {})?.isBlocking).toBe(false);
    expect(mapIgError({ status: 200 }, { status: 'ok' })).toBeNull();
  });
});
