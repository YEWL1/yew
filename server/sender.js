// The relay's gas key: an ordinary secp256k1 key that signs Ink transactions (EIP-1559) to carry YEW batches. It is the
// one part of the relay that is not post-quantum, and it can only pay: the account contract ignores who sends a batch,
// so this key authorises nothing. Signing is RFC 6979 (deterministic nonces) with low-s, by hand on top of evm.js.
'use strict';
const crypto = require('crypto');
const { keccak, _curve: { mul, inv, mod, addressOfPoint, G, N, b32, big } } = require('./evm.js');

const hexToBuf = (h) => Buffer.from(String(h).replace(/^0x/, ''), 'hex');
/** The Ink address of a private key (32-byte hex). */
function addressOf(priv) { const d = big(hexToBuf(priv)); if (d <= 0n || d >= N) throw new Error('bad private key'); return addressOfPoint(mul(G, d)); }

const hmac = (k, ...parts) => crypto.createHmac('sha256', k).update(Buffer.concat(parts)).digest();
/** Sign a 32-byte hash. Returns { r, s, v } with v the recovery bit (0 or 1). */
function signHash(hash, priv) {
  const h = Buffer.isBuffer(hash) ? hash : hexToBuf(hash), x = hexToBuf(priv), d = big(x);
  if (h.length !== 32) throw new Error('hash must be 32 bytes');
  if (d <= 0n || d >= N) throw new Error('bad private key');
  const e = big(h), h1 = b32(mod(e, N));
  let V = Buffer.alloc(32, 1), K = Buffer.alloc(32, 0);
  K = hmac(K, V, Buffer.from([0]), x, h1); V = hmac(K, V);
  K = hmac(K, V, Buffer.from([1]), x, h1); V = hmac(K, V);
  for (;;) {
    V = hmac(K, V);
    const k = big(V);
    if (k > 0n && k < N) {
      const R = mul(G, k), r = mod(R[0], N);
      if (r !== 0n) {
        let s = mod(inv(k, N) * (e + r * d), N), v = Number(R[1] & 1n);
        if (s !== 0n) { if (s > N / 2n) { s = N - s; v ^= 1; } return { r, s, v }; }
      }
    }
    K = hmac(K, V, Buffer.from([0])); V = hmac(K, V);
  }
}

// ---------- RLP ----------
const int = (n) => { n = BigInt(n); if (n < 0n) throw new Error('negative'); if (n === 0n) return Buffer.alloc(0); let h = n.toString(16); if (h.length % 2) h = '0' + h; return Buffer.from(h, 'hex'); };
const len = (n, short, long) => { if (n <= 55) return Buffer.from([short + n]); const b = int(n); return Buffer.concat([Buffer.from([long + b.length]), b]); };
function rlp(x) {
  if (Array.isArray(x)) { const body = Buffer.concat(x.map(rlp)); return Buffer.concat([len(body.length, 0xc0, 0xf7), body]); }
  const b = Buffer.isBuffer(x) ? x : int(x);
  return b.length === 1 && b[0] < 0x80 ? b : Buffer.concat([len(b.length, 0x80, 0xb7), b]);
}

/** A signed EIP-1559 transaction, ready for eth_sendRawTransaction. */
function signTx(tx, priv) {
  const fields = [int(tx.chainId), int(tx.nonce), int(tx.maxPriorityFeePerGas), int(tx.maxFeePerGas), int(tx.gas), hexToBuf(tx.to), int(tx.value || 0), hexToBuf(tx.data || '0x'), []];
  const hash = keccak(Buffer.concat([Buffer.from([2]), rlp(fields)]));
  const { r, s, v } = signHash(hash, priv);
  const raw = Buffer.concat([Buffer.from([2]), rlp([...fields, int(v), int(r), int(s)])]);
  return { raw: '0x' + raw.toString('hex'), hash: '0x' + keccak(raw).toString('hex') };
}

module.exports = { addressOf, signHash, signTx, rlp };
