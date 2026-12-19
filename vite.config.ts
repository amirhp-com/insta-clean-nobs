import { defineConfig } from 'vite';
import monkey from 'vite-plugin-monkey';
import pkg from './package.json' with { type: 'json' };

const PAGES = 'https://amirhp-com.github.io/insta-clean-nobs';

export default defineConfig({
  oxc: { jsx: { runtime: 'automatic', importSource: 'preact' } },
  build: { outDir: 'dist', emptyOutDir: true, minify: false },
  plugins: [
    monkey({
      entry: 'src/main.tsx',
      build: { fileName: 'insta-clean-nobs.user.js' },
      userscript: {
        name: 'Insta Clean NoBS',
        namespace: 'https://github.com/amirhp-com/insta-clean-nobs',
        version: pkg.version,
        description: pkg.description,
        icon: `${PAGES}/icons/icon-192.png`,
        homepage: PAGES,
        supportURL: 'https://github.com/amirhp-com/insta-clean-nobs/issues',
        updateURL: `${PAGES}/insta-clean-nobs.meta.js`,
        downloadURL: `${PAGES}/insta-clean-nobs.user.js`,
        match: ['https://www.instagram.com/*'],
        connect: ['api.telegram.org'],
        grant: ['GM.xmlHttpRequest', 'GM_xmlhttpRequest', 'unsafeWindow'],
        'run-at': 'document-idle',
        noframes: true,
        license: 'MIT',
      },
    }),
  ],
});
