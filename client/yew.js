// yew.js: a small SDK for the YEW testnet. One ES module, no build step. It signs on your side and sends only the result.
//
//   import { YEW, wallet } from '<site>/yew.js';
//   const yew = new YEW();                         // talks to the site this file came from
//   const me = await wallet();                     // a new ML-DSA-44 wallet, or wallet(seedHex) to bring one back
//   await yew.call('yew_requestFaucet', me.address);
//   const { hash } = await yew.send(me, 'yew1…', 25);
//   await yew.wait(hash);                          // resolves once it is in a block
//
// In Node.js, keep vendor/pq.js next to this file and pass the RPC address: new YEW('https://…/rpc').
export const CHAIN_ID = 'yew-testnet-1', FEE = 0.001;
const hex = (u) => [...u].map((b) => b.toString(16).padStart(2, '0')).join(''), unhex = (h) => new Uint8Array((h.match(/../g) || []).map((x) => parseInt(x, 16))), bytes = (m) => (typeof m === 'string' ? new TextEncoder().encode(m) : m);
const canon = (o) => JSON.stringify(o, Object.keys(o).sort());
let lib; const load = () => (lib ||= import(new URL('./vendor/pq.js', import.meta.url)));

/** Make an ML-DSA-44 wallet, or bring one back from its 64-character seed. The secret key stays in this process. */
export async function wallet(seed = hex(crypto.getRandomValues(new Uint8Array(32)))) {
  if (!/^[0-9a-f]{64}$/.test(seed)) throw new Error('a seed is 64 hex characters');
  const { ml_dsa44, sha3_256 } = await load(), k = ml_dsa44.keygen(unhex(seed));
  return { seed, pub: hex(k.publicKey), address: 'yew1' + hex(sha3_256(k.publicKey)).slice(0, 40), sign: (msg) => hex(ml_dsa44.sign(k.secretKey, bytes(msg), undefined, crypto.getRandomValues(new Uint8Array(32)))) };
}
/** Check an ML-DSA signature right here, without asking a node. */
export async function verify(msg, pub, sig, alg = 'ML-DSA-44') {
  const m = await load(), f = { 'ML-DSA-44': m.ml_dsa44, 'ML-DSA-65': m.ml_dsa65 }[alg]; if (!f) throw new Error('unknown scheme ' + alg);
  try { return f.verify(unhex(pub), bytes(msg), unhex(sig)); } catch { return false; }
}

export class YEW {
  constructor(url) { if (!url && !/^https?:/.test(import.meta.url)) throw new Error('pass the RPC address, for example new YEW("https://…/rpc")'); this.url = url || new URL('/rpc', import.meta.url).href; this.id = 0; }
  async call(method, ...params) {
    const r = await (await fetch(this.url, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ jsonrpc: '2.0', id: ++this.id, method, params }) })).json();
    if (r.error) throw Object.assign(new Error(r.error.message), { code: r.error.code }); return r.result;
  }
  chainId() { return this.call('yew_chainId'); }
  blockNumber() { return this.call('yew_blockNumber'); }
  getBlock(k = 'latest', full = false) { return this.call('yew_getBlock', k, full); }
  getBalance(a) { return this.call('yew_getBalance', a); }
  getAccount(a) { return this.call('yew_getAccount', a); }
  getTransaction(h) { return this.call('yew_getTransaction', h); }
  getValidators() { return this.call('yew_getValidators'); }
  getPool() { return this.call('yew_getPool'); }
  getVault(a) { return this.call('yew_getVault', a); }
  /** Sign a payment with a wallet from this file and send it. Resolves to { hash }. */
  async send(w, to, amount) {
    const { nonce } = await this.getAccount(w.address), from = w.address;
    return this.call('yew_sendTransaction', { from, to, amount, nonce, fee: FEE, pub: w.pub, sig: w.sign(canon({ amount, chain: CHAIN_ID, fee: FEE, from, nonce, to })) });
  }
  /** Resolves with the transaction once it is in a block. */
  async wait(hash, ms = 30000) { for (const end = Date.now() + ms; ;) { const t = await this.getTransaction(hash); if (t) return t; if (Date.now() > end) throw new Error('not in a block yet'); await new Promise((r) => setTimeout(r, 1000)); } }
}
