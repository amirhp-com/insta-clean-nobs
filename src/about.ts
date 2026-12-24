import { version } from '../package.json';

export const APP_NAME = 'Insta Clean NoBS';
export const APP_VERSION: string = version;
export const AUTHOR = { name: 'AmirhpCom', url: 'https://github.com/amirhp-com' };

const REPO = 'https://github.com/amirhp-com/insta-clean-nobs';
const PAGES = 'https://amirhp-com.github.io/insta-clean-nobs';

export const LINKS = {
  site: `${PAGES}/`,
  guide: `${PAGES}/guide.html`,
  viewer: `${PAGES}/viewer.html`,
  repo: REPO,
  releases: `${REPO}/releases`,
  thisRelease: `${REPO}/releases/tag/v${version}`,
  issues: `${REPO}/issues/new`,
  license: `${REPO}/blob/main/LICENSE`,
  userscript: `${PAGES}/insta-clean-nobs.user.js`,
};

declare const GM_info: { scriptHandler?: string; version?: string } | undefined;
declare const chrome: { runtime?: { id?: string } } | undefined;

/** how this copy was installed: the extension, or a userscript manager by name */
export function installKind(): { kind: 'extension' | 'userscript' | 'dev'; label: string } {
  try {
    if (typeof chrome !== 'undefined' && chrome?.runtime?.id) return { kind: 'extension', label: 'Browser extension' };
  } catch {}
  try {
    if (typeof GM_info !== 'undefined' && GM_info) {
      const by = GM_info.scriptHandler;
      return { kind: 'userscript', label: by ? `Userscript in ${by}${GM_info.version ? ` ${GM_info.version}` : ''}` : 'Userscript' };
    }
  } catch {}
  return { kind: 'dev', label: 'Local test build' };
}
