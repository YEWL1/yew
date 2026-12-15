// The wallet in this browser: one 32-byte seed in localStorage, an ML-DSA-44 key derived from it, and signing.
// The secret key is made and used here. Only public keys, signatures and the text that was signed are ever sent.
import { ml_dsa44, ml_dsa65, sha3_256 } from '/vendor/pq.js';

export const CHAIN = 'yew-testnet-1', FEE = 0.001, ADDR = /^yew1[0-9a-f]{40}$/;
export const hex = (u) => [...u].map((b) => b.toString(16).padStart(2, '0')).join('');
export const unhex = (h) => new Uint8Array((h.match(/../g) || []).map((x) => parseInt(x, 16)));
export const enc = (s) => new TextEncoder().encode(s);
export const canon = (o) => JSON.stringify(o, Object.keys(o).sort());
export const sha3 = (x) => hex(sha3_256(typeof x === 'string' ? enc(x) : x));
export const addressOf = (pub) => 'yew1' + sha3(pub).slice(0, 40);
export const random = (n = 32) => crypto.getRandomValues(new Uint8Array(n));

const store = { get: (k) => { try { return localStorage.getItem(k); } catch { return null; } }, set: (k, v) => { try { localStorage.setItem(k, v); return true; } catch { return false; } }, del: (k) => { try { localStorage.removeItem(k); } catch {} } };
// signing is hedged: 32 fresh random bytes go into every signature, as FIPS 204 recommends
const signer = (alg, sk) => (msg) => hex(alg.sign(sk, typeof msg === 'string' ? enc(msg) : msg, undefined, random()));
function open(alg, seed) { const k = alg.keygen(unhex(seed)), pub = hex(k.publicKey); return { seed, pub, addr: addressOf(k.publicKey), sign: signer(alg, k.secretKey) }; }

const SEED = 'yew_seed', VALIDATOR = 'yew_validator', isSeed = (s) => /^[0-9a-f]{64}$/.test(s || '');
/** The wallet saved in this browser, or null. */
export const wallet = () => { const s = store.get(SEED); return isSeed(s) ? open(ml_dsa44, s) : null; };
/** Make a new wallet, or restore one from its 64-character seed, and save it in this browser. */
export function saveWallet(seed = hex(random())) { seed = seed.trim().toLowerCase(); if (!isSeed(seed)) throw new Error('A seed is 64 characters, 0-9 and a-f.'); const w = open(ml_dsa44, seed); w.saved = store.set(SEED, seed); return w; }
export const forgetWallet = () => store.del(SEED);

/** The validator key this browser signs blocks with: ML-DSA-65, kept apart from the wallet. */
export const savedValidator = () => { try { const v = JSON.parse(store.get(VALIDATOR) || 'null'); return v && isSeed(v.seed) ? v : null; } catch { return null; } };
export function validator(name) { let v = savedValidator(); if (!v) { v = { seed: hex(random()), name }; store.set(VALIDATOR, JSON.stringify(v)); } return { name: v.name, ...open(ml_dsa65, v.seed) }; }
export const forgetValidator = () => store.del(VALIDATOR);

export async function post(path, body) {
  let r; try { r = await fetch(path, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body) }); } catch { return { status: 0, error: 'The node is not reachable right now.' }; }
  return { status: r.status, ...(await r.json().catch(() => ({ error: 'The node answered ' + r.status }))) };
}
/** Sign a transfer and hand it to the node. */
export async function transfer(w, to, amount, nonce) {
  const t = { amount, chain: CHAIN, fee: FEE, from: w.addr, nonce, to };
  return post('/api/tx', { from: w.addr, to, amount, nonce, fee: FEE, pub: w.pub, sig: w.sign(canon(t)) });
}
