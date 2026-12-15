// The little of Robinhood Chain a YEW node needs, by hand: keccak-256, secp256k1 public key recovery for personal_sign,
// EIP-1271 for contract wallets, and read-only JSON-RPC. Elliptic curves appear here and nowhere else: only to check the
// wallet a holder is moving away from. Nothing on the YEW chain itself is ever signed with one.
'use strict';

// ---------- keccak-256 ----------
const M64 = (1n << 64n) - 1n;
const RC = [0x1n, 0x8082n, 0x800000000000808an, 0x8000000080008000n, 0x808bn, 0x80000001n, 0x8000000080008081n, 0x8000000000008009n, 0x8an, 0x88n, 0x80008009n, 0x8000000an,
  0x8000808bn, 0x800000000000008bn, 0x8000000000008089n, 0x8000000000008003n, 0x8000000000008002n, 0x8000000000000080n, 0x800an, 0x800000008000000an, 0x8000000080008081n,
  0x8000000000008080n, 0x80000001n, 0x8000000080008008n];
const ROT = [0, 1, 62, 28, 27, 36, 44, 6, 55, 20, 3, 10, 43, 25, 39, 41, 45, 15, 21, 8, 18, 2, 61, 56, 14];
const rol = (x, n) => (n === 0 ? x : ((x << BigInt(n)) | (x >> BigInt(64 - n))) & M64);
function permute(s) {
  for (let round = 0; round < 24; round++) {
    const c = []; for (let x = 0; x < 5; x++) c[x] = s[x] ^ s[x + 5] ^ s[x + 10] ^ s[x + 15] ^ s[x + 20];
    for (let x = 0; x < 5; x++) { const d = c[(x + 4) % 5] ^ rol(c[(x + 1) % 5], 1); for (let y = 0; y < 25; y += 5) s[x + y] ^= d; }
    const b = new Array(25);
    for (let x = 0; x < 5; x++) for (let y = 0; y < 5; y++) b[y + ((2 * x + 3 * y) % 5) * 5] = rol(s[x + 5 * y], ROT[x + 5 * y]);
    for (let x = 0; x < 5; x++) for (let y = 0; y < 5; y++) s[x + 5 * y] = b[x + 5 * y] ^ ((~b[((x + 1) % 5) + 5 * y] & M64) & b[((x + 2) % 5) + 5 * y]);
    s[0] ^= RC[round];
  }
}
function keccak(buf) {
  buf = Buffer.from(buf); const rate = 136, p = Buffer.alloc(buf.length + rate - (buf.length % rate));
  buf.copy(p); p[buf.length] ^= 0x01; p[p.length - 1] ^= 0x80;
  const s = new Array(25).fill(0n);
  for (let off = 0; off < p.length; off += rate) { for (let i = 0; i < rate / 8; i++) s[i] ^= p.readBigUInt64LE(off + i * 8); permute(s); }
  const out = Buffer.alloc(32); for (let i = 0; i < 4; i++) out.writeBigUInt64LE(s[i], i * 8); return out;
}

// ---------- secp256k1, recovery only ----------
const P = 0xfffffffffffffffffffffffffffffffffffffffffffffffffffffffefffffc2fn, N = 0xfffffffffffffffffffffffffffffffebaaedce6af48a03bbfd25e8cd0364141n;
const G = [0x79be667ef9dcbbac55a06295ce870b07029bfcdb2dce28d959f2815b16f81798n, 0x483ada7726a3c4655da4fbfc0e1108a8fd17b448a68554199c47d08ffb10d4b8n];
const mod = (a, m) => ((a % m) + m) % m;
function inv(a, m) { let [r0, r1, s0, s1] = [mod(a, m), m, 1n, 0n]; while (r1) { const q = r0 / r1; [r0, r1] = [r1, r0 - q * r1]; [s0, s1] = [s1, s0 - q * s1]; } return mod(s0, m); }
function pow(b, e, m) { let r = 1n; b = mod(b, m); while (e > 0n) { if (e & 1n) r = r * b % m; b = b * b % m; e >>= 1n; } return r; }
function add(A, B) {
  if (!A) return B; if (!B) return A; const [x1, y1] = A, [x2, y2] = B;
  if (x1 === x2 && mod(y1 + y2, P) === 0n) return null;
  const l = x1 === x2 ? mod(3n * x1 * x1 * inv(2n * y1, P), P) : mod((y2 - y1) * inv(x2 - x1, P), P), x = mod(l * l - x1 - x2, P);
  return [x, mod(l * (x1 - x) - y1, P)];
}
function mul(A, k) { let R = null; k = mod(k, N); while (k > 0n) { if (k & 1n) R = add(R, A); A = add(A, A); k >>= 1n; } return R; }
const b32 = (x) => Buffer.from(BigInt(x).toString(16).padStart(64, '0'), 'hex');
const big = (b) => BigInt('0x' + (Buffer.from(b).toString('hex') || '0'));
const addressOfPoint = (Q) => '0x' + keccak(Buffer.concat([b32(Q[0]), b32(Q[1])])).subarray(12).toString('hex');

