// The little ABI the server needs: calldata for the relay and words out of event logs. Same rules as client/ink.js.
'use strict';
const { keccak } = require('./evm.js');

const isAddress = (a) => /^0x[0-9a-fA-F]{40}$/.test(a || '');
const hex = (b) => '0x' + Buffer.from(b).toString('hex');
const kec = (x) => hex(keccak(Buffer.isBuffer(x) ? x : /^0x/.test(x) ? Buffer.from(x.slice(2), 'hex') : Buffer.from(x, 'utf8')));
function split(s) { const out = []; let depth = 0, cur = ''; for (const ch of s) { if (ch === '(') depth++; if (ch === ')') depth--; if (ch === ',' && depth === 0) { out.push(cur); cur = ''; } else cur += ch; } if (cur) out.push(cur); return out; }
function parse(t) { t = t.trim(); const a = /^(.*)\[(\d*)\]$/.exec(t); if (a) return { kind: 'array', of: parse(a[1]), len: a[2] === '' ? null : +a[2] }; if (t.startsWith('(')) return { kind: 'tuple', parts: split(t.slice(1, -1)).map(parse) }; return { kind: t }; }
const dynamic = (p) => p.kind === 'string' || p.kind === 'bytes' || (p.kind === 'array' && (p.len === null || dynamic(p.of))) || (p.kind === 'tuple' && p.parts.some(dynamic));
const size = (p) => (dynamic(p) ? 32 : p.kind === 'tuple' ? p.parts.reduce((a, q) => a + size(q), 0) : p.kind === 'array' ? p.len * size(p.of) : 32);
const word = (v) => BigInt(v).toString(16).padStart(64, '0');
const padRight = (h) => h + '0'.repeat((64 - (h.length % 64)) % 64);
function enc(p, v) {
  if (p.kind === 'address') { if (!isAddress(v)) throw new Error('bad address'); return v.slice(2).toLowerCase().padStart(64, '0'); }
  if (p.kind === 'bool') return word(v ? 1 : 0);
  if (p.kind === 'string' || p.kind === 'bytes') { const b = p.kind === 'string' ? Buffer.from(v, 'utf8').toString('hex') : String(v).replace(/^0x/, ''); return word(b.length / 2) + padRight(b); }
  if (p.kind === 'tuple') return encSeq(p.parts, v);
  if (p.kind === 'array') { if (p.len !== null && v.length !== p.len) throw new Error('array length'); const body = encSeq(v.map(() => p.of), v); return p.len === null ? word(v.length) + body : body; }
  if (/^bytes\d+$/.test(p.kind)) return padRight(String(v).replace(/^0x/, '').toLowerCase());
  if (/^uint\d*$/.test(p.kind)) return word(v);
  throw new Error('type ' + p.kind);
}
function encSeq(parts, vals) { let head = '', tail = ''; const headLen = parts.reduce((a, p) => a + size(p), 0); parts.forEach((p, i) => { const e = enc(p, vals[i]); if (dynamic(p)) { head += word(headLen + tail.length / 2); tail += e; } else head += e; }); return head + tail; }
const selector = (sig) => kec(sig).slice(0, 10);
const encodeCall = (sig, vals) => selector(sig) + encSeq(split(/\((.*)\)$/.exec(sig)[1]).map(parse), vals);
const encode = (types, vals) => '0x' + encSeq(types.map(parse), vals);
// event data: only static words are needed here, plus strings for Launched
const words = (data) => { const h = String(data).replace(/^0x/, ''); return Array.from({ length: h.length / 64 }, (_, i) => BigInt('0x' + h.slice(64 * i, 64 * i + 64))); };
function strings(data, count) { const h = String(data).replace(/^0x/, ''), at = (o) => Number(BigInt('0x' + h.slice(2 * o, 2 * o + 64))); return Array.from({ length: count }, (_, i) => { const o = at(32 * i), n = at(o); return Buffer.from(h.slice(2 * (o + 32), 2 * (o + 32 + n)), 'hex').toString('utf8'); }); }
const topicAddress = (t) => '0x' + t.slice(26);
module.exports = { isAddress, kec, selector, encodeCall, encode, words, strings, topicAddress };
