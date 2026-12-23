// The YEW account in this browser. One 32-byte master secret makes every key set; the account on Ink moves only on a
// HashSig signature from one of those keys, and whoever carries the transaction (the relay, or your own browser wallet)
// only pays the gas.
//
// The rule that keeps the keys safe: a Winternitz key that signs two different messages can be forged, so this file
// writes "key k is used" to storage BEFORE it makes the signature, and never signs with a key at or below one already
// used, whatever happened to the transaction. Every batch is simulated first, without a signature, so a batch that would
// fail costs no key. The last key of each set only ever signs one fixed message (install the next set), so it can be
// signed again on another device without harm.
import { sign, fromLeaves, rootOfTree, hex, bytes, LAST_KEY } from '/hashsig.js';
import { config, deployed, rpc, call, estimate, encodeCall, encode, decode, keccak, codeAt, balance, explain, readable } from '/ink.js';

const STORE = 'yew_account', SETS = 'yew_keys_';
const store = {
  get: (k) => { try { return localStorage.getItem(k); } catch { return null; } },
  set: (k, v) => { try { localStorage.setItem(k, v); return true; } catch { return false; } },
  del: (k) => { try { localStorage.removeItem(k); } catch {} },
};
// The two lines marked rename:keep are part of the protocol: the account contract checks BATCH, and TAG decides which keys
// a secret makes. scripts/rename.cjs leaves them as they are, so renaming the project never changes a signature or a key.
export const BATCH = keccak('YEW account batch v1'); // rename:keep
const ROTATION_GAS = 120000n, MARGIN_ON_RESTORE = 16;
const isMaster = (s) => /^[0-9a-f]{64}$/.test(s || '');
const TAG = [...new TextEncoder().encode('YEW account keys')].map((b) => b.toString(16).padStart(2, '0')).join(''); // rename:keep
/** The key material for one chain. One secret makes different keys on every chain, so a key used on one chain is never
 * used again on another, even where the factory sits at the same address. Everything hashsig.js calls "master" is this. */
export const keysFor = (master, chainId) => keccak('0x' + master + TAG + BigInt(chainId).toString(16).padStart(64, '0')).slice(2);
const now = () => Math.floor(Date.now() / 1000);

// ---------- key sets ----------
/** Build key set `epoch` in a worker. Calls progress(0..1). Resolves to { seed, root, leaves } as hex. */
export function buildSet(master, epoch, progress) {
  return new Promise((resolve, reject) => {
    let w;
    try { w = new Worker('/hashsig-worker.js', { type: 'module' }); } catch (e) { return reject(new Error('This browser cannot run the key maker: ' + e.message)); }
    w.onmessage = (e) => { const d = e.data; if (d.progress !== undefined) return progress && progress(d.progress); w.terminate(); d.error ? reject(new Error(d.error)) : resolve(d); };
    w.onerror = (e) => { w.terminate(); reject(new Error(e.message || 'The key maker stopped.')); };
    w.postMessage({ master, epoch });
  });
}
const savedSet = (epoch) => { const s = store.get(SETS + epoch); return s && /^[0-9a-f]{65536}$/.test(s) ? s : null; };
async function ensureSet(acct, epoch, progress) {
  let leaves = savedSet(epoch);
  if (!leaves) { const made = await buildSet(keysFor(acct.master, acct.chainId), epoch, progress); leaves = made.leaves.slice(2); store.set(SETS + epoch, leaves); }
  const levels = fromLeaves(bytes(acct.seed), epoch, bytes(leaves));
  return { leaves, levels, root: hex(rootOfTree(levels)) };
}

// ---------- the saved account ----------
const read = () => { try { const a = JSON.parse(store.get(STORE) || 'null'); return a && a.v === 2 && isMaster(a.master) && a.chainId > 0 ? a : null; } catch { return null; } };
const write = (a) => store.set(STORE, JSON.stringify(a));
/** The account saved in this browser, or null: { master, chainId, seed, root0, epoch, next, last }. */
export const saved = () => read();
export function forget() { const a = read(); store.del(STORE); for (let e = 0; e <= ((a && a.epoch) || 0) + 1; e++) store.del(SETS + e); }

