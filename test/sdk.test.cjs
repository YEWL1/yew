'use strict';
const test = require('node:test'), assert = require('assert'), crypto = require('crypto'), fs = require('fs'), os = require('os'), path = require('path'), { spawnSync } = require('child_process');
const { CLIENT, load, unhex, nativePub, nativeSign, nativeVerify, hex } = require('./lib.cjs');
let S; test.before(async () => { S = await load('yew.js'); });

test('wallet(): new, and back again from its seed', async () => { const a = await S.wallet(), b = await S.wallet(a.seed); assert.equal(a.pub, b.pub); assert.equal(a.pub, hex(nativePub('ML-DSA-44', unhex(a.seed)))); assert.ok(nativeVerify('ML-DSA-44', unhex(a.pub), 'hi', unhex(b.sign('hi')))); await assert.rejects(S.wallet('nope'), /64 hex/); });
test('verify(): both schemes, and nothing else', async () => { for (const set of ['ML-DSA-44', 'ML-DSA-65']) { const seed = crypto.randomBytes(32), pub = hex(nativePub(set, seed)), sig = hex(nativeSign(set, seed, 'hi')); assert.equal(await S.verify('hi', pub, sig, set), true); assert.equal(await S.verify('ho', pub, sig, set), false); assert.equal(await S.verify('hi', pub, 'zz', set), false); } await assert.rejects(S.verify('hi', '00', '00', 'RSA'), /unknown scheme/); });
const inNode = (code) => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'sdk-')); try { fs.mkdirSync(path.join(dir, 'vendor')); fs.writeFileSync(path.join(dir, 'package.json'), '{"type":"module"}'); fs.copyFileSync(path.join(CLIENT, 'yew.js'), path.join(dir, 'yew.js')); fs.copyFileSync(path.join(CLIENT, 'vendor/pq.js'), path.join(dir, 'vendor/pq.js'));
    fs.writeFileSync(path.join(dir, 'a.js'), code); return spawnSync(process.execPath, ['a.js'], { cwd: dir, encoding: 'utf8' }); } finally { fs.rmSync(dir, { recursive: true, force: true }); }
};
test('it runs in plain Node with vendor/pq.js next to it', () => { const r = inNode("import { wallet, verify } from './yew.js'; const w = await wallet('00'.repeat(32)); console.log(w.pub, await verify('hi', w.pub, w.sign('hi')));"); assert.equal(r.stdout.trim(), hex(nativePub('ML-DSA-44', Buffer.alloc(32))) + ' true', r.stderr); });
test('the four lines in the docs do what they say', () => {
  const code = /<pre class="code" id="four">([\s\S]*?)<\/pre>/.exec(fs.readFileSync(path.join(CLIENT, 'docs.html'), 'utf8'))[1]; assert.equal(code.split('\n').length, 4);
  const r = inNode(code.replace("'/yew.js'", "'./yew.js'").replace(/^await (verify\(.*\));.*$/m, "console.log(await $1, await verify('hallo', me.pub, sig));")); assert.equal(r.stdout.trim(), 'true false', r.stderr);
});
