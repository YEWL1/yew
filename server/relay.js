// The relay: takes a batch a YEW account has already signed, checks it would run, and pays its gas on Ink. It cannot
// change the batch (the signature covers every call, the deadline and the gas) and it cannot move anything on its own;
// the account contract does not care who sends a batch. It refuses anything that is not a YEW account's own batch, and
// it keeps to a daily gas budget and simple per-address limits, so it cannot be drained by spam.
'use strict';
const { addressOf, signTx } = require('./sender.js');
const { kec, encode, encodeCall, isAddress } = require('./abi.js');

const B32 = /^0x[0-9a-fA-F]{64}$/, HEX = /^0x([0-9a-fA-F]{2})*$/;
const CALL = '(address,uint256,bytes)', AUTH = '(uint256,uint256,uint256,uint256)';
const MAX_CALLS = 10, MAX_DATA = 24 * 1024, HOUR = 3600e3;

function bad(msg) { return Object.assign(new Error(msg), { status: 400 }); }
function uint(v, max, what) { let n; try { n = BigInt(v); } catch { throw bad(what + ' is not a number'); } if (n < 0n || n > max) throw bad(what + ' is out of range'); return n; }

/** Check a request body and turn it into typed values. Throws a 400 error with plain words. */
function parseBatch(b, maxGas) {
  if (!b || typeof b !== 'object') throw bad('send JSON');
  if (!B32.test(b.root0 || '') || !B32.test(b.seed || '')) throw bad('root0 and seed must be 32-byte hex');
  if (!Array.isArray(b.calls) || b.calls.length < 1 || b.calls.length > MAX_CALLS) throw bad(`a batch has 1 to ${MAX_CALLS} calls`);
  const calls = b.calls.map((x, i) => {
    if (!x || !isAddress(x.to)) throw bad(`call ${i + 1}: bad address`);
    if (!HEX.test(x.data || '0x') || (x.data || '0x').length > 2 + 2 * MAX_DATA) throw bad(`call ${i + 1}: bad data`);
    return [x.to.toLowerCase(), uint(x.value || 0, 2n ** 128n, `call ${i + 1} value`), x.data || '0x'];
  });
  const a = b.auth || {};
  const auth = [uint(a.key, 1023n, 'key'), uint(a.nonce, 2n ** 64n - 1n, 'nonce'), uint(a.deadline, 2n ** 64n - 1n, 'deadline'), uint(a.gas, maxGas, 'gas')];
  if (!Array.isArray(b.sig) || b.sig.length !== 67 || !b.sig.every((s) => B32.test(s))) throw bad('sig must be 67 words');
  if (!Array.isArray(b.path) || b.path.length !== 10 || !b.path.every((s) => B32.test(s))) throw bad('path must be 10 words');
  return { root0: b.root0.toLowerCase(), seed: b.seed.toLowerCase(), calls, auth, sig: b.sig.map((s) => s.toLowerCase()), path: b.path.map((s) => s.toLowerCase()) };
}

