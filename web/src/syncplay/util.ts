// Helpers ported from syncplay/utils.py + an MD5 implementation (Web Crypto has no MD5,
// and Syncplay sends the server password as md5 hex).

export function md5(str: string): string {
  const bytes = new TextEncoder().encode(str);
  const K = new Uint32Array(64);
  for (let i = 0; i < 64; i++) K[i] = Math.floor(Math.abs(Math.sin(i + 1)) * 2 ** 32) >>> 0;
  const S = [7, 12, 17, 22, 7, 12, 17, 22, 7, 12, 17, 22, 7, 12, 17, 22, 5, 9, 14, 20, 5, 9, 14, 20, 5, 9, 14, 20, 5, 9, 14, 20,
    4, 11, 16, 23, 4, 11, 16, 23, 4, 11, 16, 23, 4, 11, 16, 23, 6, 10, 15, 21, 6, 10, 15, 21, 6, 10, 15, 21, 6, 10, 15, 21];
  const len = bytes.length;
  const nBlocks = ((len + 8) >> 6) + 1;
  const buf = new Uint8Array(nBlocks * 64);
  buf.set(bytes);
  buf[len] = 0x80;
  const dv = new DataView(buf.buffer);
  dv.setUint32(buf.length - 8, (len * 8) >>> 0, true);
  dv.setUint32(buf.length - 4, Math.floor((len * 8) / 2 ** 32), true);
  let a0 = 0x67452301, b0 = 0xefcdab89, c0 = 0x98badcfe, d0 = 0x10325476;
  for (let blk = 0; blk < nBlocks; blk++) {
    const M = new Uint32Array(16);
    for (let j = 0; j < 16; j++) M[j] = dv.getUint32(blk * 64 + j * 4, true);
    let A = a0, B = b0, C = c0, D = d0;
    for (let i = 0; i < 64; i++) {
      let F: number, g: number;
      if (i < 16) { F = (B & C) | (~B & D); g = i; }
      else if (i < 32) { F = (D & B) | (~D & C); g = (5 * i + 1) % 16; }
      else if (i < 48) { F = B ^ C ^ D; g = (3 * i + 5) % 16; }
      else { F = C ^ (B | ~D); g = (7 * i) % 16; }
      F = (F + A + K[i] + M[g]) >>> 0;
      A = D; D = C; C = B;
      B = (B + ((F << S[i]) | (F >>> (32 - S[i])))) >>> 0;
    }
    a0 = (a0 + A) >>> 0; b0 = (b0 + B) >>> 0; c0 = (c0 + C) >>> 0; d0 = (d0 + D) >>> 0;
  }
  const out = new DataView(new ArrayBuffer(16));
  [a0, b0, c0, d0].forEach((v, i) => out.setUint32(i * 4, v, true));
  return Array.from(new Uint8Array(out.buffer), (b) => b.toString(16).padStart(2, '0')).join('');
}

async function sha256hex12(s: string): Promise<string> {
  const h = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(s));
  return Array.from(new Uint8Array(h), (b) => b.toString(16).padStart(2, '0')).join('').slice(0, 12);
}

const FILENAME_STRIP_REGEX = /[-~_.[\](): ]/g;
export const stripFilename = (name: string) => {
  try { name = decodeURIComponent(name); } catch {}
  return name.replace(FILENAME_STRIP_REGEX, '');
};

/** Precomputed hashes so comparisons can stay synchronous. */
const hashCache = new Map<string, string>();
export async function warmHashes(values: (string | number)[]) {
  for (const v of values) {
    const key = String(v);
    if (!hashCache.has('n:' + key)) hashCache.set('n:' + key, await sha256hex12(stripFilename(key)));
    if (!hashCache.has('s:' + key)) hashCache.set('s:' + key, await sha256hex12(key));
  }
}

function sameHashed(aRaw: string, aHash: string | undefined, bRaw: string, bHash: string | undefined) {
  if (aRaw.toLowerCase() === bRaw.toLowerCase()) return true;
  if (aRaw === bHash || aHash === bRaw) return true;
  return !!aHash && aHash === bHash;
}

export function sameFilename(a: string, b: string) {
  if (a === '**Hidden filename**' || b === '**Hidden filename**') return true;
  return sameHashed(stripFilename(a), hashCache.get('n:' + a), stripFilename(b), hashCache.get('n:' + b));
}

export function sameFilesize(a: number | string, b: number | string) {
  if (a === 0 || b === 0 || a === '0' || b === '0') return true;
  return sameHashed(String(a), hashCache.get('s:' + a), String(b), hashCache.get('s:' + b));
}

export function sameDuration(a: number, b: number) {
  return Math.abs(Math.round(a) - Math.round(b)) < 2.5;
}

export function formatTime(sec: number) {
  if (!isFinite(sec) || sec < 0) sec = 0;
  const s = Math.floor(sec % 60);
  const m = Math.floor((sec / 60) % 60);
  const h = Math.floor(sec / 3600);
  const pad = (n: number) => String(n).padStart(2, '0');
  return h ? `${h}:${pad(m)}:${pad(s)}` : `${m}:${pad(s)}`;
}

export function formatSize(bytes: number) {
  if (bytes > 1e9) return (bytes / 1e9).toFixed(2) + ' ГБ';
  if (bytes > 1e6) return (bytes / 1e6).toFixed(0) + ' МБ';
  return bytes + ' Б';
}
