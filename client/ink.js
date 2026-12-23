// Talking to Ink from the browser: JSON-RPC, a small ABI encoder and decoder, readable contract errors, and ETH amounts
// as exact integers. The contract addresses come from /config.json; until they are set, every page says the contracts
// are not deployed yet and asks Ink for nothing.
import { keccak256 } from '/keccak.js';
import { hex, bytes } from '/hashsig.js';

export { hex, bytes };
export const utf8 = (s) => new TextEncoder().encode(s);
export const keccak = (x) => hex(keccak256(typeof x === 'string' ? (x.startsWith('0x') ? bytes(x) : utf8(x)) : x));
export const isAddress = (a) => /^0x[0-9a-fA-F]{40}$/.test(a || '');
export const ZERO = '0x0000000000000000000000000000000000000000';

// ---------- configuration ----------
let CONF;
/** { chainId, rpc, explorer, factory, launchpad, dex, initCodeHash, accountRuntime, seedOffsets, startBlock, relay } */
export async function config() {
  if (!CONF) CONF = fetch('/config.json', { cache: 'no-store' }).then((r) => (r.ok ? r.json() : {})).catch(() => ({}));
  return CONF;
}
export const deployed = (c) => !!(c && isAddress(c.factory) && isAddress(c.launchpad) && isAddress(c.dex) && /^0x[0-9a-f]{64}$/i.test(c.initCodeHash || ''));

// ---------- JSON-RPC ----------
let nextId = 1;
export async function rpc(method, params = []) {
  const c = await config();
  let r;
  try { r = await fetch(c.rpc, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ jsonrpc: '2.0', id: nextId++, method, params }), signal: AbortSignal.timeout(20000) }); } catch { throw new Error('Ink did not answer. Check your connection and try again.'); }
  const j = await r.json().catch(() => null);
  if (!j) throw new Error('Ink answered ' + r.status + '.');
  if (j.error) { const e = new Error(j.error.message || 'Ink refused the request.'); e.data = j.error.data; throw e; }
  return j.result;
}
/** Several calls in one request. Each result is a value or an Error. */
export async function rpcBatch(calls) {
  if (!calls.length) return [];
  const c = await config(), body = calls.map(([method, params], i) => ({ jsonrpc: '2.0', id: i + 1, method, params }));
  const r = await fetch(c.rpc, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body), signal: AbortSignal.timeout(25000) });
  const j = await r.json(), out = new Array(calls.length);
  for (const x of Array.isArray(j) ? j : [j]) if (x && x.id) out[x.id - 1] = x.error ? Object.assign(new Error(x.error.message), { data: x.error.data }) : x.result;
  return out;
}
const hexNum = (v) => '0x' + BigInt(v).toString(16);
export const callTx = (to, data, o = {}) => ({ to, data, ...(o.from ? { from: o.from } : {}), ...(o.value ? { value: hexNum(o.value) } : {}) });
/** eth_call; `overrides` is the optional state override object (code and balances to pretend for this call). */
export async function call(to, data, o = {}) {
  try { return await rpc('eth_call', o.overrides ? [callTx(to, data, o), 'latest', o.overrides] : [callTx(to, data, o), 'latest']); } catch (e) { throw readable(e); }
}
export async function estimate(to, data, o = {}) {
  try { return BigInt(await rpc('eth_estimateGas', o.overrides ? [callTx(to, data, o), 'latest', o.overrides] : [callTx(to, data, o), 'latest'])); } catch (e) { throw readable(e); }
}
export const balance = async (a) => BigInt(await rpc('eth_getBalance', [a, 'latest']));
export const codeAt = (a) => rpc('eth_getCode', [a, 'latest']);

