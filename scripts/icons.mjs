// Renders the PNG icons from assets/icon.svg with headless Chrome (no extra dependencies).
// Usage: node scripts/icons.mjs   (set CHROME=/path/to/chrome to override)
import { execFileSync } from 'node:child_process';
import { existsSync, mkdirSync, readFileSync, writeFileSync, copyFileSync, rmSync, mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';
import { inflateSync, deflateSync } from 'node:zlib';

const root = join(dirname(fileURLToPath(import.meta.url)), '..');
const CHROME =
  process.env.CHROME ||
  ['/Applications/Google Chrome.app/Contents/MacOS/Google Chrome', '/usr/bin/google-chrome', '/usr/bin/chromium', '/usr/bin/chromium-browser'].find(existsSync);
if (!CHROME) throw new Error('Chrome not found. Set CHROME=/path/to/chrome');

const master = readFileSync(join(root, 'assets/icon.svg'), 'utf8');
// Maskable: full-bleed square with the mark pulled into the safe zone.
const maskable = master
  .replace('rx="116"', 'rx="0"')
  .replace('<g id="mark">', '<g id="mark" transform="translate(256 256) scale(0.8) translate(-256 -256)">');

const tmp = mkdtempSync(join(tmpdir(), 'icn-icons-'));
const WIN = 640;

function crc32(buf) {
  let c, crc = ~0;
  for (let i = 0; i < buf.length; i++) {
    c = (crc ^ buf[i]) & 0xff;
    for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
    crc = (crc >>> 8) ^ c;
  }
  return ~crc >>> 0;
}
function chunk(type, data) {
  const len = Buffer.alloc(4); len.writeUInt32BE(data.length);
  const td = Buffer.concat([Buffer.from(type), data]);
  const crc = Buffer.alloc(4); crc.writeUInt32BE(crc32(td));
  return Buffer.concat([len, td, crc]);
}
// Crop the top-left size x size area of an 8-bit RGBA PNG.
function cropPng(png, size) {
  let pos = 8, w = 0, idat = [];
  while (pos < png.length) {
    const len = png.readUInt32BE(pos), type = png.toString('ascii', pos + 4, pos + 8);
    const data = png.subarray(pos + 8, pos + 8 + len);
    if (type === 'IHDR') {
      w = data.readUInt32BE(0);
      if (data[8] !== 8 || data[9] !== 6) throw new Error('expected 8-bit RGBA screenshot');
    }
    if (type === 'IDAT') idat.push(data);
    pos += 12 + len;
  }
  const raw = inflateSync(Buffer.concat(idat));
  const bpp = 4, stride = w * bpp;
  const rows = [];
  let prev = Buffer.alloc(stride);
  for (let y = 0; y < size; y++) {
    const f = raw[y * (stride + 1)];
    const line = Buffer.from(raw.subarray(y * (stride + 1) + 1, (y + 1) * (stride + 1)));
    for (let i = 0; i < stride; i++) {
      const a = i >= bpp ? line[i - bpp] : 0, b = prev[i], c = i >= bpp ? prev[i - bpp] : 0;
      let add = 0;
      if (f === 1) add = a;
      else if (f === 2) add = b;
      else if (f === 3) add = (a + b) >> 1;
      else if (f === 4) {
        const p = a + b - c, pa = Math.abs(p - a), pb = Math.abs(p - b), pc = Math.abs(p - c);
        add = pa <= pb && pa <= pc ? a : pb <= pc ? b : c;
      }
      line[i] = (line[i] + add) & 255;
    }
    rows.push(line);
    prev = line;
  }
  const out = Buffer.concat(rows.map((r) => Buffer.concat([Buffer.from([0]), r.subarray(0, size * bpp)])));
  const ihdr = Buffer.alloc(13);
  ihdr.writeUInt32BE(size, 0); ihdr.writeUInt32BE(size, 4); ihdr[8] = 8; ihdr[9] = 6;
  return Buffer.concat([
    Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]),
    chunk('IHDR', ihdr), chunk('IDAT', deflateSync(out, { level: 9 })), chunk('IEND', Buffer.alloc(0)),
  ]);
}

function render(svg, size, dest) {
  const page = join(tmp, `p${size}.html`);
  writeFileSync(page, `<!doctype html><meta charset="utf-8"><style>html,body{margin:0;background:transparent;overflow:hidden}svg{display:block;width:${size}px;height:${size}px}</style>${svg.replace(/<\?xml[^>]*>/, '')}`);
  const shot = join(tmp, `s${size}.png`);
  execFileSync(CHROME, [
    '--headless=new', '--disable-gpu', '--hide-scrollbars', '--force-device-scale-factor=1',
    '--default-background-color=00000000', `--window-size=${WIN},${WIN}`, `--screenshot=${shot}`, `file://${page}`,
  ], { stdio: 'ignore' });
  mkdirSync(dirname(dest), { recursive: true });
  writeFileSync(dest, cropPng(readFileSync(shot), size));
  console.log('wrote', dest.replace(root + '/', ''));
}

render(master, 512, join(root, 'site/icons/icon-512.png'));
render(master, 192, join(root, 'site/icons/icon-192.png'));
render(maskable, 512, join(root, 'site/icons/maskable-512.png'));
// iOS fills transparency with black, so the touch icon is full-bleed.
render(maskable.replace('scale(0.8)', 'scale(0.86)'), 180, join(root, 'site/icons/apple-touch-icon.png'));
for (const s of [16, 32, 48, 128]) render(master, s, join(root, `extension/icons/${s}.png`));
copyFileSync(join(root, 'assets/icon.svg'), join(root, 'site/icons/favicon.svg'));
rmSync(tmp, { recursive: true, force: true });
