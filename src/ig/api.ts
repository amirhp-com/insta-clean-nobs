import { IgError } from '../types';
import type { ActionType, FriendshipStatus, IgApi, ListUser, Page, ProfileInfo, UserId } from '../types';
import { DEFAULT_PIC_MARK, IG_APP_ID, IG_ASBD_ID, paths } from './endpoints';
import { queryError, queryForm, tokenForm, tokensFromHtml, tokensFromPage, type QueryName, type Tokens } from './web';

export interface IgApiOptions {
  /** origin to call, default '' (same origin, i.e. https://www.instagram.com). Tests and the dev page point it at the mock server. */
  base?: string;
  fetch?: typeof fetch;
  /** cookie string source, defaults to document.cookie */
  cookie?: () => string;
  /** storage for the www-claim header, defaults to sessionStorage */
  storage?: Pick<Storage, 'getItem' | 'setItem'>;
}

type Json = any;

const CLAIM_KEY = 'www-claim-v2';

const readCookie = (src: string, name: string): string | undefined => {
  for (const part of src.split(';')) {
    const i = part.indexOf('=');
    if (i < 0) continue;
    if (part.slice(0, i).trim() === name) return decodeURIComponent(part.slice(i + 1).trim());
  }
  return undefined;
};

const defaultStorage = (): Pick<Storage, 'getItem' | 'setItem'> | undefined => {
  try {
    return typeof sessionStorage !== 'undefined' ? sessionStorage : undefined;
  } catch {
    return undefined;
  }
};

/** Map a finished response to an IgError, or null when it is a success. */
export function mapIgError(res: { status: number; redirected?: boolean; url?: string }, data: Json, text = ''): IgError | null {
  const status = res.status;
  const msg = typeof data?.message === 'string' ? data.message : '';
  const ok = status >= 200 && status < 300;
  const sample = msg || (data ? '' : text.slice(0, 300));

  if (status === 429 || /please wait a few minutes/i.test(sample)) {
    return new IgError('rate_limit', msg || 'Too many requests', status);
  }
  if (msg === 'feedback_required' || data?.spam === true) {
    return new IgError('feedback_required', data?.feedback_message || msg || 'Action blocked', status);
  }
  if (msg === 'checkpoint_required' || data?.checkpoint_url) {
    return new IgError('checkpoint', msg || 'Checkpoint required', status);
  }
  const loginRedirect = !!res.redirected && /\/accounts\/login/.test(res.url ?? '');
  if (
    loginRedirect ||
    msg === 'login_required' ||
    ((status === 401 || status === 403) && (/login_required/.test(sample) || data?.require_login === true))
  ) {
    return new IgError('login_required', msg || 'Login required', status);
  }
  // a missing account answers in JSON, a retired address with a web page
  if (status === 404 && !data) return new IgError('unavailable', 'Instagram no longer offers this', status);
  if (status === 404) return new IgError('not_found', msg || 'Not found', status);
  if (!ok || data?.status === 'fail') return new IgError('unknown', msg || `HTTP ${status}`, status);
  if (data === null || data === undefined) return new IgError('unavailable', 'Instagram answered with a web page', status);
  return null;
}

const idOf = (u: Json): string => String(u?.pk ?? u?.pk_id ?? u?.id ?? '');

const isDefaultPic = (url: string, anon?: boolean): boolean => !!anon || url.includes(DEFAULT_PIC_MARK);

export const toListUser = (u: Json): ListUser => {
  const picUrl = String(u?.profile_pic_url ?? '');
  return {
    id: idOf(u),
    username: String(u?.username ?? ''),
    fullName: String(u?.full_name ?? ''),
    isPrivate: !!u?.is_private,
    isVerified: !!u?.is_verified,
    picUrl,
    defaultPic: isDefaultPic(picUrl, u?.has_anonymous_profile_picture),
  };
};

const users = (list: Json): ListUser[] =>
  Array.isArray(list) ? list.map(toListUser).filter((u) => u.id) : [];

const cursor = (v: Json): string | undefined =>
  v === null || v === undefined || v === '' ? undefined : String(v);