// ---------- ABI ----------
function split(s) { // top-level comma split of a tuple's inside
  const out = []; let depth = 0, cur = '';
  for (const ch of s) { if (ch === '(') depth++; if (ch === ')') depth--; if (ch === ',' && depth === 0) { out.push(cur); cur = ''; } else cur += ch; }
  if (cur) out.push(cur);
  return out;
}
function parse(t) {
  t = t.trim();
  const arr = /^(.*)\[(\d*)\]$/.exec(t);
  if (arr) return { kind: 'array', of: parse(arr[1]), len: arr[2] === '' ? null : +arr[2] };
  if (t.startsWith('(')) return { kind: 'tuple', parts: split(t.slice(1, -1)).map(parse) };
  return { kind: t };
}
const dynamic = (p) => p.kind === 'string' || p.kind === 'bytes' || (p.kind === 'array' && (p.len === null || dynamic(p.of))) || (p.kind === 'tuple' && p.parts.some(dynamic));
const size = (p) => (dynamic(p) ? 32 : p.kind === 'tuple' ? p.parts.reduce((a, q) => a + size(q), 0) : p.kind === 'array' ? p.len * size(p.of) : 32);
const word = (v) => { let x = BigInt(v); if (x < 0n) x += 1n << 256n; return x.toString(16).padStart(64, '0'); };
const padRight = (h) => h + '0'.repeat((64 - (h.length % 64)) % 64);
// One value, encoded where it sits (static) or as the data its offset points to (dynamic).
function enc(p, v) {
  switch (p.kind) {
    case 'address': if (!isAddress(v)) throw new Error('bad address ' + v); return v.slice(2).toLowerCase().padStart(64, '0');
    case 'bool': return word(v ? 1 : 0);
    case 'string': case 'bytes': { const b = p.kind === 'string' ? hex(utf8(v)).slice(2) : String(v).replace(/^0x/, ''); return word(b.length / 2) + padRight(b); }
    case 'tuple': return encSeq(p.parts, v);
    case 'array': {
      if (p.len !== null && v.length !== p.len) throw new Error('array length');
      const body = encSeq(v.map(() => p.of), v);
      return p.len === null ? word(v.length) + body : body;
    }
    default:
      if (/^bytes\d+$/.test(p.kind)) return padRight(String(v).replace(/^0x/, '').toLowerCase());
      if (/^u?int\d*$/.test(p.kind)) return word(v);
      throw new Error('type ' + p.kind);
  }
}
// A sequence (the arguments, a tuple, an array's items): heads in order, dynamic data after them, offsets counted from
// the start of the sequence.
function encSeq(parts, vals) {
  let head = '', tail = '';
  const headLen = parts.reduce((a, p) => a + size(p), 0);
  parts.forEach((p, i) => { const e = enc(p, vals[i]); if (dynamic(p)) { head += word(headLen + tail.length / 2); tail += e; } else head += e; });
  return head + tail;
}
const readWord = (h, o) => BigInt('0x' + (h.slice(2 * o, 2 * o + 64) || '0'));
function decSeq(parts, h, base) {
  const out = []; let o = base;
  for (const p of parts) {
    if (dynamic(p)) { out.push(decDyn(p, h, base + Number(readWord(h, o)))); o += 32; } else { out.push(decStatic(p, h, o)); o += size(p); }
  }
  return out;
}
function decDyn(p, h, start) {
  if (p.kind === 'string' || p.kind === 'bytes') { const n = Number(readWord(h, start)), b = h.slice(2 * (start + 32), 2 * (start + 32 + n)); return p.kind === 'string' ? new TextDecoder().decode(bytes(b)) : '0x' + b; }
  if (p.kind === 'tuple') return decSeq(p.parts, h, start);
  const n = p.len === null ? Number(readWord(h, start)) : p.len;
  return decSeq(new Array(n).fill(p.of), h, p.len === null ? start + 32 : start);
}
function decStatic(p, h, at) {
  if (p.kind === 'tuple') { const out = []; let o = at; for (const q of p.parts) { out.push(decStatic(q, h, o)); o += size(q); } return out; }
  if (p.kind === 'array') return Array.from({ length: p.len }, (_, i) => decStatic(p.of, h, at + i * size(p.of)));
  const w = h.slice(2 * at, 2 * at + 64);
  if (p.kind === 'address') return '0x' + w.slice(24);
  if (p.kind === 'bool') return BigInt('0x' + (w || '0')) !== 0n;
  if (/^bytes\d+$/.test(p.kind)) return '0x' + w.slice(0, 2 * +p.kind.slice(5));
  const x = BigInt('0x' + (w || '0'));
  return /^int/.test(p.kind) && x >= 1n << 255n ? x - (1n << 256n) : x;
}

const types = (sig) => split(/\((.*)\)$/.exec(sig)[1]).map(parse);
const selectors = new Map();
export const selector = (sig) => { let s = selectors.get(sig); if (!s) { s = keccak(sig).slice(0, 10); selectors.set(sig, s); } return s; };
/** Calldata for `name(types)` with these values. */
export const encodeCall = (sig, vals = []) => selector(sig) + encSeq(types(sig), vals);
export const encode = (tlist, vals) => '0x' + encSeq(tlist.map(parse), vals);
/** Decode return data: `tlist` like ['uint256', '(address,uint256)[]']. */
export function decode(tlist, data) {
  const h = String(data || '').replace(/^0x/, '');
  if (!h) throw new Error('empty answer');
  return decSeq(tlist.map(parse), h, 0);
}

