'use strict';
// The browser half of a YEW account: per-chain keys, one-time signatures and what gets saved. The contract half is in
// contracts/test; contracts/test/JsVector.t.sol runs batches this code signed (contracts/test/fixtures/js-batch.json).
const test = require('node:test'), assert = require('assert'), fs = require('fs');
const { load, Storage } = require('./lib.cjs'), vector = require('../scripts/batch-vector.cjs');
let A, H; test.before(async () => { globalThis.localStorage = new Storage(); A = await load('account.js'); H = await load('hashsig.js'); });
const SECRET = '000102030405060708090a0b0c0d0e0f101112131415161718191a1b1c1d1e1f';

test('the batches the contract tests run are still what the browser code signs', async () => {
  assert.equal(fs.readFileSync(vector.FILE, 'utf8'), vector.text(await vector.make()), 'run node scripts/batch-vector.cjs, then forge test');
});

test('the fast keccak-256 agrees with two other implementations at every length that matters', async () => {
  const { keccak256 } = await load('keccak.js'), { keccak_256 } = await load('vendor/pq.js'), { keccak } = require('../server/evm.js'), crypto = require('crypto'), h = (b) => Buffer.from(b).toString('hex');
  assert.equal(h(keccak256(new Uint8Array(0))), 'c5d2460186f7233c927e7db2dcc703c0e500b653ca82273b7bfad8045d85a470');
  for (const n of [...Array(300).keys(), 407, 408, 543, 544, 1088, 2208, 4096, 65536]) { const b = new Uint8Array(crypto.randomBytes(n)), x = h(keccak256(b)); assert.equal(x, h(keccak_256(b)), 'noble ' + n); assert.equal(x, h(keccak(Buffer.from(b))), 'evm.js ' + n); }
  const out = new Uint8Array(40); keccak256(new TextEncoder().encode('abc'), out, 8); assert.equal(h(out.subarray(8)), '4e03657aea45a94fc7d47ba826c8d667c0d1e6e33a64a036ec44f58fa12d6c45'); assert.equal(h(out.subarray(0, 8)), '0000000000000000');
});

test('one secret makes different keys on every chain', () => {
  const ink = A.keysFor(SECRET, 57073); assert.match(ink, /^[0-9a-f]{64}$/); assert.equal(A.keysFor(SECRET, 57073), ink);
  for (const id of [1, 31337, 763373, 2 ** 40]) assert.notEqual(A.keysFor(SECRET, id), ink, String(id));
  assert.notEqual(A.keysFor(SECRET.replace(/f$/, 'e'), 57073), ink);
});

test('a signature leads back to its root, and nothing else does', () => {
  const master = H.bytes('0x' + A.keysFor(SECRET, 31337)), t = H.tree(master, 0), root = H.hex(H.rootOfTree(t.levels)), seed = t.seed;
  const digest = '0x' + 'a5'.repeat(32);
  for (const key of [0, 1, 511, 1022, 1023]) {
    const { sig, path } = H.sign(master, 0, key, digest, t.levels); assert.equal(sig.length, 67); assert.equal(path.length, 10);
    assert.equal(H.hex(H.rootOf(seed, 0, key, digest, sig, path)), root, 'key ' + key);
    assert.notEqual(H.hex(H.rootOf(seed, 0, key, '0x' + 'a4' + 'a5'.repeat(31), sig, path)), root, 'another digest');
    assert.notEqual(H.hex(H.rootOf(seed, 0, key ^ 1, digest, sig, path)), root, 'another key index');
    assert.notEqual(H.hex(H.rootOf(seed, 1, key, digest, sig, path)), root, 'another set');
  }
  // the checksum: raising one message digit lowers the sum, so no digit can be pushed up by copying a chain forward
  const d = H.digits('0x' + '00'.repeat(32)); assert.deepEqual(d.slice(64), [3, 12, 0]); // 64 × 15 = 960 = 0x3c0
  const e = H.digits('0x' + 'ff'.repeat(32)); assert.deepEqual(e.slice(64), [0, 0, 0]);
});

test('only a whole, current account is read back from storage', () => {
  const put = (v) => localStorage.setItem('yew_account', typeof v === 'string' ? v : JSON.stringify(v));
  const good = { v: 2, master: SECRET, chainId: 57073, seed: '0x' + '11'.repeat(32), root0: '0x' + '22'.repeat(32), epoch: 0, next: 0 };
  put(good); assert.equal(A.saved().chainId, 57073);
  for (const bad of [{ ...good, v: 1 }, { ...good, chainId: 0 }, { ...good, chainId: undefined }, { ...good, master: 'yew1abc' }, { seed: 'a'.repeat(64) }, '{not json', 'null']) { put(bad); assert.equal(A.saved(), null, JSON.stringify(bad)); }
  put(good); localStorage.setItem('yew_keys_0', 'x'); A.forget(); assert.equal(localStorage.getItem('yew_account'), null); assert.equal(localStorage.getItem('yew_keys_0'), null);
});

test('the digest covers the chain, the account, the key, the nonce, the deadline, the gas and every byte of every call', () => {
  const c = { chainId: 57073 }, who = '0x' + 'ab'.repeat(20), calls = [{ to: '0x' + 'cd'.repeat(20), value: 5n, data: '0x1234' }], a = { key: 3n, nonce: 2n, deadline: 1900000000n, gas: 300000n };
  const d = A.digestOf(c, who, 0, calls, a), seen = new Set([d]);
  const variants = [[{ chainId: 1 }, who, 0, calls, a], [c, '0x' + 'ac'.repeat(20), 0, calls, a], [c, who, 1, calls, a], [c, who, 0, [{ ...calls[0], value: 6n }], a], [c, who, 0, [{ ...calls[0], data: '0x1235' }], a], [c, who, 0, [{ ...calls[0], to: '0x' + 'ce'.repeat(20) }], a], [c, who, 0, [...calls, ...calls], a]];
  for (const k of ['key', 'nonce', 'deadline', 'gas']) variants.push([c, who, 0, calls, { ...a, [k]: a[k] + 1n }]);
  for (const v of variants) { const x = A.digestOf(...v); assert.ok(!seen.has(x), JSON.stringify(v, (k, y) => (typeof y === 'bigint' ? String(y) : y))); seen.add(x); }
});
