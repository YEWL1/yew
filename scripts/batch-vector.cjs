// Two batches signed by the browser's own code (client/account.js and client/hashsig.js), written to
// contracts/test/fixtures/js-batch.json. contracts/test/JsVector.t.sol runs them in the real contracts, and
// test/account.test.cjs checks that the file is still what the browser code gives. Together they tie the two halves:
// whatever the page signs is what the account checks.
//   node scripts/batch-vector.cjs           writes the file
'use strict';
const fs = require('fs'), path = require('path');
const { load, Storage } = require('../test/lib.cjs');
const FILE = path.join(__dirname, '..', 'contracts', 'test', 'fixtures', 'js-batch.json');

// A secret everyone knows (it is in the whitepaper), so never keep anything in its account.
const SECRET = '000102030405060708090a0b0c0d0e0f101112131415161718191a1b1c1d1e1f';
const CHAIN = 31337; // Foundry's test chain; the same secret gives other keys on Ink
const FACTORY = '0x00000000000000000000000000000000000f4c70'; // where the test puts the factory
const DEAD = '0x000000000000000000000000000000000000dead';

async function make() {
  globalThis.localStorage ||= new Storage();
  const acct = await load('account.js'), hs = await load('hashsig.js');
  const initCodeHash = JSON.parse(fs.readFileSync(path.join(__dirname, '..', 'contracts', 'deployments', 'account.json'), 'utf8')).initCodeHash;
  const c = { chainId: CHAIN, factory: FACTORY, initCodeHash };
  const master = hs.bytes('0x' + acct.keysFor(SECRET, CHAIN)), t = hs.tree(master, 0);
  const root0 = hs.hex(hs.rootOfTree(t.levels)), seed = hs.hex(t.seed), account = acct.addressOf(c, root0, seed);
  const batch = (calls, auth) => {
    const digest = acct.digestOf(c, account, 0, calls, auth), { sig, path: p } = hs.sign(master, 0, Number(auth.key), digest, t.levels);
    return { to: calls.map((x) => x.to), value: calls.map((x) => String(x.value)), data: calls.map((x) => x.data), auth: [auth.key, auth.nonce, auth.deadline, auth.gas].map(String), sig, path: p, digest };
  };
  const year2100 = 4102444800n;
  return {
    note: 'Signed by client/account.js and client/hashsig.js. Regenerate with node scripts/batch-vector.cjs. The secret is public: never use it.',
    secret: SECRET, chainId: CHAIN, factory: FACTORY, initCodeHash, root0, seed, account,
    // opens the account and pays 0.25 ETH, plus a call that carries data
    b0: batch([{ to: DEAD, value: 250000000000000000n, data: '0x' }, { to: DEAD, value: 0n, data: '0x1234abcd' }], { key: 0n, nonce: 0n, deadline: year2100, gas: 200000n }),
    // the open account, next key and nonce
    b1: batch([{ to: DEAD, value: 1000n, data: '0x' }], { key: 1n, nonce: 1n, deadline: year2100, gas: 100000n }),
  };
}
const text = (v) => JSON.stringify(v, null, 1) + '\n';
module.exports = { make, text, FILE };
if (require.main === module) make().then((v) => { fs.mkdirSync(path.dirname(FILE), { recursive: true }); fs.writeFileSync(FILE, text(v)); console.log('wrote', path.relative(process.cwd(), FILE), 'account', v.account); });
