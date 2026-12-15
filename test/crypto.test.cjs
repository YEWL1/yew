'use strict';
const test = require('node:test'), assert = require('assert'), crypto = require('crypto'), fs = require('fs'), path = require('path');
const { CLIENT, load, hex, unhex, nativePub, nativeSign, nativeVerify, sha3 } = require('./lib.cjs');
const NIST = JSON.parse(fs.readFileSync(path.join(__dirname, 'fixtures', 'nist-ml-dsa.json'), 'utf8')), SETS = ['ML-DSA-44', 'ML-DSA-65'], rnd = (n = 32) => new Uint8Array(crypto.randomBytes(n));
let lib, alg; test.before(async () => { lib = await load('vendor/pq.js'); alg = { 'ML-DSA-44': lib.ml_dsa44, 'ML-DSA-65': lib.ml_dsa65 }; });

test('the signing library is the pinned build, byte for byte', () => {
  assert.equal(crypto.createHash('sha256').update(fs.readFileSync(path.join(CLIENT, 'vendor/pq.js'))).digest('hex'), '8f5a04d5c347dded05fa7e2b5bcec00bc89e5e70eca491df4ffed23f73ff3982');
});
test('NIST vectors: 50 key generations', () => { assert.equal(NIST.keyGen.length, 50); for (const v of NIST.keyGen) { const k = alg[v.set].keygen(unhex(v.seed)); assert.equal(sha3(k.publicKey), v.pkHash, `${v.set} ${v.id}`); assert.equal(sha3(k.secretKey), v.skHash, `${v.set} ${v.id}`); } });
test('NIST vectors: signing, with and without fresh randomness', () => { assert.equal(NIST.sigGen.length, 8); for (const v of NIST.sigGen) assert.equal(sha3(alg[v.set].sign(unhex(v.sk), unhex(v.message), unhex(v.context), v.rnd ? unhex(v.rnd) : new Uint8Array(32))), v.sigHash, `${v.set} ${v.id}`); });
test('NIST vectors: good signatures pass, altered ones fail', () => { const why = new Set(); for (const v of NIST.sigVer) { let r = false; try { r = alg[v.set].verify(unhex(v.pk), unhex(v.message), unhex(v.signature), unhex(v.context)); } catch {} assert.equal(r, v.passes, `${v.set} ${v.id}: ${v.why}`); why.add(v.why); } assert.equal(why.size, 5); });

for (const set of SETS) {
  test(`${set}: the browser library and Node agree in both directions`, () => { for (let i = 0; i < 12; i++) { const seed = rnd(), msg = rnd(1 + i * 37), k = alg[set].keygen(seed); assert.deepEqual(Buffer.from(k.publicKey), nativePub(set, seed)); assert.ok(nativeVerify(set, k.publicKey, msg, alg[set].sign(k.secretKey, msg, undefined, rnd()))); assert.ok(alg[set].verify(k.publicKey, msg, new Uint8Array(nativeSign(set, seed, msg)))); } });
  test(`${set}: any changed byte breaks the signature`, () => { const k = alg[set].keygen(rnd()), msg = rnd(80), sig = alg[set].sign(k.secretKey, msg, undefined, rnd()), no = (m, s, p = k.publicKey) => { let r = false; try { r = alg[set].verify(p, m, s); } catch {} assert.equal(r, false); }; assert.ok(alg[set].verify(k.publicKey, msg, sig));
    for (let i = 0; i < 25; i++) { const s = sig.slice(), at = crypto.randomInt(s.length); s[at] ^= 1 << crypto.randomInt(8); no(msg, s); } const m = msg.slice(); m[3] ^= 1; no(m, sig); no(msg, sig, alg[set].keygen(rnd()).publicKey); no(msg, sig.slice(0, -1)); no(msg, new Uint8Array(sig.length)); });
}
test('sizes are the ones the pages quote', () => { const want = { 'ML-DSA-44': [1312, 2420], 'ML-DSA-65': [1952, 3309] }; for (const set of SETS) { const k = alg[set].keygen(rnd()); assert.deepEqual([k.publicKey.length, alg[set].sign(k.secretKey, rnd(), undefined, rnd()).length], want[set]); } });
test('SHA3-256 matches Node for many lengths', () => { for (const n of [0, 1, 31, 32, 135, 136, 137, 272, 1312, 5000]) { const b = rnd(n); assert.equal(hex(lib.sha3_256(b)), sha3(b)); } });
