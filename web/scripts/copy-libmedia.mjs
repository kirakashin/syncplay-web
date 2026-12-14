// Copies the prebuilt libmedia AVPlayer (ESM build + chunks) and its wasm codecs into public/libmedia.
// The wasm files are not shipped on npm, they live in the libmedia git repo (dist/decode, dist/resample, ...).
//
//   npm run libmedia                 # fetches the matching libmedia tag into .cache/ (needs git)
//   npm run libmedia -- <repo-dir>   # use an existing checkout
import fs from 'node:fs';
import path from 'node:path';
import { execFileSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const out = path.join(root, 'public', 'libmedia');
const version = JSON.parse(fs.readFileSync(path.join(root, 'node_modules', '@libmedia', 'avplayer', 'package.json'), 'utf8')).version;
let repo = process.argv[2];
if (!repo) {
  repo = path.join(root, '.cache', `libmedia-${version}`);
  if (!fs.existsSync(path.join(repo, 'dist', 'decode'))) {
    console.log(`fetching libmedia v${version} wasm into ${repo} ...`);
    fs.rmSync(repo, { recursive: true, force: true });
    const git = (...a) => execFileSync('git', a, { stdio: 'inherit' });
    git('clone', '--filter=blob:none', '--sparse', '--depth', '1', '--branch', `v${version}`,
      'https://github.com/zhaohappy/libmedia.git', repo);
    git('-C', repo, 'sparse-checkout', 'set', 'dist/decode', 'dist/resample', 'dist/stretchpitch', 'dist/scale');
  }
}

fs.rmSync(out, { recursive: true, force: true });
fs.mkdirSync(out, { recursive: true });

// 1. player JS
const esm = path.join(root, 'node_modules', '@libmedia', 'avplayer', 'dist', 'esm');
for (const f of fs.readdirSync(esm)) fs.copyFileSync(path.join(esm, f), path.join(out, f));

// 2. wasm codecs: ALL decoders (libmedia may need unexpected ones, e.g. mjpeg/png for MKV cover art,
// and hangs if a wasm 404s). Video normally goes through WebCodecs; wasm is the fallback.
// The -64 (wasm64) variants are skipped: the 32-bit libmedia build never requests them.
const VARIANTS = ['', '-atomic', '-simd'];
const DECODERS = [...new Set(fs.readdirSync(path.join(repo, 'dist', 'decode'))
  .filter((f) => f.endsWith('.wasm'))
  .map((f) => f.replace(/(-atomic|-simd|-64)?\.wasm$/, '')))];
const copy = (sub, name) => {
  const src = path.join(repo, 'dist', sub, name);
  if (!fs.existsSync(src)) return console.warn('missing', sub, name);
  fs.mkdirSync(path.join(out, 'wasm', sub), { recursive: true });
  fs.copyFileSync(src, path.join(out, 'wasm', sub, name));
};
for (const d of DECODERS) for (const v of VARIANTS) copy('decode', `${d}${v}.wasm`);
for (const v of VARIANTS) {
  copy('resample', `resample${v}.wasm`);
  copy('stretchpitch', `stretchpitch${v}.wasm`);
  copy('scale', `scale${v}.wasm`);
}
const license = path.join(root, 'node_modules', '@libmedia', 'avplayer', 'COPYING.LGPLv3');
if (fs.existsSync(license)) fs.copyFileSync(license, path.join(out, 'COPYING.LGPLv3'));
console.log('libmedia copied to', out);
