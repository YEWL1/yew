'use strict';
// The relay against a fake line to Ink: what it refuses, what it sends, and that it cannot be talked into paying for
// batches that would not run. (The real thing was run end to end against a local chain; see contracts/README.md.)
const test = require('node:test'), assert = require('assert');
const makeRelay = require('../server/relay.js'), { parseBatch } = makeRelay, { selector } = require('../server/abi.js');

// a well-known development key (the first account of every local test chain), never used on Ink
const KEY = '0xac0974bec39a17e36ba4a6b4d238ff944bacb478cbed5efcae784d7bf4f2ff80', ME = '0xf39fd6e51aad88f6f4ce6ab8827279cfffb92266';
const W = '0x' + '11'.repeat(32), conf = { deployed: true, chainId: 57073, factory: '0x' + 'fa'.repeat(20), initCodeHash: '0x' + 'cd'.repeat(32) };
const batch = (over = {}) => ({ root0: W, seed: W, calls: [{ to: '0x' + 'ab'.repeat(20), value: '1000', data: '0x1234' }], auth: { key: 3, nonce: 2, deadline: 1900000000, gas: 400000 }, sig: Array(67).fill(W), path: Array(10).fill(W), ...over });

// a fake Ink: answers each method from `on`, records what was asked
function ink(on = {}) {
  const asked = [], state = { nonce: 7 };
  const rpc = async (method, params) => {
    asked.push([method, params]);
    if (on[method]) return on[method](params, state);
    switch (method) {
      case 'eth_getCode': return '0x';
      case 'eth_call': return '0x' + '0'.repeat(63) + '1';
      case 'eth_estimateGas': return '0x' + (300000).toString(16);
      case 'eth_getBlockByNumber': return { baseFeePerGas: '0x' + (300000).toString(16) };
      case 'eth_maxPriorityFeePerGas': return '0xf4240';
      case 'eth_getTransactionCount': return '0x' + state.nonce.toString(16);
      case 'eth_sendRawTransaction': return '0x' + 'ee'.repeat(32);
      case 'eth_getBalance': return '0x' + (10n ** 16n).toString(16);
      default: throw new Error('unexpected ' + method);
    }
  };
  return { rpc, asked, sent: () => asked.filter(([m]) => m === 'eth_sendRawTransaction').map(([, p]) => p[0]) };
}
const env = (over = {}) => ({ RELAYER_KEY: KEY, ...over });
const fails = async (p, status, re) => { try { await p; } catch (e) { assert.equal(e.status, status, e.message); if (re) assert.match(e.message, re); return e; } assert.fail('expected a refusal'); };

test('a batch is checked field by field, with plain words', () => {
  const max = 3000000n, ok = parseBatch(batch({ root0: W.toUpperCase().replace('0X', '0x') }), max);
  assert.equal(ok.root0, W); assert.deepEqual(ok.calls[0], ['0x' + 'ab'.repeat(20), 1000n, '0x1234']); assert.deepEqual(ok.auth, [3n, 2n, 1900000000n, 400000n]);
  const no = [[null, /JSON/], [batch({ root0: '0x12' }), /32-byte/], [batch({ calls: [] }), /1 to 10/], [batch({ calls: Array(11).fill(batch().calls[0]) }), /1 to 10/],
    [batch({ calls: [{ to: 'yew1abc', data: '0x' }] }), /bad address/], [batch({ calls: [{ to: '0x' + 'ab'.repeat(20), data: '0x123' }] }), /bad data/],
    [batch({ calls: [{ to: '0x' + 'ab'.repeat(20), data: '0x' + '00'.repeat(24 * 1024 + 1) }] }), /bad data/], [batch({ calls: [{ to: '0x' + 'ab'.repeat(20), value: '-1' }] }), /out of range/],
    [batch({ auth: { key: 1024, nonce: 0, deadline: 1, gas: 1 } }), /key is out of range/], [batch({ auth: { key: 1, nonce: 0, deadline: 1, gas: 3000001 } }), /gas is out of range/],
    [batch({ auth: { key: 'x', nonce: 0, deadline: 1, gas: 1 } }), /not a number/], [batch({ sig: Array(66).fill(W) }), /67 words/], [batch({ path: Array(11).fill(W) }), /10 words/]];
  for (const [b, re] of no) assert.throws(() => parseBatch(b, max), (e) => e.status === 400 && re.test(e.message), JSON.stringify(b).slice(0, 80));
});

test('without deployed contracts or a key, the relay is off and says why', async () => {
  const f = ink(), off = makeRelay({ ...conf, deployed: false }, f.rpc, env()), nokey = makeRelay(conf, f.rpc, {});
  assert.equal(off.on, false); assert.match((await off.info()).why, /not deployed yet/); await fails(off.send(batch(), '1.1.1.1'), 503, /not deployed yet/);
  assert.equal(nokey.on, false); assert.match((await nokey.info()).why, /No relay key/); await fails(nokey.send(batch(), '1.1.1.1'), 503, /own wallet/);
  assert.equal(f.asked.length, 0, 'nothing was asked of Ink');
});

