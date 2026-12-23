// Serves the website in client/, plus three small things for it: /config.json (where the contracts are on Ink), the
// relay (pays the gas for batches YEW accounts have signed) and a read-only index of launchpad and DEX events for
// trade lists and price lines. Everything that matters happens in the contracts on Ink and in the visitor's browser.
'use strict';
const http = require('http'), fs = require('fs'), path = require('path'), zlib = require('zlib'), crypto = require('crypto');
const { load, publicView } = require('./config.js'), makeRelay = require('./relay.js'), makeIndexer = require('./indexer.js');
const ROOT = path.join(__dirname, '..', 'client'), PORT = +process.env.PORT || 8386;
const TYPES = { '.html': 'text/html; charset=utf-8', '.js': 'text/javascript; charset=utf-8', '.mjs': 'text/javascript; charset=utf-8', '.css': 'text/css; charset=utf-8', '.svg': 'image/svg+xml', '.png': 'image/png', '.txt': 'text/plain; charset=utf-8' };

const conf = load();
async function rpc(method, params = []) { // the server's own line to Ink; errors keep the contract's revert data
  const r = await fetch(conf.serverRpc, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ jsonrpc: '2.0', id: 1, method, params }), signal: AbortSignal.timeout(15000) });
  const j = await r.json(); if (j.error) throw Object.assign(new Error(j.error.message || 'RPC error'), { data: typeof j.error.data === 'string' ? j.error.data : j.error.data && j.error.data.data }); return j.result;
}
const relay = makeRelay(conf, rpc), index = makeIndexer(conf, rpc);

// the public read-only services pages may ask, and no other place a page may send data to
const origin = (u) => { try { return new URL(u).origin; } catch { return null; } };
const ASKS = [...new Set(['https://mempool.space', 'https://blockstream.info', 'https://ethereum-rpc.publicnode.com', 'https://rpc-gel.inkonchain.com', 'https://solana-rpc.publicnode.com', 'https://api.coingecko.com', origin(conf.rpc)].filter(Boolean))];
const HEADERS = {
  'content-security-policy': `default-src 'self'; script-src 'self' 'unsafe-inline'; worker-src 'self'; style-src 'self' 'unsafe-inline' https://fonts.googleapis.com; font-src https://fonts.gstatic.com; img-src 'self' data: blob:; connect-src 'self' ${ASKS.join(' ')}; frame-ancestors 'none'; base-uri 'none'; object-src 'none'; form-action 'self'`,
  'x-content-type-options': 'nosniff', 'x-frame-options': 'DENY', 'referrer-policy': 'strict-origin-when-cross-origin', 'cross-origin-opener-policy': 'same-origin-allow-popups',
};

const cache = new Map();
function read(name) { // a file inside client/, or null
  const file = path.join(ROOT, name); if (!file.startsWith(ROOT + path.sep) || !TYPES[path.extname(file)]) return null;
  let s; try { s = fs.statSync(file); } catch { return null; } if (!s.isFile()) return null;
  let hit = cache.get(file); if (hit && hit.time === s.mtimeMs) return hit;
  const body = fs.readFileSync(file), type = TYPES[path.extname(file)]; hit = { time: s.mtimeMs, type, body, gzip: /png/.test(type) ? null : zlib.gzipSync(body), etag: '"' + crypto.createHash('sha256').update(body).digest('base64url').slice(0, 22) + '"' };
  cache.set(file, hit); return hit;
}
function find(p) { // "/wallet" is wallet.html, "/launchpad/0xabc…" is launchpad.html
  if (p === '/') return read('index.html'); const deep = /^\/(scan|launchpad|dex)\/./.exec(p); if (deep) return read(deep[1] + '.html');
  return path.extname(p) ? read(p.slice(1)) : read(p.slice(1).replace(/\/$/, '') + '.html');
}
// Pages from the earlier plan for a YEW chain of its own. Their files stay in client/, out of the nav; old links land here.
const RETIRED = { explorer: '/', node: '/docs', validators: '/docs', rpc: '/docs', points: '/launchpad', forge: '/launchpad', vault: '/wallet', lifeboat: '/wallet', migrate: '/docs', faucet: '/wallet' };
const retired = (p) => { const m = /^\/([a-z]+)(\.html)?(\/.*)?$/.exec(p); return m && RETIRED[m[1]] ? RETIRED[m[1]] : null; };
const json = (res, code, body) => { const b = JSON.stringify(body); res.writeHead(code, { ...HEADERS, 'content-type': 'application/json', 'access-control-allow-origin': '*', 'cache-control': 'no-store', 'content-length': Buffer.byteLength(b) }); res.end(b); };
const isAddr = (a) => /^0x[0-9a-fA-F]{40}$/.test(a || '');
function body(req, max = 64 * 1024) {
  return new Promise((resolve, reject) => { let n = 0; const parts = []; req.on('data', (c) => { n += c.length; if (n > max) { reject(Object.assign(new Error('too big'), { status: 413 })); req.destroy(); } else parts.push(c); }); req.on('end', () => { try { resolve(JSON.parse(Buffer.concat(parts).toString('utf8') || 'null')); } catch { reject(Object.assign(new Error('send JSON'), { status: 400 })); } }); req.on('error', reject); });
}
const ipOf = (req) => String(req.headers['x-forwarded-for'] || '').split(',')[0].trim() || req.socket.remoteAddress || '?';