/** Make a new account (or restore one from its 64-character secret). Builds key set 0: about a million hashes. */
export async function create(master, progress) {
  const fresh = !master;
  master = (master || [...crypto.getRandomValues(new Uint8Array(32))].map((b) => b.toString(16).padStart(2, '0')).join('')).trim().toLowerCase().replace(/^0x/, '');
  if (!isMaster(master)) throw new Error('A secret is 64 characters, 0-9 and a-f.');
  const chainId = Number((await config()).chainId) || 57073;
  const set = await buildSet(keysFor(master, chainId), 0, progress);
  // restored accounts start well past the last key the chain has seen (see `pickKey`)
  const acct = { v: 2, master, chainId, seed: set.seed, root0: set.root, epoch: 0, next: 0, restored: !fresh, skipped: false, last: null };
  store.set(SETS + 0, set.leaves.slice(2));
  acct.saved = write(acct);
  return acct;
}

// ---------- the account on Ink ----------
/** CREATE2 address of the account: fixed by the factory, its first key set and its seed. */
export function addressOf(c, root0, seed) {
  const salt = keccak(encode(['bytes32', 'bytes32'], [root0, seed]));
  return '0x' + keccak('0xff' + c.factory.slice(2).toLowerCase() + salt.slice(2) + c.initCodeHash.slice(2)).slice(26);
}
/** What Ink says about the account: { address, open, root, epoch, next, nonce, eth }. */
export async function onChain(acct) {
  const c = await config();
  if (Number(c.chainId) !== acct.chainId) throw new Error('This account was made for chain ' + acct.chainId + ', and this site runs on chain ' + c.chainId + '. Remove it from this browser and restore it from its secret here.');
  const address = addressOf(c, acct.root0, acct.seed);
  const [code, eth] = await Promise.all([codeAt(address), balance(address)]);
  if (!code || code === '0x') return { address, open: false, root: acct.root0, epoch: 0, next: 0, nonce: 0n, eth };
  const [root, epoch, next, nonce] = decode(['bytes32', 'uint32', 'uint32', 'uint64', 'bytes32'], await call(address, encodeCall('state()')));
  return { address, open: true, root, epoch: Number(epoch), next: Number(next), nonce, eth };
}

/** The lowest key this browser may sign with now, given what it has used and what the chain has seen. Changes nothing. */
function pickKey(a, chain) {
  let k = Math.max(chain.epoch === a.epoch ? a.next : 0, chain.next);
  // A restored copy cannot know what another copy signed that never landed, so its first signature skips ahead.
  if (a.restored && !a.skipped) k = Math.max(k, chain.next + MARGIN_ON_RESTORE);
  return k;
}
/** Keys left for ordinary batches in the current set (the last key is kept for installing the next set). */
export const keysLeft = (acct, chain) => Math.max(0, LAST_KEY - pickKey(acct, chain));

// ---------- batches ----------
const CALL = '(address,uint256,bytes)', AUTH = '(uint256,uint256,uint256,uint256)';
export const callsHash = (calls) => keccak('0x' + calls.map((x) => encode(['address', 'uint256', 'bytes32'], [x.to, x.value || 0n, keccak(x.data || '0x')]).slice(2)).join(''));
export const digestOf = (c, address, epoch, calls, a) =>
  keccak(encode(['bytes32', 'uint256', 'address', 'uint32', 'uint256', 'uint256', 'uint256', 'uint256', 'bytes32'], [BATCH, BigInt(c.chainId), address, epoch, a.key, a.nonce, a.deadline, a.gas, callsHash(calls)]));
const tuple = (calls) => calls.map((x) => [x.to, BigInt(x.value || 0n), x.data || '0x']);
const authTuple = (a) => [BigInt(a.key), BigInt(a.nonce), BigInt(a.deadline), BigInt(a.gas)];

