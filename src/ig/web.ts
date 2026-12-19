// Instagram's website reads profiles, posts and stories through stored queries at /api/graphql.
// Query ids change with Instagram's releases: the ids of the open page are used when it exposes them,
// the list below is the fallback.

import { IgError } from '../types';

export type QueryName = 'PolarisProfilePageContentQuery' | 'PolarisProfilePostsQuery' | 'PolarisStoriesV3ReelPageStandaloneQuery';

const PV = '__relay_internal__pv__';
const pv = (flags: Record<string, boolean>): Record<string, boolean> =>
  Object.fromEntries(Object.entries(flags).map(([k, v]) => [`${PV}${k}relayprovider`, v]));

export const QUERIES: Record<QueryName, { id: string; provided: Record<string, boolean> }> = {
  PolarisProfilePageContentQuery: {
    id: '29442174885450179',
    provided: pv({
      PolarisCannesGuardianExperienceEnabled: true,
      PolarisCASB976ProfileEnabled: false,
      PolarisLegalReportEnabled: false,
      PolarisProfileInformTreatmentBannerEnabled: false,
      PolarisWebSchoolsEnabled: false,
      PolarisProfileRingsGradientEnabled: true,
      PolarisRepostsConsumptionEnabled: true,
      PolarisShortDramaEnabled: true,
    }),
  },
  PolarisProfilePostsQuery: {
    id: '29697783906507096',
    provided: pv({
      PolarisFeaturesViewCountEnabled: false,
      PolarisLinksInMediaEnabled: false,
      PolarisProductTagIndicatorEnabled: false,
      PolarisMultiCaptionCarouselEnabled: false,
      PolarisShortDramaEnabled: true,
      PolarisSEOIsCrawler: false,
      PolarisThreadsStyleCommentsEnabled: false,
      PolarisReelsRecoDebugOverlayEnabled: false,
    }),
  },
  PolarisStoriesV3ReelPageStandaloneQuery: {
    id: '29794010376906065',
    provided: pv({ PolarisCommunityNoteStoriesLabelEnabled: true, PolarisLegalReportEnabled: false }),
  },
};

export interface Tokens {
  fb_dtsg: string;
  lsd?: string;
  av?: string;
}

/** form tokens from the HTML of any instagram.com page */
export function tokensFromHtml(html: string): Tokens | null {
  const pick = (re: RegExp): string | undefined => re.exec(html)?.[1];
  const fb_dtsg = pick(/"DTSGInitialData",\[\],\{[^{}]*"token":"([^"]+)"/);
  if (!fb_dtsg) return null;
  return {
    fb_dtsg,
    lsd: pick(/"LSD",\[\],\{[^{}]*"token":"([^"]+)"/),
    av: pick(/"NON_FACEBOOK_USER_ID":"?(\d+)/) ?? pick(/"IG_USER_EIMU":"?(\d+)/),
  };
}

type PageRequire = (name: string) => any;
declare const unsafeWindow: unknown;

/** The page's own module loader. Out of reach in the extension, which then uses the fallbacks. */
function pageModule(name: string): any {
  try {
    const w = (typeof unsafeWindow !== 'undefined' ? unsafeWindow : typeof window !== 'undefined' ? window : undefined) as
      | { require?: PageRequire }
      | undefined;
    return typeof w?.require === 'function' ? w.require(name) : undefined;
  } catch {
    return undefined;
  }
}

/** tokens of the open page, without a request */
export function tokensFromPage(): Tokens | null {
  let params: any;
  try {
    params = pageModule('getAsyncParams')?.('POST');
  } catch {}
  const fb_dtsg = params?.fb_dtsg ?? pageModule('DTSGInitialData')?.token;
  if (fb_dtsg) {
    return {
      fb_dtsg: String(fb_dtsg),
      lsd: params?.lsd ?? pageModule('LSD')?.token,
      av: pageModule('CurrentUserInitialData')?.NON_FACEBOOK_USER_ID,
    };
  }
  if (typeof document === 'undefined') return null;
  for (const s of Array.from(document.scripts)) {
    const text = s.src ? '' : (s.textContent ?? '');
    if (!text.includes('DTSGInitialData')) continue;
    const found = tokensFromHtml(text);
    if (found) return { ...found, lsd: found.lsd ?? tokensFromHtml(document.documentElement.innerHTML)?.lsd };
  }
  return null;
}

/** the checksum Instagram expects next to fb_dtsg */
const jazoest = (dtsg: string): string => {
  let sum = 0;
  for (const ch of dtsg) sum += ch.charCodeAt(0);
  return `2${sum}`;
};

/** form fields every POST carries; without them Instagram answers with a web page and does nothing */
export const tokenForm = (t: Tokens): Record<string, string> => ({ fb_dtsg: t.fb_dtsg, jazoest: jazoest(t.fb_dtsg) });

export function queryForm(name: QueryName, variables: Record<string, unknown>, t: Tokens): Record<string, string> {
  const known = QUERIES[name];
  let id = known.id;
  let provided: Record<string, unknown> = known.provided;
  const pageId = pageModule(`${name}_instagramRelayOperation`);
  const pageProvided = pageModule(`${name}.graphql`)?.params?.providedVariables;
  if (pageId && pageProvided) {
    try {
      const live: Record<string, unknown> = {};
      for (const k of Object.keys(pageProvided)) live[k] = pageProvided[k].get();
      id = String(pageId);
      provided = live;
    } catch {}
  }
  return {
    ...(t.av ? { av: String(t.av) } : {}),
    ...tokenForm(t),
    ...(t.lsd ? { lsd: t.lsd } : {}),
    fb_api_caller_class: 'RelayModern',
    fb_api_req_friendly_name: name,
    server_timestamps: 'true',
    variables: JSON.stringify({ ...provided, ...variables }),
    doc_id: id,
  };
}

/** Errors that arrive inside an HTTP 200 answer. */
export function queryError(data: any): IgError | null {
  if (data?.error) {
    const text = String(data.errorSummary ?? data.errorDescription ?? data.error);
    return new IgError(Number(data.error) === 1357001 ? 'login_required' : 'unknown', text, 200);
  }
  const errors: any[] = Array.isArray(data?.errors) ? data.errors : [];
  const text = errors.map((e) => [e?.message, e?.summary, e?.description].filter(Boolean).join(' ')).join('; ');
  if (/please wait a few minutes|rate limit|too many requests/i.test(text)) return new IgError('rate_limit', text, 200);
  if (!data?.data) return new IgError('unknown', text || 'The answer had no data', 200);
  return null;
}
