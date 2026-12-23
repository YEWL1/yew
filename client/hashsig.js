// HashSig in the browser: the post-quantum signatures a YEW account checks on Ink, byte for byte what
// contracts/src/HashSig.sol verifies. Winternitz one-time keys (w = 16: 64 message digits + 3 checksum digits, 15 steps
// per chain) under a Merkle tree of 1024 keys, keccak-256 only, every hash tweaked with the account's public seed and the
// value's position:
//
//   chain step  keccak256(seed . (epoch<<96 | key<<64 | chain<<32 | step<<8 | 1) . x)
//   one key     keccak256(seed . (epoch<<96 | key<<64 | 2) . end_0 . ... . end_66)
//   tree node   keccak256(seed . (epoch<<96 | level<<64 | index<<32 | 3) . left . right)    level 1..10
//
// "master" below is 32 bytes of key material: account.js makes it from the wallet's secret and the chain id, so one
// secret has different keys on every chain. Each chain's start is keccak256(master . epoch(4) . key(4) . chain(1) . "sk")
// and the public seed is keccak256(master . "seed"), the same derivation as the Solidity test signer.
// A key may sign once. The wallet (account.js) moves past a key the moment a signature from it leaves this file.
import { keccak256, permute } from '/keccak.js';

export const KEYS = 1024, HEIGHT = 10, CHAINS = 67, STEPS = 15, LAST_KEY = 1023;

export const hex = (u) => { let s = '0x'; for (let i = 0; i < u.length; i++) s += (u[i] < 16 ? '0' : '') + u[i].toString(16); return s; };
export function bytes(h) {
  const s = String(h).replace(/^0x/, '');
  if (s.length % 2 || /[^0-9a-f]/i.test(s)) throw new Error('not hex: ' + String(h).slice(0, 20));
  const u = new Uint8Array(s.length / 2); for (let i = 0; i < u.length; i++) u[i] = parseInt(s.slice(2 * i, 2 * i + 2), 16); return u;
}
const ascii = (s) => new TextEncoder().encode(s);
const cat = (...parts) => { const n = parts.reduce((a, p) => a + p.length, 0), out = new Uint8Array(n); let o = 0; for (const p of parts) { out.set(p, o); o += p.length; } return out; };
const u32be = (v) => new Uint8Array([(v >>> 24) & 255, (v >>> 16) & 255, (v >>> 8) & 255, v & 255]);
// a 32-bit number as the little-endian word that holds its four big-endian bytes
const bswap = (v) => (((v & 255) << 24) | (((v >>> 8) & 255) << 16) | (((v >>> 16) & 255) << 8) | ((v >>> 24) & 255)) | 0;
const words = (b, at = 0) => { const w = new Int32Array(8); for (let i = 0; i < 8; i++) { const j = at + 4 * i; w[i] = b[j] | (b[j + 1] << 8) | (b[j + 2] << 16) | (b[j + 3] << 24); } return w; };
const unwords = (w, out, at) => { for (let i = 0; i < 8; i++) { const v = w[i], j = at + 4 * i; out[j] = v & 255; out[j + 1] = (v >>> 8) & 255; out[j + 2] = (v >>> 16) & 255; out[j + 3] = (v >>> 24) & 255; } };

/** The public seed of the account whose secret is `master` (32 bytes). */
export const seedOf = (master) => keccak256(cat(master, ascii('seed')));
const skOf = (master, epoch, key, c) => keccak256(cat(master, u32be(epoch), u32be(key), new Uint8Array([c]), ascii('sk')));

// One state for every chain step and tree node: they are 96 and 128 bytes, a single keccak block, so the words are set
// in place and nothing is converted to bytes and back. Layout: seed (words 0-7), tweak (8-15), then the data, padding.
const S = new Int32Array(50);
function chainFrom(seedW, epoch, key, c, x, from, to) { // x: Int32Array(8), moved from step `from` up to step `to`
  for (let s = from; s < to; s++) {
    S.fill(0);
    S.set(seedW, 0);
    S[12] = bswap(epoch); S[13] = bswap(key); S[14] = bswap(c); S[15] = (s << 16) | (1 << 24);
    S.set(x, 16);
    S[24] = 1; S[33] = -2147483648;
    permute(S);
    for (let i = 0; i < 8; i++) x[i] = S[i];
  }
  return x;
}
function node(seedW, epoch, level, index, l, r, out, at) { // l, r: Uint8Array views of 32 bytes
  S.fill(0);
  S.set(seedW, 0);
  S[12] = bswap(epoch); S[13] = bswap(level); S[14] = bswap(index); S[15] = 3 << 24;
  for (let i = 0; i < 8; i++) { const j = 4 * i; S[16 + i] = l[j] | (l[j + 1] << 8) | (l[j + 2] << 16) | (l[j + 3] << 24); S[24 + i] = r[j] | (r[j + 1] << 8) | (r[j + 2] << 16) | (r[j + 3] << 24); }
  S[32] = 1; S[33] = -2147483648;
  permute(S);
  unwords(S, out, at);
}