/** Run the batch as the account would, with no signature: the gas it needs, or the reason it would fail. */
export async function simulate(c, chain, calls) {
  const data = encodeCall(`run(${CALL}[])`, [tuple(calls)]);
  // An account that is not open yet has no code; for this one call, give its address the account's code.
  const overrides = chain.open ? undefined : { [chain.address]: { code: c.accountRuntime } };
  return estimate(chain.address, data, { from: chain.address, overrides });
}

/** Simulate, pick the key, sign. Returns everything a courier needs. Nothing is sent. */
export async function prepare(acct, calls, { minutes = 20 } = {}) {
  const c = await config();
  if (!deployed(c)) throw new Error('The YEW contracts are not deployed on Ink yet.');
  const chain = await onChain(acct);
  let gas;
  try { gas = await simulate(c, chain, calls); } catch (e) { throw readable(e); }
  if (pickKey(read() || acct, chain) >= LAST_KEY) throw Object.assign(new Error('This key set is used up. Install the next one first.'), { rotate: true });
  const auth = { key: 0, nonce: chain.nonce, deadline: BigInt(now() + minutes * 60), gas: (gas * 5n) / 4n + 30000n };
  return lock(async () => {
    const a = read(); if (!a || a.master !== acct.master) throw new Error('The account changed in another tab.');
    auth.key = pickKey(a, chain);
    if (auth.key >= LAST_KEY) throw Object.assign(new Error('This key set is used up. Install the next one first.'), { rotate: true });
    a.epoch = chain.epoch;
    a.skipped = true;
    const set = await ensureSet(a, chain.epoch);
    if (set.root !== chain.root) throw new Error('This browser\'s keys do not match the account on Ink. Restore the account from its secret.');
    const digest = digestOf(c, chain.address, chain.epoch, calls, auth);
    a.next = auth.key + 1; // spent from here on, before the signature exists
    if (!write(a)) throw new Error('This browser will not save the account, so nothing was signed.');
    const { sig, path } = sign(bytes(keysFor(a.master, a.chainId)), chain.epoch, auth.key, digest, set.levels);
    const signed = { account: chain.address, open: chain.open, epoch: chain.epoch, calls, auth, sig, path, digest };
    a.last = { ...signed, calls: calls.map((x) => ({ ...x, value: String(x.value || 0n) })), auth: { key: auth.key, nonce: String(auth.nonce), deadline: String(auth.deadline), gas: String(auth.gas) } };
    write(a); Object.assign(acct, a);
    return signed;
  });
}
const lock = (fn) => (navigator.locks ? navigator.locks.request('yew-account-sign', fn) : fn());

/** The rotation batch: key 1023 installs the next set. Always the same message for a given set, by design. */
export async function prepareRotation(acct, progress) {
  const c = await config(), chain = await onChain(acct);
  if (!chain.open) throw new Error('The account opens with its first transaction; it has all its keys until then.');
  const nextSet = await ensureSet(acct, chain.epoch + 1, progress), set = await ensureSet(acct, chain.epoch);
  const calls = [{ to: chain.address, value: 0n, data: encodeCall('rotate(bytes32)', [nextSet.root]) }];
  const auth = { key: LAST_KEY, nonce: 0n, deadline: 0n, gas: ROTATION_GAS };
  const digest = digestOf(c, chain.address, chain.epoch, calls, auth);
  const { sig, path } = sign(bytes(keysFor(acct.master, acct.chainId)), chain.epoch, LAST_KEY, digest, set.levels);
  return { account: chain.address, open: true, epoch: chain.epoch, calls, auth, sig, path, digest, rotation: true };
}

/** Calldata a courier sends, and where. */
export function courierTx(c, acct, s) {
  const args = [tuple(s.calls), authTuple(s.auth), s.sig, s.path];
  return s.open
    ? { to: s.account, data: encodeCall(`execute(${CALL}[],${AUTH},bytes32[67],bytes32[10])`, args) }
    : { to: c.factory, data: encodeCall(`createAndExecute(bytes32,bytes32,${CALL}[],${AUTH},bytes32[67],bytes32[10])`, [acct.root0, acct.seed, ...args]) };
}

