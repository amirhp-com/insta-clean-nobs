import { IgError } from '../types';
import type { ActionType, FriendshipStatus, IgApi, ListUser, Page, ProfileInfo, UserId } from '../types';
import { DEFAULT_PIC_MARK, IG_APP_ID, IG_ASBD_ID, paths } from './endpoints';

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
  if (status === 404) return new IgError('not_found', msg || 'Not found', status);
  if (!ok || data?.status === 'fail') return new IgError('unknown', msg || `HTTP ${status}`, status);
  if (data === null || data === undefined) return new IgError('unknown', 'Response was not JSON', status);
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

  async function call(path: string, form?: Record<string, string>): Promise<Json> {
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
        headers: headers(post),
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
      data = text ? JSON.parse(text) : null;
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

  async function webProfile(username: string): Promise<Json> {
    const data = await call(paths.webProfileInfo(username));
    const user = data?.data?.user;
    if (!user) throw new IgError('not_found', `No profile for ${username}`, 404);
    return user;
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
        info = (await call(paths.userInfo(id)))?.user;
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

    async profile(username) {
      const u = await webProfile(username);
      const media = u.edge_owner_to_timeline_media ?? {};
      const postsVisible = !u.is_private || !!u.followed_by_viewer;
      let lastPostAt: number | undefined;
      if (postsVisible) {
        for (const edge of media.edges ?? []) {
          const t = Number(edge?.node?.taken_at_timestamp);
          if (t && (!lastPostAt || t * 1000 > lastPostAt)) lastPostAt = t * 1000;
        }
      }
      const info: ProfileInfo & ListUser = {
        ...toListUser(u),
        posts: Number(media.count ?? 0),
        followers: Number(u.edge_followed_by?.count ?? 0),
        following: Number(u.edge_follow?.count ?? 0),
        bio: String(u.biography ?? ''),
        externalUrl: String(u.external_url ?? ''),
        lastPostAt,
        postsVisible,
        isBusiness: !!u.is_business_account,
      };
      return info;
    },

    async myMedia(userId, after) {
      const data = await call(paths.userFeed(userId, after));
      const items = (Array.isArray(data?.items) ? data.items : []).map((m: Json) => ({
        id: String(m?.pk ?? m?.id ?? ''),
        code: String(m?.code ?? ''),
        takenAt: Number(m?.taken_at ?? 0) * 1000,
      }));
      return { items, next: data?.more_available === false ? undefined : cursor(data?.next_max_id) };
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
      const data = await call(paths.reelsMedia(userId));
      const reel = data?.reels?.[userId] ?? (data?.reels_media ?? []).find((r: Json) => idOf(r?.user) === userId || String(r?.id) === userId);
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
      const form: Record<string, string> = { container_module: 'profile', user_id: userId };
      const data = await call(paths.action(type, userId), form);
      if (data?.status !== 'ok') throw new IgError('unknown', data?.message || `${type} was not accepted`);
    },
  };
}
