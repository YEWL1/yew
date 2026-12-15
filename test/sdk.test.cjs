'use strict';
const test = require('node:test'), assert = require('assert'), crypto = require('crypto'), fs = require('fs'), os = require('os'), path = require('path'), { spawnSync } = require('child_process');
const { CLIENT, load, unhex, nativePub, nativeSign, nativeVerify, sha3, hex } = require('./lib.cjs');
let S; test.before(async () => { S = await load('yew.js'); });
const reply = (result) => new Response(JSON.stringify({ jsonrpc: '2.0', id: 1, result }));

test('wallet(): new, and back again from its seed', async () => { const a = await S.wallet(), b = await S.wallet(a.seed); assert.equal(a.address, b.address); assert.equal(a.address, 'yew1' + sha3(nativePub('ML-DSA-44', unhex(a.seed))).slice(0, 40)); await assert.rejects(S.wallet('nope'), /64 hex/); });
test('verify(): both schemes, and nothing else', async () => { for (const set of ['ML-DSA-44', 'ML-DSA-65']) { const seed = crypto.randomBytes(32), pub = hex(nativePub(set, seed)), sig = hex(nativeSign(set, seed, 'hi')); assert.equal(await S.verify('hi', pub, sig, set), true); assert.equal(await S.verify('ho', pub, sig, set), false); assert.equal(await S.verify('hi', pub, 'zz', set), false); } await assert.rejects(S.verify('hi', '00', '00', 'RSA'), /unknown scheme/); });
test('send(): asks for the nonce, signs the exact text, sends no secret', async () => {
  const w = await S.wallet(), to = 'yew1' + 'ab'.repeat(20), calls = []; globalThis.fetch = async (url, init) => { const b = JSON.parse(init.body); calls.push([url, b]); return reply(b.method === 'yew_getAccount' ? { nonce: 4 } : { hash: 'h' }); };
  const r = await new S.YEW('https://node.test/rpc').send(w, to, 12.5); assert.deepEqual(r, { hash: 'h' }); assert.deepEqual(calls.map((c) => c[1].method), ['yew_getAccount', 'yew_sendTransaction']); assert.ok(calls.every((c) => c[0] === 'https://node.test/rpc')); const [t] = calls[1][1].params;
  assert.ok(nativeVerify('ML-DSA-44', unhex(t.pub), JSON.stringify({ amount: 12.5, chain: 'yew-testnet-1', fee: 0.001, from: w.address, nonce: 4, to }), unhex(t.sig))); assert.ok(!JSON.stringify(calls).includes(w.seed));
});
test('an error from the node reaches the caller with its code', async () => { globalThis.fetch = async () => new Response('{"jsonrpc":"2.0","id":null,"error":{"code":-32000,"message":"no node"}}', { status: 503 }); await assert.rejects(new S.YEW('https://node.test/rpc').blockNumber(), (e) => e.code === -32000 && e.message === 'no node'); });
test('outside a web page the RPC address has to be given', () => { assert.throws(() => new S.YEW(), /pass the RPC address/); });
const inNode = (code) => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'sdk-')); try { fs.mkdirSync(path.join(dir, 'vendor')); fs.writeFileSync(path.join(dir, 'package.json'), '{"type":"module"}'); fs.copyFileSync(path.join(CLIENT, 'yew.js'), path.join(dir, 'yew.js')); fs.copyFileSync(path.join(CLIENT, 'vendor/pq.js'), path.join(dir, 'vendor/pq.js'));
    fs.writeFileSync(path.join(dir, 'a.js'), code); return spawnSync(process.execPath, ['a.js'], { cwd: dir, encoding: 'utf8' }); } finally { fs.rmSync(dir, { recursive: true, force: true }); }
};
test('it runs in plain Node with vendor/pq.js next to it', () => { const r = inNode("import { wallet, verify } from './yew.js'; const w = await wallet('00'.repeat(32)); console.log(w.address, await verify('hi', w.pub, w.sign('hi')));"); assert.equal(r.stdout.trim(), 'yew1' + sha3(nativePub('ML-DSA-44', Buffer.alloc(32))).slice(0, 40) + ' true', r.stderr); });
test('the four lines in the docs do what they say', () => {
  const code = /<pre class="code" id="four">([\s\S]*?)<\/pre>/.exec(fs.readFileSync(path.join(CLIENT, 'docs.html'), 'utf8'))[1]; assert.equal(code.split('\n').length, 4);
  const r = inNode(code.replace("'/yew.js'", "'./yew.js'").replace(/^await (verify\(.*\));.*$/m, "console.log(await $1, await verify('hallo', me.pub, sig), me.address);")); assert.match(r.stdout.trim(), /^true false yew1[0-9a-f]{40}$/, r.stderr);
});