// The address that made a 65-byte signature over a 32-byte hash. Throws on anything malformed, including high-s twins.
function recover(hash, sigHex) {
  const sig = Buffer.from(String(sigHex).replace(/^0x/, ''), 'hex'); if (sig.length !== 65) throw new Error('signature must be 65 bytes');
  const r = big(sig.subarray(0, 32)), s = big(sig.subarray(32, 64)); let v = sig[64]; if (v >= 27) v -= 27;
  if (v !== 0 && v !== 1) throw new Error('bad v'); if (r <= 0n || r >= N || s <= 0n || s > N / 2n) throw new Error('bad r or s');
  const y2 = mod(r * r * r + 7n, P); let y = pow(y2, (P + 1n) / 4n, P); if (y * y % P !== y2) throw new Error('r is not on the curve'); if (Number(y & 1n) !== v) y = P - y;
  const ri = inv(r, N), Q = add(mul([r, y], mod(s * ri, N)), mul(G, mod(-big(hash) * ri, N))); if (!Q) throw new Error('bad point');
  return addressOfPoint(Q);
}
const personalHash = (msg) => { const m = Buffer.from(msg, 'utf8'); return keccak(Buffer.concat([Buffer.from('\x19Ethereum Signed Message:\n' + m.length), m])); };

// ---------- read-only JSON-RPC ----------
const isAddress = (a) => typeof a === 'string' && /^0x[0-9a-fA-F]{40}$/.test(a), isHash = (h) => typeof h === 'string' && /^0x[0-9a-fA-F]{64}$/.test(h);
const lower = (a) => String(a).toLowerCase(), word = (a) => lower(a).slice(2).padStart(64, '0');
const TRANSFER = '0x' + keccak(Buffer.from('Transfer(address,address,uint256)')).toString('hex');
module.exports = function evm(rpcs) {
  async function rpc(method, params = []) {
    let last = new Error('no RPC configured');
    for (let i = 0; i < Math.max(2, rpcs.length); i++) {
      try {
        const r = await fetch(rpcs[i % rpcs.length], { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ jsonrpc: '2.0', id: 1, method, params }), signal: AbortSignal.timeout(12000) });
        const j = await r.json(); if (j.error) throw new Error(j.error.message || 'RPC error'); return j.result;
      } catch (e) { last = e; }
    }
    throw new Error('Robinhood Chain RPC: ' + last.message);
  }
  const call = (to, data) => rpc('eth_call', [{ to, data }, 'latest']);
  const decimalsCache = new Map();
  async function decimals(token) { const k = lower(token); if (!decimalsCache.has(k)) { const d = Number(BigInt(await call(token, '0x313ce567'))); if (!(d >= 0 && d <= 36)) throw new Error('token has no usable decimals()'); decimalsCache.set(k, d); } return decimalsCache.get(k); }
  async function balanceRaw(token, owner) { const r = await call(token, '0x70a08231' + word(owner)); return BigInt(r && r !== '0x' ? r : '0x0'); }
  async function balance(token, owner) { const [raw, d] = await Promise.all([balanceRaw(token, owner), decimals(token)]); return Number(raw) / 10 ** d; }
  // personal_sign from a normal wallet, or EIP-1271 from a contract wallet
  async function verifyPersonal(owner, msg, sigHex) {
    const hash = personalHash(msg); try { if (recover(hash, sigHex) === lower(owner)) return true; } catch {}
    if (!/^0x([0-9a-fA-F]{2}){65,2048}$/.test(sigHex || '')) return false;
    try {
      const code = await rpc('eth_getCode', [owner, 'latest']); if (!code || code === '0x') return false;
      const sig = sigHex.slice(2), data = '0x1626ba7e' + hash.toString('hex') + '40'.padStart(64, '0') + (sig.length / 2).toString(16).padStart(64, '0') + sig.padEnd(Math.ceil(sig.length / 64) * 64, '0');
      return lower(await call(owner, data)).startsWith('0x1626ba7e');
    } catch { return false; }
  }
  return { rpc, call, decimals, balanceRaw, balance, verifyPersonal };
};
Object.assign(module.exports, { keccak, recover, personalHash, isAddress, isHash, lower, word, TRANSFER, _curve: { mul, inv, mod, addressOfPoint, G, N, b32, big } });
