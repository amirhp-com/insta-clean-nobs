// Every Instagram path and constant header value lives here, so a change on Instagram's side is a one-file fix.

import type { ActionType, UserId } from '../types';

export const IG_APP_ID = '936619743392459';
export const IG_ASBD_ID = '359341';
/** file name part of Instagram's default avatar */
export const DEFAULT_PIC_MARK = '44884218_345707102882519_2446069589734326272_n';

const qs = (params: Record<string, string | number | boolean | undefined>): string => {
  const parts: string[] = [];
  for (const [k, v] of Object.entries(params)) {
    if (v === undefined) continue;
    parts.push(`${encodeURIComponent(k)}=${encodeURIComponent(String(v))}`);
  }
  return parts.length ? `?${parts.join('&')}` : '';
};

const seg = (s: string): string => encodeURIComponent(s);

/** Instagram's own words for the actions */
const VERBS: Record<ActionType, string> = {
  remove_follower: 'remove_follower',
  unfollow: 'destroy',
  follow: 'create',
  block: 'block',
  unblock: 'unblock',
};

export const paths = {
  currentUser: () => `/api/v1/accounts/current_user/${qs({ edit: true })}`,
  followers: (id: UserId, cursor?: string) =>
    `/api/v1/friendships/${seg(id)}/followers/${qs({ count: 50, max_id: cursor, search_surface: 'follow_list_page' })}`,
  following: (id: UserId, cursor?: string) =>
    `/api/v1/friendships/${seg(id)}/following/${qs({ count: 50, max_id: cursor })}`,
  graphql: () => '/api/graphql',
  likers: (mediaId: string) => `/api/v1/media/${seg(mediaId)}/likers/`,
  comments: (mediaId: string, cursor?: string) =>
    `/api/v1/media/${seg(mediaId)}/comments/${qs({ can_support_threading: true, permalink_enabled: false, min_id: cursor })}`,
  storyViewers: (storyPk: string, cursor?: string) =>
    `/api/v1/media/${seg(storyPk)}/list_reel_media_viewer/${qs({ max_id: cursor })}`,
  inbox: (cursor?: string) =>
    `/api/v1/direct_v2/inbox/${qs({ persistentBadging: true, folder: '', limit: 20, thread_message_limit: 1, cursor })}`,
  friendship: (id: UserId) => `/api/v1/friendships/show/${seg(id)}/`,
  action: (type: ActionType, id: UserId) => `/api/v1/friendships/${VERBS[type]}/${seg(id)}/`,
};