module.exports = function relay(conf, rpc, env = process.env) {
  const key = /^(0x)?[0-9a-fA-F]{64}$/.test(env.RELAYER_KEY || '') ? (env.RELAYER_KEY.startsWith('0x') ? env.RELAYER_KEY : '0x' + env.RELAYER_KEY) : null;
  const on = !!(key && conf.deployed);
  const me = key ? addressOf(key) : null;
  const maxGas = BigInt(env.RELAY_MAX_BATCH_GAS || 3000000), dailyCap = BigInt(env.RELAY_DAILY_WEI || 5e15), perIp = +(env.RELAY_PER_IP_HOUR || 30), perAccount = +(env.RELAY_PER_ACCOUNT_HOUR || 60);
  const seen = new Map(); // limit key -> recent times
  let day = '', spent = 0n, nonce = null, queue = Promise.resolve();

  const allow = (k, max) => { const t = Date.now(), list = (seen.get(k) || []).filter((x) => t - x < HOUR); if (list.length >= max) return false; list.push(t); seen.set(k, list); return true; };
  setInterval(() => { const t = Date.now(); for (const [k, v] of seen) if (!v.some((x) => t - x < HOUR)) seen.delete(k); }, 10 * 60e3).unref();
  const accountOf = (root0, seed) => '0x' + kec('0xff' + conf.factory.slice(2) + kec(encode(['bytes32', 'bytes32'], [root0, seed])).slice(2) + conf.initCodeHash.slice(2)).slice(26);

  async function info() {
    if (!on) return { on: false, why: !conf.deployed ? 'The contracts are not deployed yet.' : 'No relay key is set on this server.' };
    const bal = BigInt(await rpc('eth_getBalance', [me, 'latest']).catch(() => '0x0'));
    return { on: true, address: me, balance: bal.toString(), spentToday: spent.toString(), dailyCap: dailyCap.toString(), maxBatchGas: maxGas.toString() };
  }

  async function send(body, ip) {
    if (!on) throw Object.assign(new Error(conf.deployed ? 'The relay is off on this server. Send it from your own wallet.' : 'The contracts are not deployed yet.'), { status: 503 });
    const b = parseBatch(body, maxGas), account = accountOf(b.root0, b.seed);
    if (!allow('ip:' + ip, perIp) || !allow('acct:' + account, perAccount)) throw Object.assign(new Error('Too many batches from here in the last hour. Send it from your own wallet, or wait.'), { status: 429 });
    const open = (await rpc('eth_getCode', [account, 'latest'])) !== '0x';
    const args = [b.calls, b.auth, b.sig, b.path];
    const to = open ? account : conf.factory;
    const data = open ? encodeCall(`execute(${CALL}[],${AUTH},bytes32[67],bytes32[10])`, args) : encodeCall(`createAndExecute(bytes32,bytes32,${CALL}[],${AUTH},bytes32[67],bytes32[10])`, [b.root0, b.seed, ...args]);
    // It must run to the end: the relay pays only for batches that do something. A batch that would fail makes this call
    // fail with its reason (the account fails the whole transaction); one that is stale or late returns false.
    let result;
    try { result = await rpc('eth_call', [{ from: me, to, data }, 'latest']); } catch (e) { throw Object.assign(new Error('This batch would fail on Ink.'), { status: 400, data: e.data }); }
    if (BigInt(result || '0x0') !== 1n) throw Object.assign(new Error('This batch is out of date: its deadline passed or a newer one landed.'), { status: 400 });
    const gas = (BigInt(await rpc('eth_estimateGas', [{ from: me, to, data }, 'latest'])) * 6n) / 5n + 10000n;
    return (queue = queue.catch(() => {}).then(async () => {
      const [block, tip] = await Promise.all([rpc('eth_getBlockByNumber', ['latest', false]), rpc('eth_maxPriorityFeePerGas', []).catch(() => '0xf4240')]);
      const maxPriorityFeePerGas = BigInt(tip), maxFeePerGas = BigInt(block.baseFeePerGas) * 2n + maxPriorityFeePerGas, cost = gas * maxFeePerGas;
      const today = new Date().toISOString().slice(0, 10); if (today !== day) { day = today; spent = 0n; }
      if (spent + cost > dailyCap) throw Object.assign(new Error('The relay has used its gas budget for today. Send it from your own wallet.'), { status: 503 });
      if (nonce === null) nonce = BigInt(await rpc('eth_getTransactionCount', [me, 'pending']));
      const tx = signTx({ chainId: conf.chainId, nonce, maxPriorityFeePerGas, maxFeePerGas, gas, to, value: 0n, data }, key);
      try { await rpc('eth_sendRawTransaction', [tx.raw]); } catch (e) { nonce = null; throw Object.assign(new Error('Ink refused the transaction: ' + e.message), { status: 502 }); }
      nonce += 1n; spent += cost;
      return { hash: tx.hash, account, open };
    }));
  }
  return { on, address: me, info, send };
};
module.exports.parseBatch = parseBatch;
