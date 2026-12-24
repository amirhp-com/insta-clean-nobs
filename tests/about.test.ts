import { describe, expect, it } from 'vitest';
import pkg from '../package.json';
import { APP_VERSION, LINKS, installKind } from '../src/about';

describe('about', () => {
  it('uses the package version and links to its release', () => {
    expect(APP_VERSION).toBe(pkg.version);
    expect(LINKS.thisRelease).toMatch(new RegExp(`/releases/tag/v${pkg.version.replace(/\./g, '\\.')}$`));
  });

  it('names how it was installed', () => {
    expect(installKind().kind).toBe('dev');
    (globalThis as unknown as { GM_info: unknown }).GM_info = { scriptHandler: 'Tampermonkey', version: '5.3' };
    expect(installKind().label).toBe('Userscript in Tampermonkey 5.3');
    delete (globalThis as unknown as { GM_info?: unknown }).GM_info;
  });
});
