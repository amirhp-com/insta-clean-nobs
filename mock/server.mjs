// Local stand-in for Instagram's private web API. Zero dependencies.
//   npm run mock                      -> http://localhost:8787
//   PORT=9000 MOCK_RATE_LIMIT_AFTER=20 npm run mock
// Knobs (env, or query on /__mock/reset and /__mock/config):
//   MOCK_RATE_LIMIT_AFTER=N      actions answer 429 after N action calls
//   MOCK_READ_RATE_LIMIT_AFTER=N reads answer 429 after N read calls
//   MOCK_FEEDBACK=1              actions answer feedback_required
//   MOCK_SILENT=1                actions answer ok but change nothing
//   MOCK_CHECKPOINT=1            every call answers checkpoint_required
//   MOCK_LOGGED_OUT=1            every call answers login_required
//   MOCK_LATENCY_MS=N            delay every answer
//   MOCK_SEED=N                  dataset seed

import http from 'node:http';
import { pathToFileURL } from 'node:url';
import { VIEWER_ID, avatarUrl, buildDataset } from './data.mjs';

const ALLOWED_ORIGINS = new Set(['http://localhost:5173', 'http://127.0.0.1:5173']);
const LIST_PAGE = 50;
const FEED_PAGE = 12;
const COMMENT_PAGE = 15;
const VIEWER_PAGE = 50;
const INBOX_PAGE = 20;

const num = (v) => (v === undefined || v === null || v === '' ? undefined : Number(v));
const flag = (v) => v === '1' || v === 'true' || v === true;

export function knobsFromEnv(env = process.env) {
  return {
    rateLimitAfter: num(env.MOCK_RATE_LIMIT_AFTER),
    readRateLimitAfter: num(env.MOCK_READ_RATE_LIMIT_AFTER),
    feedback: flag(env.MOCK_FEEDBACK),
    silent: flag(env.MOCK_SILENT),
    checkpoint: flag(env.MOCK_CHECKPOINT),
    loggedOut: flag(env.MOCK_LOGGED_OUT),
    latencyMs: num(env.MOCK_LATENCY_MS) ?? 0,
    seed: num(env.MOCK_SEED) ?? 20240611,
  };
}

function knobsFromQuery(q, base) {
  const out = { ...base };
  const map = {
    rateLimitAfter: ['rateLimitAfter', 'MOCK_RATE_LIMIT_AFTER'],
    readRateLimitAfter: ['readRateLimitAfter', 'MOCK_READ_RATE_LIMIT_AFTER'],
    latencyMs: ['latencyMs', 'MOCK_LATENCY_MS'],
    seed: ['seed', 'MOCK_SEED'],
  };
  for (const [key, names] of Object.entries(map)) {
    for (const n of names) if (q.has(n)) out[key] = num(q.get(n));
  }
  const flags = {
    feedback: ['feedback', 'MOCK_FEEDBACK'],
    silent: ['silent', 'MOCK_SILENT'],
    checkpoint: ['checkpoint', 'MOCK_CHECKPOINT'],
    loggedOut: ['loggedOut', 'MOCK_LOGGED_OUT'],
  };
  for (const [key, names] of Object.entries(flags)) {
    for (const n of names) if (q.has(n)) out[key] = flag(q.get(n));
  }
  return out;
}

/**
 * Create the mock without listening. Tests call listen(0) and read the port back.
 * @param {Partial<ReturnType<typeof knobsFromEnv>> & { now?: number }} options
 */