/** The 67 base-16 digits a digest is signed as: 64 message digits (most significant first) and a 3-digit checksum. */
export function digits(digest) {
  const d = typeof digest === 'string' ? bytes(digest) : digest, n = new Array(CHAINS); let sum = 0;
  for (let c = 0; c < 64; c++) { n[c] = c % 2 ? d[c >> 1] & 15 : d[c >> 1] >> 4; sum += 15 - n[c]; }
  n[64] = (sum >> 8) & 15; n[65] = (sum >> 4) & 15; n[66] = sum & 15;
  return n;
}

const leafTweak = (epoch, key) => { const t = new Uint8Array(32); t.set(u32be(epoch), 16); t.set(u32be(key), 20); t[31] = 2; return t; };

/** The public key (Merkle leaf) of one one-time key. */
export function leaf(master, seed, epoch, key) {
  const seedW = words(seed), buf = new Uint8Array(64 + 32 * CHAINS);
  buf.set(seed, 0); buf.set(leafTweak(epoch, key), 32);
  for (let c = 0; c < CHAINS; c++) unwords(chainFrom(seedW, epoch, key, c, words(skOf(master, epoch, key, c)), 0, STEPS), buf, 64 + 32 * c);
  return keccak256(buf);
}

/** Every value along one chain, from its secret start (step 0) to its public end (step 15), as 32-byte arrays. Signing
 * digit n reveals the value at step n; checking hashes the rest of the way up. The home page draws this. */
export function chainValues(master, epoch, key, c) {
  const seedW = words(seedOf(master)), x = words(skOf(master, epoch, key, c)), out = [];
  for (let s = 0; s <= STEPS; s++) { const b = new Uint8Array(32); unwords(x, b, 0); out.push(b); if (s < STEPS) chainFrom(seedW, epoch, key, c, x, s, s + 1); }
  return out;
}

/** Every level of key set `epoch`: levels[0] holds the 1024 leaves, levels[10] the root, 32 bytes per node. */
export function tree(master, epoch, progress) {
  const seed = seedOf(master), seedW = words(seed), levels = [new Uint8Array(32 * KEYS)];
  for (let k = 0; k < KEYS; k++) { levels[0].set(leaf(master, seed, epoch, k), 32 * k); if (progress && (k & 31) === 31) progress((k + 1) / KEYS); }
  return { seed, levels: up(seedW, epoch, levels) };
}
function up(seedW, epoch, levels) {
  for (let level = 1; level <= HEIGHT; level++) {
    const below = levels[level - 1], width = KEYS >> level, row = new Uint8Array(32 * width);
    for (let i = 0; i < width; i++) node(seedW, epoch, level, i, below.subarray(64 * i, 64 * i + 32), below.subarray(64 * i + 32, 64 * i + 64), row, 32 * i);
    levels[level] = row;
  }
  return levels;
}
/** Rebuild the tree from cached leaves: 1023 hashes, quick enough to do whenever a signature needs a path. */
export const fromLeaves = (seed, epoch, leaves) => up(words(seed), epoch, [leaves]);
export const rootOfTree = (levels) => levels[HEIGHT].slice(0, 32);

/** Sign `digest` with key `key` of set `epoch`. Returns the 67 chain values and the key's Merkle path, as hex. */
export function sign(master, epoch, key, digest, levels) {
  if (!(key >= 0 && key < KEYS)) throw new Error('no such key');
  const seed = seedOf(master), seedW = words(seed), n = digits(digest), sig = [], path = [];
  for (let c = 0; c < CHAINS; c++) { const x = chainFrom(seedW, epoch, key, c, words(skOf(master, epoch, key, c)), 0, n[c]), out = new Uint8Array(32); unwords(x, out, 0); sig.push(hex(out)); }
  for (let level = 0, idx = key; level < HEIGHT; level++, idx >>= 1) { const s = idx ^ 1; path.push(hex(levels[level].subarray(32 * s, 32 * s + 32))); }
  return { sig, path };
}

/** The root a signature implies, as the contract works it out. A good signature gives the account's root. */
export function rootOf(seed, epoch, key, digest, sig, path) {
  const seedW = words(seed), n = digits(digest), buf = new Uint8Array(64 + 32 * CHAINS);
  buf.set(seed, 0); buf.set(leafTweak(epoch, key), 32);
  for (let c = 0; c < CHAINS; c++) unwords(chainFrom(seedW, epoch, key, c, words(bytes(sig[c])), n[c], STEPS), buf, 64 + 32 * c);
  let cur = keccak256(buf), idx = key;
  for (let level = 0; level < HEIGHT; level++) {
    const sib = bytes(path[level]), right = idx & 1, out = new Uint8Array(32); idx >>= 1;
    node(seedW, epoch, level + 1, idx, right ? sib : cur, right ? cur : sib, out, 0); cur = out;
  }
  return cur;
}
