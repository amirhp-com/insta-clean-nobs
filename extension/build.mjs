// Builds the browser extension: bundles src/main.tsx into one content script and
// writes Chrome and Firefox zips into dist/.
import { build } from 'vite';
import { cpSync, readdirSync, statSync, mkdirSync, readFileSync, rmSync, writeFileSync, existsSync } from 'node:fs';
import { join, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';
import { zipSync } from 'fflate';

const root = join(dirname(fileURLToPath(import.meta.url)), '..');
const out = join(root, 'extension/dist');
const pkg = JSON.parse(readFileSync(join(root, 'package.json'), 'utf8'));
const manifest = JSON.parse(readFileSync(join(root, 'extension/manifest.json'), 'utf8'));
manifest.version = pkg.version;

rmSync(out, { recursive: true, force: true });
mkdirSync(join(out, 'chrome'), { recursive: true });

await build({
  configFile: false,
  root,
  logLevel: 'warn',
  oxc: { jsx: { runtime: 'automatic', importSource: 'preact' } },
  define: { 'process.env.NODE_ENV': '"production"' },
  build: {
    outDir: join(out, 'chrome'),
    emptyOutDir: false,
    minify: false,
    sourcemap: false,
    lib: { entry: join(root, 'src/main.tsx'), formats: ['iife'], name: 'InstaCleanNoBS', fileName: () => 'content.js' },
  },
});

function stage(dir, mf) {
  mkdirSync(dir, { recursive: true });
  if (dir !== join(out, 'chrome')) cpSync(join(out, 'chrome/content.js'), join(dir, 'content.js'));
  cpSync(join(root, 'extension/background.js'), join(dir, 'background.js'));
  cpSync(join(root, 'extension/icons'), join(dir, 'icons'), { recursive: true });
  writeFileSync(join(dir, 'manifest.json'), JSON.stringify(mf, null, 2) + '\n');
}

function walk(dir, base = '') {
  const files = {};
  for (const name of readdirSync(dir).sort()) {
    const p = join(dir, name), rel = base ? `${base}/${name}` : name;
    if (statSync(p).isDirectory()) Object.assign(files, walk(p, rel));
    else files[rel] = new Uint8Array(readFileSync(p));
  }
  return files;
}

const chromeMf = { ...manifest };
const firefoxMf = {
  ...manifest,
  background: { scripts: ['background.js'] },
  browser_specific_settings: { gecko: { id: 'insta-clean-nobs@amirhp-com.github.io', strict_min_version: '115.0' } },
};

stage(join(out, 'chrome'), chromeMf);
stage(join(out, 'firefox'), firefoxMf);

mkdirSync(join(root, 'dist'), { recursive: true });
for (const target of ['chrome', 'firefox']) {
  const zipPath = join(root, `dist/insta-clean-nobs-${target}-${pkg.version}.zip`);
  writeFileSync(zipPath, zipSync(walk(join(out, target)), { level: 9 }));
  console.log('wrote', zipPath.replace(root + '/', ''));
}
if (!existsSync(join(out, 'chrome/content.js'))) throw new Error('content.js was not produced');
