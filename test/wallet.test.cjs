'use strict';
const test = require('node:test'), assert = require('assert'), fs = require('fs'), path = require('path');
const { CLIENT, load, Storage, unhex, nativePub, nativeVerify, sha3 } = require('./lib.cjs');
let K; test.before(async () => { globalThis.localStorage = new Storage(); K = await load('keys.js'); }); test.beforeEach(() => { globalThis.localStorage = new Storage(); });
const SEED = '000102030405060708090a0b0c0d0e0f101112131415161718191a1b1c1d1e1f', ADDRESS = 'yew1373c7bf2cac5bd2a6c35933bab0fa1c951f22247';

test('the account example in the whitepaper is what the wallet code gives', async () => {
  const acct = await load('account.js'), hs = await load('hashsig.js'), k = acct.keysFor(SEED, 57073), t = hs.tree(hs.bytes('0x' + k), 0);
  const paper = fs.readFileSync(path.join(CLIENT, 'whitepaper.html'), 'utf8'), box = /id="vector">([\s\S]*?)<\/pre>/.exec(paper)[1].replace(/\s+/g, '');
  assert.equal(box, 'secret' + SEED + 'chain57073(Ink)seed' + hs.hex(t.seed).slice(2) + 'root' + hs.hex(hs.rootOfTree(t.levels)).slice(2));
  assert.notEqual(acct.keysFor(SEED, 1), k, 'another chain, other keys');
});
test('a new wallet is saved, read back, replaced and forgotten', () => {
  assert.equal(K.wallet(), null); const a = K.saveWallet(); assert.match(a.seed, /^[0-9a-f]{64}$/); assert.match(a.addr, K.ADDR); assert.equal(a.saved, true); assert.equal(K.wallet().addr, a.addr);
  const b = K.saveWallet(); assert.notEqual(a.seed, b.seed); assert.equal(K.wallet().addr, b.addr); K.saveWallet('  ' + a.seed.toUpperCase() + '\n'); assert.equal(K.wallet().addr, a.addr); K.forgetWallet(); assert.equal(K.wallet(), null);
});
test('a bad seed is refused and leaves the saved wallet alone', () => { const a = K.saveWallet(); for (const s of ['', 'abc', 'z'.repeat(64), '0'.repeat(63), '0'.repeat(65)]) assert.throws(() => K.saveWallet(s), /64 characters/); assert.equal(K.wallet().addr, a.addr); localStorage.setItem('yew_seed', 'broken'); assert.equal(K.wallet(), null); });
test('with storage blocked the wallet still opens and says it was not saved', () => { globalThis.localStorage = { getItem() { throw new Error('blocked'); }, setItem() { throw new Error('blocked'); }, removeItem() { throw new Error('blocked'); } }; const w = K.saveWallet(); assert.equal(w.saved, false); assert.match(w.addr, K.ADDR); assert.equal(K.wallet(), null); K.forgetWallet(); });
test('signatures check out in Node and no two are the same', () => { const w = K.saveWallet(), a = w.sign('hello'), b = w.sign('hello'); assert.notEqual(a, b); for (const s of [a, b]) { assert.equal(s.length, 4840); assert.ok(nativeVerify('ML-DSA-44', unhex(w.pub), 'hello', unhex(s))); assert.ok(!nativeVerify('ML-DSA-44', unhex(w.pub), 'hellO', unhex(s))); } });
test('the validator key is ML-DSA-65 and separate from the wallet', () => { const w = K.saveWallet(), v = K.validator('Moss'); assert.equal(v.name, 'Moss'); assert.notEqual(v.seed, w.seed); assert.equal(v.pub.length, 3904); assert.equal(K.validator('Other').addr, v.addr); assert.equal(K.validator().name, 'Moss'); assert.ok(nativeVerify('ML-DSA-65', unhex(v.pub), 'x', unhex(v.sign('x')))); K.forgetValidator(); assert.equal(K.savedValidator(), null); assert.equal(K.wallet().addr, w.addr); });
test('signed text has its fields in alphabetical order', () => { assert.equal(K.canon({ to: 'b', amount: 1, chain: 'c' }), '{"amount":1,"chain":"c","to":"b"}'); });
test('a transfer sends the public key and signature, never the seed', async () => {
  const w = K.saveWallet(), to = K.addressOf(new Uint8Array(1312)), sent = []; globalThis.fetch = async (url, init) => { sent.push([url, init]); return new Response('{"hash":"ok"}', { status: 200 }); };
  const r = await K.transfer(w, to, 2.5, 7); assert.deepEqual(r, { status: 200, hash: 'ok' }); assert.equal(sent.length, 1); const [url, init] = sent[0], b = JSON.parse(init.body); assert.equal(url, '/api/tx'); assert.equal(init.method, 'POST');
  assert.deepEqual(Object.keys(b).sort(), ['amount', 'fee', 'from', 'nonce', 'pub', 'sig', 'to']); assert.ok(!init.body.includes(w.seed)); assert.equal('yew1' + sha3(unhex(b.pub)).slice(0, 40), b.from);
  const text = JSON.stringify({ amount: 2.5, chain: 'yew-testnet-1', fee: 0.001, from: w.addr, nonce: 7, to }); assert.ok(nativeVerify('ML-DSA-44', unhex(b.pub), text, unhex(b.sig)));
});
test('no node: sending explains itself instead of throwing', async () => { const w = K.saveWallet(); globalThis.fetch = async () => { throw new TypeError('network'); }; assert.deepEqual(await K.transfer(w, w.addr, 1, 0), { status: 0, error: 'The node is not reachable right now.' }); globalThis.fetch = async () => new Response('<html>', { status: 502 }); assert.deepEqual(await K.post('/api/x', {}), { status: 502, error: 'The node answered 502' }); });