// ---------- errors ----------
const ERRORS = {
  'Expired()': 'The deadline passed before this landed. Try again.',
  'UnknownToken()': 'That token was not launched here.',
  'AlreadyGraduated()': 'This token finished its curve. It trades on the DEX now.',
  'BadName()': 'Names are 1-32 plain characters, tickers 1-10 letters or digits, the description at most 280 bytes.',
  'Amount()': 'That amount does not work here.',
  'Slippage()': 'The price moved past your limit, so nothing traded.',
  'SendFailed()': 'The ETH could not be sent to that address.',
  'Reentrancy()': 'Refused: the contract was already busy with this transaction.',
  'NoPool()': 'There is no pool for that token yet.',
  'PoolExists()': 'That pool already exists.',
  'Reserved()': 'This token is still on its launch curve. Its pool opens when the curve sells out.',
  'NotAToken()': 'That address is not a token.',
  'OnlyLaunchpad()': 'Only the launchpad can do that.',
  'TransferFailed()': 'The token refused the transfer.',
  'BadKeys()': 'Those keys are not valid.',
  'NoSuchKey()': 'That key does not exist.',
  'KeySpent()': 'That one-time key was already used. Sign again: the wallet picks the next key.',
  'NotYet()': 'An earlier transaction from this account has not landed yet.',
  'BadSignature()': 'The signature does not match this account.',
  'NotEnoughGas()': 'The transaction was sent with too little gas. Nothing happened and no key was used; send it again.',
  'LastKeyRotates()': 'The last key of a set can only install the next set.',
  'BatchOutOfGas()': 'The batch ran out of the gas it was signed with. Nothing happened and no key was used.',
  'OnlySelf()': 'Only the account itself can do that.',
  'Busy()': 'The account was already busy with this transaction.',
  'Balance()': 'Not enough tokens.',
  'Allowance()': 'The token allowance is too low.',
  'ZeroAddress()': 'Tokens cannot be sent to the zero address.',
};
const BY_SELECTOR = new Map(Object.entries(ERRORS).map(([sig, words]) => [selector(sig), words]));
/** Words for revert data, or null. Unwraps the account's CallFailed(index, reason). */
export function explain(data) {
  const h = String(data || '');
  if (h.length < 10) return null;
  const sel = h.slice(0, 10);
  if (BY_SELECTOR.has(sel)) return BY_SELECTOR.get(sel);
  if (sel === selector('CallFailed(uint256,bytes)')) { try { const [i, reason] = decode(['uint256', 'bytes'], '0x' + h.slice(10)); return explain(reason) || `Step ${Number(i) + 1} of the batch failed.`; } catch { return 'A step of the batch failed.'; } }
  if (sel === '0x08c379a0') { try { return decode(['string'], '0x' + h.slice(10))[0]; } catch { return null; } }
  if (sel === '0x4e487b71') return 'The contract stopped on an arithmetic check.';
  return null;
}
export function readable(e) {
  const d = e && (typeof e.data === 'string' ? e.data : e.data && e.data.data);
  const words = explain(d) || (/insufficient funds/i.test(e.message) ? 'Not enough ETH for this and its gas.' : null);
  return words ? Object.assign(new Error(words), { data: d }) : e;
}

// ---------- amounts ----------
/** "1.5" -> 1500000000000000000n, exactly. Empty or bad input throws. */
export function parseUnits(s, decimals = 18) {
  const t = String(s).trim().replace(/,/g, '');
  if (!/^\d*\.?\d*$/.test(t) || t === '' || t === '.') throw new Error('Enter a number.');
  const [i, f = ''] = t.split('.');
  if (f.length > decimals) throw new Error(`At most ${decimals} digits after the point.`);
  return BigInt(i || '0') * 10n ** BigInt(decimals) + BigInt((f + '0'.repeat(decimals)).slice(0, decimals) || '0');
}
/** 1500000000000000000n -> "1.5", rounded down to `digits` places, with thousands separators. */
export function formatUnits(v, decimals = 18, digits = 6) {
  v = BigInt(v);
  const neg = v < 0n; if (neg) v = -v;
  const one = 10n ** BigInt(decimals), i = v / one;
  let f = (v % one).toString().padStart(decimals, '0').slice(0, digits).replace(/0+$/, '');
  if (i === 0n && !f && v > 0n) { // too small for the digits asked: show its first significant figures
    const full = (v % one).toString().padStart(decimals, '0'), first = full.search(/[1-9]/);
    f = full.slice(0, first + 3).replace(/0+$/, '');
  }
  return (neg ? '-' : '') + i.toLocaleString('en-US') + (f ? '.' + f : '');
}
export const eth = (v, digits = 6) => formatUnits(v, 18, digits);
const SUB = '₀₁₂₃₄₅₆₇₈₉';
/** A token price in wei, readable however small: 0.000000005224 ETH reads 0.0₈5224 (the small number counts the zeros). */
export function price(wei) {
  wei = BigInt(wei);
  if (wei <= 0n) return '0';
  if (wei >= 10n ** 14n) return formatUnits(wei, 18, 6);
  const s = wei.toString().padStart(18, '0'), zeros = s.match(/^0*/)[0].length;
  return '0.0' + [...String(zeros)].map((d) => SUB[d]).join('') + (s.slice(zeros, zeros + 4).replace(/0+$/, '') || '0');
}
/** The same for a price that is already a plain number of ETH. */
export const priceNum = (v) => price(BigInt(Math.round(v * 1e18)));
export const short = (a) => (a ? a.slice(0, 6) + '…' + a.slice(-4) : '');
