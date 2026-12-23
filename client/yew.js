// yew.js: ML-DSA (FIPS 204) signing for your own app, in one ES module with no build step. The key never leaves the
// process that made it. This is the library behind the signature lab.
//
//   import { wallet, verify } from '<site>/yew.js';
//   const me = await wallet();                     // a new ML-DSA-44 key, or wallet(seedHex) to bring one back
//   const sig = me.sign('hello');
//   await verify('hello', me.pub, sig);            // true
//
// YEW accounts on Ink sign differently: with Winternitz one-time keys under a Merkle root (hashsig.js), because a
// contract checks those for a fraction of the gas. See /docs#accounts.
// In Node.js, keep vendor/pq.js next to this file.
const hex = (u) => [...u].map((b) => b.toString(16).padStart(2, '0')).join(''), unhex = (h) => new Uint8Array((h.match(/../g) || []).map((x) => parseInt(x, 16))), bytes = (m) => (typeof m === 'string' ? new TextEncoder().encode(m) : m);
let lib; const load = () => (lib ||= import(new URL('./vendor/pq.js', import.meta.url)));

/** Make an ML-DSA-44 key, or bring one back from its 64-character seed. The secret key stays in this process. */
export async function wallet(seed = hex(crypto.getRandomValues(new Uint8Array(32)))) {
  if (!/^[0-9a-f]{64}$/.test(seed)) throw new Error('a seed is 64 hex characters');
  const { ml_dsa44 } = await load(), k = ml_dsa44.keygen(unhex(seed));
  return { seed, pub: hex(k.publicKey), sign: (msg) => hex(ml_dsa44.sign(k.secretKey, bytes(msg), undefined, crypto.getRandomValues(new Uint8Array(32)))) };
}
/** Check an ML-DSA-44 or ML-DSA-65 signature. */
export async function verify(msg, pub, sig, alg = 'ML-DSA-44') {
  const m = await load(), f = { 'ML-DSA-44': m.ml_dsa44, 'ML-DSA-65': m.ml_dsa65 }[alg]; if (!f) throw new Error('unknown scheme ' + alg);
  try { return f.verify(unhex(pub), bytes(msg), unhex(sig)); } catch { return false; }
}