/** The real Instagram web API client. Paths live in ./endpoints; nothing here retries, callers own pacing. */
export function createIgApi(opts: IgApiOptions = {}): IgApi {
  const base = (opts.base ?? '').replace(/\/$/, '');
  const doFetch: typeof fetch = opts.fetch ?? ((input, init) => globalThis.fetch(input, init));
  const getCookies = opts.cookie ?? (() => (typeof document !== 'undefined' ? document.cookie : ''));
  const storage = opts.storage ?? defaultStorage();

  const headers = (post: boolean): Record<string, string> => {
    const h: Record<string, string> = {
      'x-ig-app-id': IG_APP_ID,
      'x-csrftoken': readCookie(getCookies(), 'csrftoken') ?? '',
      'x-requested-with': 'XMLHttpRequest',
      'x-asbd-id': IG_ASBD_ID,
      'x-ig-www-claim': storage?.getItem(CLAIM_KEY) || '0',
    };
    if (post) h['content-type'] = 'application/x-www-form-urlencoded';
    return h;
  };

  async function call(path: string, form?: Record<string, string>, extra?: Record<string, string>): Promise<Json> {
    const post = !!form;
    const at = (e: IgError): IgError => {
      e.path = path.split('?')[0].replace(/\/\d+(?=\/)/g, '/{id}');
      return e;
    };
    let res: Response;
    try {
      res = await doFetch(base + path, {
        method: post ? 'POST' : 'GET',
        credentials: 'include',
        headers: { ...headers(post), ...extra },
        body: post ? new URLSearchParams(form).toString() : undefined,
      });
    } catch (e) {
      throw at(new IgError('network', e instanceof Error ? e.message : 'Network error'));
    }
    let text = '';
    try {
      text = await res.text();
    } catch {
      throw at(new IgError('network', 'Connection dropped while reading the response', res.status));
    }
    let data: Json = null;
    try {
      data = text ? JSON.parse(text.replace(/^for \(;;\);/, '')) : null;
    } catch {}
    const claim = res.headers?.get?.('x-ig-set-www-claim');
    if (claim) {
      try {
        storage?.setItem(CLAIM_KEY, claim);
      } catch {}
    }
    const err = mapIgError(res, data, text);
    if (err) throw at(err);
    return data;
  }

  let tokens: Tokens | null = null;

  /** read the form tokens from a freshly loaded page */
  async function loadTokens(): Promise<Tokens> {
    let res: Response;
    let html = '';
    try {
      res = await doFetch(`${base}/`, { credentials: 'include', headers: { accept: 'text/html' } });
      html = await res.text();
    } catch (e) {
      throw new IgError('network', e instanceof Error ? e.message : 'Network error');
    }
    const found = tokensFromHtml(html);
    if (found) return found;
    throw (res.ok && !res.redirected ? null : mapIgError(res, null, html)) ?? new IgError('unknown', 'No form token on the page', res.status);
  }

  const getTokens = async (fresh: boolean): Promise<Tokens> =>
    fresh ? loadTokens() : ((base ? null : tokensFromPage()) ?? tokens ?? loadTokens());

  /** a query of Instagram's own website; tokens expire, so one failure is retried with new ones */
  async function query(name: QueryName, variables: Record<string, unknown>): Promise<Json> {
    for (let fresh = false; ; fresh = true) {
      try {
        tokens = await getTokens(fresh);
        const data = await call(paths.graphql(), queryForm(name, variables, tokens), {
          'x-fb-friendly-name': name,
          ...(tokens.lsd ? { 'x-fb-lsd': tokens.lsd } : {}),
        });
        const err = queryError(data);
        if (err) throw err;
        return data;
      } catch (e) {
        if (e instanceof IgError) e.path ??= paths.graphql();
        if (e instanceof IgError && e.path === paths.graphql()) e.path = `${e.path} ${name}`;
        if (fresh || !(e instanceof IgError) || e.isBlocking) throw e;
      }
    }
  }

  const names = new Map<UserId, string>();

  async function webProfile(id: UserId): Promise<Json> {
    const data = await query('PolarisProfilePageContentQuery', { enable_integrity_filters: true, id });
    const user = data.data.user;
    if (!user) {
      // only a clean empty answer means the account is gone
      if (user === null && !data.errors?.length) throw new IgError('not_found', 'No such profile', 404);
      throw new IgError('unknown', data.errors?.[0]?.message ?? 'The answer had no profile', 200);
    }
    if (user.username) names.set(id, String(user.username));
    return user;
  }

  async function posts(username: string, after?: string): Promise<Page<{ id: string; code: string; takenAt: number }>> {
    const count = 12;
    const data = await query('PolarisProfilePostsQuery', {
      data: {
        count,
        include_reel_media_seen_timestamp: true,
        include_relationship_info: true,
        latest_besties_reel_media: true,
        latest_reel_media: true,
      },
      username,
      ...(after ? { after, before: null, first: count, last: null } : {}),
    });
    const list = data.data.xdt_api__v1__feed__user_timeline_graphql_connection;
    if (!Array.isArray(list?.edges)) throw new IgError('unknown', 'The answer had no posts', 200);
    const items = list.edges
      .map((e: Json) => ({
        id: String(e?.node?.pk ?? e?.node?.id ?? '').split('_')[0],
        code: String(e?.node?.code ?? ''),
        takenAt: Number(e?.node?.taken_at ?? 0) * 1000,
      }))
      .filter((m: { id: string }) => m.id);
    return { items, next: list.page_info?.has_next_page ? cursor(list.page_info.end_cursor) : undefined };
  }

  const listPage = (data: Json): Page<ListUser> => ({ items: users(data?.users), next: cursor(data?.next_max_id) });

  return {
    async viewer() {
      let id = readCookie(getCookies(), 'ds_user_id');
      let username: string | undefined;
      if (!id) {
        const me = await call(paths.currentUser());
        id = idOf(me?.user);
        username = me?.user?.username;
        if (!id) throw new IgError('login_required', 'Not logged in');
      }
      // only the id is needed to read the lists; the name and counts are for display,
      // so a refused profile request must not hold up the whole scan
      let info: Json;
      try {
        info = await webProfile(id);
      } catch (e) {
        if (e instanceof IgError && (e.kind === 'login_required' || e.kind === 'checkpoint')) throw e;
      }
      const count = (v: Json): number | undefined => (typeof v === 'number' ? v : undefined);
      return {
        id,
        username: username ?? String(info?.username ?? ''),
        followers: count(info?.follower_count),
        following: count(info?.following_count),
      };
    },

    async followers(userId, after) {
      return listPage(await call(paths.followers(userId, after)));
    },

    async following(userId, after) {
      return listPage(await call(paths.following(userId, after)));
    },

    async profile(userId) {
      const u = await webProfile(userId);
      const num = (v: Json): number => {
        // a missing count must never read as "0 posts"
        if (typeof v !== 'number') throw new IgError('unknown', 'The profile came without its counts', 200);
        return v;
      };
      const info: ProfileInfo & ListUser = {
        ...toListUser(u),
        posts: num(u.media_count),
        followers: num(u.follower_count),
        following: num(u.following_count),
        bio: String(u.biography ?? ''),
        externalUrl: String(u.external_url ?? ''),
        postsVisible: !u.is_private || !!u.friendship_status?.following,
        isBusiness: !!u.is_business,
      };
      return info;
    },

    async lastPost(username) {
      const times = (await posts(username)).items.map((m) => m.takenAt).filter(Boolean);
      return times.length ? Math.max(...times) : undefined;
    },

    async myMedia(userId, after) {
      const username = names.get(userId) ?? String((await webProfile(userId)).username);
      return posts(username, after);
    },

    async likers(mediaId) {
      return users((await call(paths.likers(mediaId)))?.users);
    },

    async comments(mediaId, after) {
      const data = await call(paths.comments(mediaId, after));
      const items = (Array.isArray(data?.comments) ? data.comments : [])
        .filter((c: Json) => c?.user)
        .map((c: Json) => ({ user: toListUser(c.user), at: Number(c.created_at ?? c.created_at_utc ?? 0) * 1000 }));
      return { items, next: cursor(data?.next_min_id) };
    },

    async storyViewers(userId) {
      const data = await query('PolarisStoriesV3ReelPageStandaloneQuery', { reel_ids_arr: [userId], is_highlight: false });
      const reels = data.data.xdt_api__v1__feed__reels_media?.reels_media ?? [];
      const reel = reels.find((r: Json) => idOf(r?.user) === userId || String(r?.id) === userId);
      const seen = new Map<UserId, ListUser>();
      for (const item of reel?.items ?? []) {
        const pk = String(item?.pk ?? '').split('_')[0];
        if (!pk) continue;
        let next: string | undefined;
        do {
          const page = await call(paths.storyViewers(pk, next));
          for (const u of users(page?.users)) seen.set(u.id, u);
          const n = cursor(page?.next_max_id);
          next = n && n !== next ? n : undefined;
        } while (next);
      }
      return [...seen.values()];
    },

    async dmThreads(after) {
      const data = await call(paths.inbox(after));
      const inbox = data?.inbox ?? {};
      const items = (Array.isArray(inbox.threads) ? inbox.threads : []).map((t: Json) => ({
        userIds: (t?.users ?? []).map(idOf).filter(Boolean) as UserId[],
        lastActivityAt: Math.floor(Number(t?.last_activity_at ?? 0) / 1000),
      }));
      return { items, next: inbox.has_older ? cursor(inbox.oldest_cursor) : undefined };
    },

    async friendship(userId): Promise<FriendshipStatus> {
      const d = await call(paths.friendship(userId));
      return {
        following: !!d?.following,
        followedBy: !!d?.followed_by,
        blocking: !!d?.blocking,
        outgoingRequest: !!d?.outgoing_request,
      };
    },

    async act(type: ActionType, userId) {
      const send = async (fresh: boolean): Promise<Json> => {
        tokens = await getTokens(fresh);
        const data = await call(
          paths.action(type, userId),
          { container_module: 'profile', nav_chain: 'PolarisProfilePostsTabRoot:profilePage:1:via_cold_start', user_id: userId, ...tokenForm(tokens) },
          tokens.lsd ? { 'x-fb-lsd': tokens.lsd } : undefined,
        );
        // the website's own error answer: most often "You can't use this feature at the moment", a temporary block
        if (data?.error) {
          const why = [data.errorSummary, data.errorDescription].filter(Boolean).join(': ') || `error ${data.error}`;
          throw new IgError('feedback_required', String(why).slice(0, 200), 200);
        }
        return data;
      };
      let data: Json;
      try {
        data = await send(false);
      } catch (e) {
        // a web page instead of an answer means nothing was done, usually because the form token was too old
        if (!(e instanceof IgError) || e.kind !== 'unavailable') throw e;
        data = await send(true);
      }
      if (data?.status !== 'ok') throw new IgError('unknown', data?.message || `${type} was not accepted`);
    },
  };
}