test('a good batch for a new account goes to the factory, signed by the relay key', async () => {
  const f = ink(), r = makeRelay(conf, f.rpc, env());
  assert.equal(r.address, ME); const i = await r.info(); assert.equal(i.on, true); assert.equal(i.address, ME); assert.equal(i.balance, String(10n ** 16n));
  const out = await r.send(batch(), '1.1.1.1'); assert.equal(out.open, false); assert.match(out.account, /^0x[0-9a-f]{40}$/); assert.match(out.hash, /^0x[0-9a-f]{64}$/);
  const call = f.asked.find(([m]) => m === 'eth_call')[1][0]; assert.equal(call.to, conf.factory); assert.equal(call.from, ME);
  assert.ok(call.data.startsWith(selector('createAndExecute(bytes32,bytes32,(address,uint256,bytes)[],(uint256,uint256,uint256,uint256),bytes32[67],bytes32[10])')));
  const raw = f.sent(); assert.equal(raw.length, 1); assert.ok(raw[0].startsWith('0x02'), 'an EIP-1559 transaction');
  assert.ok(raw[0].includes(call.data.slice(2)), 'it carries exactly the simulated call');
});

test('an open account is called directly, and the relay counts its own nonce', async () => {
  const f = ink({ eth_getCode: () => '0x6001' }), r = makeRelay(conf, f.rpc, env());
  const a = await r.send(batch(), '1.1.1.1'), b = await r.send(batch(), '1.1.1.2'); assert.equal(a.open, true); assert.notEqual(a.hash, b.hash);
  const call = f.asked.find(([m]) => m === 'eth_call')[1][0]; assert.equal(call.to, a.account);
  assert.ok(call.data.startsWith(selector('execute((address,uint256,bytes)[],(uint256,uint256,uint256,uint256),bytes32[67],bytes32[10])')));
  assert.equal(f.asked.filter(([m]) => m === 'eth_getTransactionCount').length, 1, 'read once, then counted');
});

test('a batch that would fail, or is out of date, is refused before any gas is spent', async () => {
  const failing = ink({ eth_call: () => { throw Object.assign(new Error('execution reverted'), { data: '0xdeadbeef' }); } });
  const e = await fails(makeRelay(conf, failing.rpc, env()).send(batch(), '1.1.1.1'), 400, /would fail on Ink/); assert.equal(e.data, '0xdeadbeef'); assert.equal(failing.sent().length, 0);
  const stale = ink({ eth_call: () => '0x' + '0'.repeat(64) });
  await fails(makeRelay(conf, stale.rpc, env()).send(batch(), '1.1.1.1'), 400, /out of date/); assert.equal(stale.sent().length, 0);
});

test('limits: per address, per account, and a daily gas budget', async () => {
  const f = ink(), r = makeRelay(conf, f.rpc, env({ RELAY_PER_IP_HOUR: 2 }));
  await r.send(batch(), '9.9.9.9'); await r.send(batch(), '9.9.9.9'); await fails(r.send(batch(), '9.9.9.9'), 429, /Too many/); await r.send(batch(), '8.8.8.8');
  const g = ink(), acct = makeRelay(conf, g.rpc, env({ RELAY_PER_ACCOUNT_HOUR: 1 }));
  await acct.send(batch(), '1.0.0.1'); await fails(acct.send(batch(), '1.0.0.2'), 429); await acct.send(batch({ seed: '0x' + '22'.repeat(32) }), '1.0.0.3');
  // 300,000 gas estimated becomes 370,000 with the margin; at (2 × 300,000 + 1,000,000) wei a gas that is 5.92e11 wei a batch
  const h = ink(), cap = makeRelay(conf, h.rpc, env({ RELAY_DAILY_WEI: String(592000000000n * 2n) }));
  await cap.send(batch(), '2.0.0.1'); await cap.send(batch({ seed: '0x' + '33'.repeat(32) }), '2.0.0.2');
  await fails(cap.send(batch({ seed: '0x' + '44'.repeat(32) }), '2.0.0.3'), 503, /budget/); assert.equal(h.sent().length, 2);
  await fails(makeRelay(conf, ink().rpc, env({ RELAY_MAX_BATCH_GAS: 100000 })).send(batch(), '3.0.0.1'), 400, /gas is out of range/);
});

test('when Ink refuses a transaction, the relay reads its nonce again', async () => {
  let refuse = true; const f = ink({ eth_sendRawTransaction: () => { if (refuse) { refuse = false; throw new Error('nonce too low'); } return '0x' + 'ee'.repeat(32); } });
  const r = makeRelay(conf, f.rpc, env()); await fails(r.send(batch(), '1.1.1.1'), 502, /Ink refused/); await r.send(batch(), '1.1.1.2');
  assert.equal(f.asked.filter(([m]) => m === 'eth_getTransactionCount').length, 2);
});