export function createMockServer(options = {}) {
  let knobs = { ...knobsFromEnv({}), ...options };
  let world = buildDataset({ seed: knobs.seed, now: options.now });
  let actionCalls = 0;
  let readCalls = 0;

  const reset = (next = {}) => {
    knobs = { ...knobs, ...next };
    world = buildDataset({ seed: knobs.seed, now: options.now });
    actionCalls = 0;
    readCalls = 0;
  };

  const user = (id) => (id === VIEWER_ID ? world.viewer : world.users.get(id));

  const listUser = (u) => ({
    pk: u.id,
    pk_id: u.id,
    id: u.id,
    username: u.username,
    full_name: u.fullName,
    is_private: u.isPrivate,
    is_verified: u.isVerified,
    profile_pic_url: avatarUrl(u),
    has_anonymous_profile_picture: u.defaultPic,
  });

  const followerCount = (u) => (u.id === VIEWER_ID ? world.followers.length : u.followers);
  const followingCount = (u) => (u.id === VIEWER_ID ? world.following.length : u.following);

  const page = (ids, offset, size) => {
    const slice = ids.slice(offset, offset + size);
    const next = offset + size < ids.length ? String(offset + size) : undefined;
    return { slice, next };
  };

  function webProfile(username) {
    const id = username === world.viewer.username ? VIEWER_ID : world.byName.get(username);
    const u = id && user(id);
    if (!u || u.deactivated || world.blocked.has(id)) return null;
    const followedByViewer = world.followingSet.has(id);
    const visible = !u.isPrivate || followedByViewer || id === VIEWER_ID;
    const posts = id === VIEWER_ID ? world.media.length : u.posts;
    return {
      id: u.id,
      username: u.username,
      full_name: u.fullName,
      biography: u.bio,
      external_url: u.externalUrl || null,
      is_private: u.isPrivate,
      is_verified: u.isVerified,
      is_business_account: u.isBusiness,
      profile_pic_url: avatarUrl(u),
      profile_pic_url_hd: avatarUrl(u),
      edge_followed_by: { count: followerCount(u) },
      edge_follow: { count: followingCount(u) },
      edge_owner_to_timeline_media: {
        count: posts,
        edges: visible ? u.postTimes.map((t) => ({ node: { taken_at_timestamp: Math.floor(t / 1000) } })) : [],
      },
      followed_by_viewer: followedByViewer,
      follows_viewer: world.followerSet.has(id),
      blocked_by_viewer: world.blocked.has(id),
    };
  }

  function friendship(id) {
    const u = user(id);
    return {
      following: world.followingSet.has(id),
      followed_by: world.followerSet.has(id),
      blocking: world.blocked.has(id),
      outgoing_request: world.requested.has(id),
      incoming_request: false,
      is_private: !!u?.isPrivate,
      muting: false,
      is_restricted: false,
    };
  }

  const removeFrom = (list, set, id) => {
    if (!set.has(id)) return;
    set.delete(id);
    const i = list.indexOf(id);
    if (i >= 0) list.splice(i, 1);
  };

  function applyAction(type, id) {
    const u = user(id);
    if (!u || id === VIEWER_ID) return false;
    switch (type) {
      case 'remove_follower':
        removeFrom(world.followers, world.followerSet, id);
        break;
      case 'unfollow':
        removeFrom(world.following, world.followingSet, id);
        world.requested.delete(id);
        break;
      case 'follow':
        if (world.blocked.has(id)) return false;
        if (u.isPrivate) world.requested.add(id);
        else if (!world.followingSet.has(id)) {
          world.followingSet.add(id);
          world.following.unshift(id);
        }
        break;
      case 'block':
        removeFrom(world.followers, world.followerSet, id);
        removeFrom(world.following, world.followingSet, id);
        world.requested.delete(id);
        world.blocked.add(id);
        break;
      case 'unblock':
        world.blocked.delete(id);
        break;
      default:
        return false;
    }
    return true;
  }

  const ok = (body) => [200, { ...body, status: 'ok' }];
  const fail = (code, message, extra = {}) => [code, { message, status: 'fail', ...extra }];

  function route(method, url, headers) {
    const p = url.pathname;
    const q = url.searchParams;
    let m;

    if (p === '/__mock/reset') {
      reset(knobsFromQuery(q, {}));
      return ok({ knobs });
    }
    if (p === '/__mock/config') {
      knobs = knobsFromQuery(q, knobs);
      return ok({ knobs });
    }
    if (p === '/__mock/state') {
      return ok({
        knobs,
        actionCalls,
        readCalls,
        followers: world.followers.length,
        following: world.following.length,
        blocked: world.blocked.size,
      });
    }

    if (!p.startsWith('/api/v1/')) return fail(404, 'Page not found');
    if (!headers['x-ig-app-id']) return fail(400, 'useragent mismatch');
    if (knobs.loggedOut) return fail(403, 'login_required', { require_login: true });
    if (knobs.checkpoint) {
      return fail(400, 'checkpoint_required', { checkpoint_url: '/challenge/action/mock/', lock: true });
    }

    if (method === 'POST' && (m = p.match(/^\/api\/v1\/web\/friendships\/(\d+)\/(remove_follower|unfollow|follow|block|unblock)\/$/))) {
      if (!headers['x-csrftoken']) return fail(403, 'CSRF token missing or incorrect');
      actionCalls++;
      if (knobs.rateLimitAfter !== undefined && actionCalls > knobs.rateLimitAfter) {
        return fail(429, 'Please wait a few minutes before you try again.', { require_login: true });
      }
      if (knobs.feedback) {
        return fail(400, 'feedback_required', {
          spam: true,
          feedback_title: 'Try Again Later',
          feedback_message: 'We restrict certain activity to protect our community.',
        });
      }
      const [, id, type] = m;
      if (!user(id)) return fail(404, 'User not found');
      if (!knobs.silent) applyAction(type, id);
      return ok({ friendship_status: friendship(id) });
    }
    if (method !== 'GET') return fail(405, 'Method not allowed');

    readCalls++;
    if (knobs.readRateLimitAfter !== undefined && readCalls > knobs.readRateLimitAfter) {
      return fail(429, 'Please wait a few minutes before you try again.', { require_login: true });
    }

    if (p === '/api/v1/accounts/current_user/') {
      return ok({ user: { ...listUser(world.viewer), biography: world.viewer.bio } });
    }
    if ((m = p.match(/^\/api\/v1\/users\/(\d+)\/info\/$/))) {
      const u = user(m[1]);
      if (!u || u.deactivated) return fail(404, 'User not found');
      return ok({
        user: { ...listUser(u), follower_count: followerCount(u), following_count: followingCount(u), media_count: u.posts ?? world.media.length },
      });
    }
    if (p === '/api/v1/users/web_profile_info/') {
      const data = webProfile(q.get('username') ?? '');
      if (!data) return [404, { data: { user: null }, status: 'ok' }];
      return ok({ data: { user: data } });
    }
    if ((m = p.match(/^\/api\/v1\/friendships\/(\d+)\/(followers|following)\/$/))) {
      const [, id, which] = m;
      if (id !== VIEWER_ID) return ok({ users: [], big_list: false, page_size: LIST_PAGE });
      const ids = which === 'followers' ? world.followers : world.following;
      const size = Math.min(Number(q.get('count')) || LIST_PAGE, 200);
      const { slice, next } = page(ids, Number(q.get('max_id')) || 0, size);
      return ok({
        users: slice.map((uid) => listUser(user(uid))),
        big_list: !!next,
        page_size: size,
        has_more: !!next,
        ...(next ? { next_max_id: next } : {}),
      });
    }
    if ((m = p.match(/^\/api\/v1\/feed\/user\/(\d+)\/$/))) {
      if (m[1] !== VIEWER_ID) return ok({ items: [], num_results: 0, more_available: false });
      const { slice, next } = page(world.media, Number(q.get('max_id')) || 0, FEED_PAGE);
      return ok({
        items: slice.map((x) => ({
          pk: x.pk,
          id: `${x.pk}_${VIEWER_ID}`,
          code: x.code,
          taken_at: Math.floor(x.takenAt / 1000),
          media_type: 1,
          like_count: x.likers.length,
          comment_count: x.comments.length,
        })),
        num_results: slice.length,
        more_available: !!next,
        ...(next ? { next_max_id: next } : {}),
      });
    }
    if ((m = p.match(/^\/api\/v1\/media\/(\d+)(?:_\d+)?\/likers\/$/))) {
      const x = world.media.find((it) => it.pk === m[1]);
      if (!x) return fail(404, 'Media not found or unavailable');
      return ok({ users: x.likers.map((uid) => listUser(user(uid))), user_count: x.likers.length });
    }
    if ((m = p.match(/^\/api\/v1\/media\/(\d+)(?:_\d+)?\/comments\/$/))) {
      const x = world.media.find((it) => it.pk === m[1]);
      if (!x) return fail(404, 'Media not found or unavailable');
      const { slice, next } = page(x.comments, Number(q.get('min_id')) || 0, COMMENT_PAGE);
      return ok({
        comments: slice.map((c, i) => ({
          pk: `${x.pk}${i}`,
          text: c.text,
          created_at: Math.floor(c.at / 1000),
          user: listUser(user(c.userId)),
        })),
        comment_count: x.comments.length,
        ...(next ? { next_min_id: next, has_more_headload_comments: true } : {}),
      });
    }
    if (p === '/api/v1/feed/reels_media/') {
      const ids = (q.get('reel_ids') ?? '').split(',');
      const reels = {};
      if (ids.includes(VIEWER_ID) && world.stories.length) {
        reels[VIEWER_ID] = {
          id: VIEWER_ID,
          user: listUser(world.viewer),
          items: world.stories.map((s) => ({
            pk: s.pk,
            id: `${s.pk}_${VIEWER_ID}`,
            taken_at: Math.floor(s.takenAt / 1000),
            viewer_count: s.viewers.length,
          })),
        };
      }
      return ok({ reels, reels_media: Object.values(reels) });
    }
    if ((m = p.match(/^\/api\/v1\/media\/(\d+)(?:_\d+)?\/list_reel_media_viewer\/$/))) {
      const s = world.stories.find((it) => it.pk === m[1]);
      if (!s) return fail(404, 'Media not found or unavailable');
      const { slice, next } = page(s.viewers, Number(q.get('max_id')) || 0, VIEWER_PAGE);
      return ok({
        users: slice.map((uid) => listUser(user(uid))),
        user_count: s.viewers.length,
        ...(next ? { next_max_id: next } : {}),
      });
    }
    if (p === '/api/v1/direct_v2/inbox/') {
      const size = Math.min(Number(q.get('limit')) || INBOX_PAGE, 50);
      const { slice, next } = page(world.threads, Number(q.get('cursor')) || 0, size);
      return ok({
        inbox: {
          threads: slice.map((t) => ({
            thread_id: t.id,
            users: t.userIds.map((uid) => listUser(user(uid))),
            is_group: t.userIds.length > 1,
            last_activity_at: t.lastActivityAt * 1000,
          })),
          has_older: !!next,
          ...(next ? { oldest_cursor: next } : {}),
        },
      });
    }
    if ((m = p.match(/^\/api\/v1\/friendships\/show\/(\d+)\/$/))) {
      if (!user(m[1])) return fail(404, 'User not found');
      return ok(friendship(m[1]));
    }
    return fail(404, 'Page not found');
  }

  const server = http.createServer((req, res) => {
    const origin = req.headers.origin;
    const cors = {};
    if (origin && ALLOWED_ORIGINS.has(origin)) {
      cors['access-control-allow-origin'] = origin;
      cors['access-control-allow-credentials'] = 'true';
      cors['access-control-allow-methods'] = 'GET, POST, OPTIONS';
      cors['access-control-allow-headers'] =
        'content-type, x-ig-app-id, x-csrftoken, x-requested-with, x-asbd-id, x-ig-www-claim';
      cors['access-control-expose-headers'] = 'x-ig-set-www-claim';
      cors['vary'] = 'Origin';
    }
    if (req.method === 'OPTIONS') {
      res.writeHead(204, cors);
      res.end();
      return;
    }
    // drain the body; actions only need the path
    req.resume();
    req.on('end', () => {
      const url = new URL(req.url ?? '/', 'http://mock.local');
      let status;
      let body;
      try {
        [status, body] = route(req.method ?? 'GET', url, req.headers);
      } catch (e) {
        [status, body] = fail(500, String(e?.message ?? e));
      }
      const send = () => {
        res.writeHead(status, {
          ...cors,
          'content-type': 'application/json; charset=utf-8',
          'cache-control': 'no-store',
          'x-ig-set-www-claim': 'hmac.mock-claim',
          // the client reads the viewer id and csrf token from cookies, like on instagram.com
          'set-cookie': [`ds_user_id=${VIEWER_ID}; Path=/; SameSite=Lax`, 'csrftoken=mockcsrftoken; Path=/; SameSite=Lax'],
        });
        res.end(JSON.stringify(body));
      };
      if (knobs.latencyMs > 0) setTimeout(send, knobs.latencyMs);
      else send();
    });
  });

  return {
    server,
    get world() {
      return world;
    },
    get knobs() {
      return knobs;
    },
    reset,
    configure(next) {
      knobs = { ...knobs, ...next };
    },
    listen(port = 8787, host) {
      return new Promise((resolve, reject) => {
        server.once('error', reject);
        server.listen(port, host, () => resolve(server.address().port));
      });
    },
    close() {
      return new Promise((resolve) => {
        server.closeAllConnections?.();
        server.close(() => resolve());
      });
    },
  };
}

const isMain = process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href;
if (isMain) {
  const mock = createMockServer(knobsFromEnv());
  const port = Number(process.env.PORT) || 8787;
  mock.listen(port).then((p) => {
    const w = mock.world;
    console.log(`mock instagram on http://localhost:${p}  (${w.followers.length} followers, ${w.following.length} following)`);
  });
}