// ---------- couriers ----------
/** Hand the signed batch to the relay, which pays the gas. Resolves to the transaction hash. */
export async function viaRelay(acct, s) {
  const body = { root0: acct.root0, seed: acct.seed, calls: s.calls.map((x) => ({ to: x.to, value: '0x' + BigInt(x.value || 0n).toString(16), data: x.data || '0x' })), auth: { key: s.auth.key, nonce: String(s.auth.nonce), deadline: String(s.auth.deadline), gas: String(s.auth.gas) }, sig: s.sig, path: s.path };
  let r; try { r = await fetch('/api/relay', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body) }); } catch { throw new Error('The relay is not reachable. You can send it from your own wallet instead.'); }
  const j = await r.json().catch(() => ({}));
  if (!r.ok || !j.hash) throw Object.assign(new Error(j.error || 'The relay answered ' + r.status + '.'), { data: j.data });
  return j.hash;
}
const INK = { chainId: '0xdef1', chainName: 'Ink', nativeCurrency: { name: 'Ether', symbol: 'ETH', decimals: 18 }, rpcUrls: ['https://rpc-gel.inkonchain.com'], blockExplorerUrls: ['https://explorer.inkonchain.com'] };
/** Send the signed batch from the browser wallet (MetaMask, Rabby, …). That wallet pays the gas and nothing else. */
export async function viaWallet(acct, s) {
  const eth = window.ethereum; if (!eth) throw new Error('No browser wallet found.');
  const c = await config(), tx = courierTx(c, acct, s), want = '0x' + Number(c.chainId).toString(16);
  const ask = async (method, params) => { try { return await eth.request({ method, params }); } catch (e) { throw new Error(e.code === 4001 ? 'You closed the request.' : e.message || 'The wallet refused.'); } };
  const [from] = await ask('eth_requestAccounts', []);
  if ((await ask('eth_chainId', [])) !== want) {
    try { await eth.request({ method: 'wallet_switchEthereumChain', params: [{ chainId: want }] }); } catch (e) { if (e.code === 4902 && want === INK.chainId) await ask('wallet_addEthereumChain', [INK]); else throw new Error('Switch your wallet to Ink (chain ' + c.chainId + ') and try again.'); }
  }
  return ask('eth_sendTransaction', [{ from, to: tx.to, data: tx.data }]);
}

// ---------- results ----------
const EXECUTED = keccak('Executed(uint256,uint256,uint256)'), SKIPPED = keccak('Skipped(uint256,uint256,uint256)');
/** Wait for the transaction and read what the account did: { ok, skipped, reason, receipt }. */
export async function outcome(hash, account, { tries = 90 } = {}) {
  for (let i = 0; i < tries; i++) {
    const r = await rpc('eth_getTransactionReceipt', [hash]).catch(() => null);
    if (r) {
      // A batch that fails takes its whole transaction with it: nothing moved and its key is still unspent on Ink.
      if (r.status !== '0x1') return { ok: false, reason: (await whyFailed(hash, r)) + ' Nothing moved and no key was used.', receipt: r };
      for (const log of r.logs || []) {
        if ((log.address || '').toLowerCase() !== account.toLowerCase()) continue;
        if (log.topics[0] === SKIPPED) return { ok: false, skipped: true, reason: 'Skipped: the deadline passed or a newer transaction landed first. Nothing moved.', receipt: r };
        if (log.topics[0] === EXECUTED) return { ok: true, reason: '', receipt: r };
      }
      return { ok: false, reason: 'The transaction landed but the account did not report.', receipt: r };
    }
    await new Promise((res) => setTimeout(res, 1000));
  }
  throw new Error('Still waiting for Ink. Check the transaction in the explorer.');
}
/** Why a transaction failed, by running it again on the state just before its block. Best effort. */
async function whyFailed(hash, r) {
  try {
    const tx = await rpc('eth_getTransactionByHash', [hash]);
    await rpc('eth_call', [{ from: tx.from, to: tx.to, data: tx.input, gas: tx.gas }, '0x' + (parseInt(r.blockNumber, 16) - 1).toString(16)]);
  } catch (e) { const w = explain(e.data); if (w) return w; }
  return 'The transaction failed on Ink.';
}