async function api(req, res, p, q) {
  if (p === '/api/relay' && req.method === 'GET') return json(res, 200, await relay.info());
  if (p === '/api/relay' && req.method === 'POST') { try { return json(res, 200, await relay.send(await body(req), ipOf(req))); } catch (e) { return json(res, e.status || 500, { data: e.status && /^0x[0-9a-f]*$/i.test(e.data || '') ? e.data : undefined, error: e.status ? e.message : 'The relay hit a problem. Send it from your own wallet.' }); } }
  if (req.method !== 'GET') return json(res, 405, { error: 'only GET here' });
  if (p === '/api/index') return json(res, 200, index.status());
  if (p === '/api/tokens') return json(res, 200, { status: index.status(), tokens: index.tokens() });
  const who = (q.get('token') || q.get('who') || '').toLowerCase();
  if (p === '/api/trades') return isAddr(who) ? json(res, 200, { trades: index.trades(who, Math.min(1000, +q.get('limit') || 200)) }) : json(res, 400, { error: 'token=0x…' });
  if (p === '/api/pool') return isAddr(who) ? json(res, 200, index.pool(who)) : json(res, 400, { error: 'token=0x…' });
  if (p === '/api/activity') return isAddr(who) ? json(res, 200, { trades: index.by(who) }) : json(res, 400, { error: 'who=0x…' });
  return json(res, 404, { error: 'not found' });
}

const server = http.createServer((req, res) => {
  let url; try { url = new URL(req.url, 'http://site'); } catch { return json(res, 400, { error: 'bad address' }); }
  let p; try { p = decodeURIComponent(url.pathname); } catch { return json(res, 400, { error: 'bad address' }); }
  if (p === '/healthz') return json(res, 200, { ok: true, deployed: conf.deployed, relay: relay.on, index: index.status() });
  if (p === '/config.json') return json(res, 200, publicView(conf, { on: relay.on, address: relay.address }));
  if (req.method === 'OPTIONS' && p.startsWith('/api/')) { res.writeHead(204, { 'access-control-allow-origin': '*', 'access-control-allow-methods': 'GET, POST', 'access-control-allow-headers': 'content-type' }); return res.end(); }
  if (p.startsWith('/api/')) return api(req, res, p, url.searchParams).catch(() => json(res, 500, { error: 'server error' }));
  if (req.method !== 'GET' && req.method !== 'HEAD') return json(res, 405, { error: 'only GET and HEAD' });
  const moved = retired(p); if (moved) { res.writeHead(301, { ...HEADERS, location: moved, 'cache-control': 'public, max-age=3600' }); return res.end(); }
  let code = 200, f = p.includes('\0') ? null : find(p); if (!f) { code = 404; f = read('404.html'); }
  const head = { ...HEADERS, 'content-type': f.type, etag: f.etag, vary: 'accept-encoding', 'cache-control': /html|javascript|css|json/.test(f.type) ? 'no-cache' : 'public, max-age=300' }; // pages and their modules change together: always revalidate (etag)
  if (/javascript/.test(f.type)) head['access-control-allow-origin'] = '*'; // the SDK may be imported from other sites
  if (code === 200 && req.headers['if-none-match'] === f.etag) { res.writeHead(304, head); return res.end(); }
  const zip = f.gzip && /\bgzip\b/.test(req.headers['accept-encoding'] || ''), out = zip ? f.gzip : f.body; if (zip) head['content-encoding'] = 'gzip'; head['content-length'] = out.length;
  res.writeHead(code, head); res.end(req.method === 'HEAD' ? undefined : out);
});
server.on('close', () => index.stop());
if (require.main === module) server.listen(PORT, () => console.log(`YEW website on http://localhost:${PORT}\n${conf.deployed ? `Contracts on chain ${conf.chainId}: launchpad ${conf.launchpad}, relay ${relay.on ? 'on (' + relay.address + ')' : 'off'}` : 'Contracts not deployed yet: the pages say so.'}`));
module.exports = server;
module.exports.conf = conf;
