// Lets the tests load the browser files as they are: "/vendor/pq.js" in a page means client/vendor/pq.js here.
'use strict';
const path = require('path'), { pathToFileURL } = require('url'), { registerHooks } = require('module'), CLIENT = path.join(__dirname, '..', 'client');
registerHooks({
  resolve: (name, ctx, next) => (/^\/[\w./-]+\.js$/.test(name) && /^file:/.test(ctx.parentURL || '') ? { url: pathToFileURL(path.join(CLIENT, name)).href, format: 'module', shortCircuit: true } : next(name, ctx)),
  load: (url, ctx, next) => next(url, url.startsWith(pathToFileURL(CLIENT).href) && !url.endsWith('-node.js') ? { ...ctx, format: 'module' } : ctx),
});
const load = (name) => import(pathToFileURL(path.join(CLIENT, name)).href);
// a stand-in for the browser's storage, so wallets can be saved and read back
class Storage { constructor() { this.m = new Map(); } getItem(k) { return this.m.has(k) ? this.m.get(k) : null; } setItem(k, v) { this.m.set(k, String(v)); } removeItem(k) { this.m.delete(k); } }
const hex = (u) => Buffer.from(u).toString('hex'), unhex = (h) => Uint8Array.from(Buffer.from(h, 'hex'));
// the same algorithms in Node's own crypto, which shares no code with the library in the browser
const crypto = require('crypto'), OID = { 'ML-DSA-44': '11', 'ML-DSA-65': '12' };
const nativeKey = (set, seed) => crypto.createPrivateKey({ key: Buffer.concat([Buffer.from('3034020100300b06096086480165030403' + OID[set] + '04228020', 'hex'), Buffer.from(seed)]), format: 'der', type: 'pkcs8' });
const nativePublic = (set, pub) => crypto.createPublicKey({ key: { kty: 'AKP', alg: set, pub: Buffer.from(pub).toString('base64url') }, format: 'jwk' });
const nativeVerify = (set, pub, msg, sig) => crypto.verify(null, Buffer.from(msg), nativePublic(set, pub), Buffer.from(sig));
const nativeSign = (set, seed, msg) => crypto.sign(null, Buffer.from(msg), nativeKey(set, seed));
const nativePub = (set, seed) => Buffer.from(crypto.createPublicKey(nativeKey(set, seed)).export({ format: 'jwk' }).pub, 'base64url');
const sha3 = (b) => crypto.createHash('sha3-256').update(b).digest('hex');
module.exports = { CLIENT, load, Storage, hex, unhex, nativePub, nativeSign, nativeVerify, sha3 };
