// Serves the website in client/, and nothing else. There is no chain in this folder: questions meant for a YEW node get a
// plain "no node" answer, and the pages tell the visitor so. Any static host can do the same job.
'use strict';
const http = require('http'), fs = require('fs'), path = require('path'), zlib = require('zlib'), crypto = require('crypto');
const ROOT = path.join(__dirname, '..', 'client'), PORT = +process.env.PORT || 8386;
const TYPES = { '.html': 'text/html; charset=utf-8', '.js': 'text/javascript; charset=utf-8', '.mjs': 'text/javascript; charset=utf-8', '.css': 'text/css; charset=utf-8', '.svg': 'image/svg+xml', '.png': 'image/png', '.txt': 'text/plain; charset=utf-8' };
// the public read-only services the scanner and the migration page ask, and no other place a page may send data to
const ASKS = ['https://mempool.space', 'https://blockstream.info', 'https://ethereum-rpc.publicnode.com', 'https://rpc.mainnet.chain.robinhood.com', 'https://solana-rpc.publicnode.com', 'https://api.coingecko.com'];
const HEADERS = {
  'content-security-policy': `default-src 'self'; script-src 'self' 'unsafe-inline'; style-src 'self' 'unsafe-inline' https://fonts.googleapis.com; font-src https://fonts.gstatic.com; img-src 'self' data: blob:; connect-src 'self' ${ASKS.join(' ')}; frame-ancestors 'none'; base-uri 'none'; object-src 'none'; form-action 'self'`,
  'x-content-type-options': 'nosniff', 'x-frame-options': 'DENY', 'referrer-policy': 'strict-origin-when-cross-origin', 'cross-origin-opener-policy': 'same-origin-allow-popups',
};
const NO_NODE = 'No YEW node is running at this address.';

const cache = new Map();
function read(name) { // a file inside client/, or null
  const file = path.join(ROOT, name); if (!file.startsWith(ROOT + path.sep) || !TYPES[path.extname(file)]) return null;
  let s; try { s = fs.statSync(file); } catch { return null; } if (!s.isFile()) return null;
  let hit = cache.get(file); if (hit && hit.time === s.mtimeMs) return hit;
  const body = fs.readFileSync(file), type = TYPES[path.extname(file)]; hit = { time: s.mtimeMs, type, body, gzip: /png/.test(type) ? null : zlib.gzipSync(body), etag: '"' + crypto.createHash('sha256').update(body).digest('base64url').slice(0, 22) + '"' };
  cache.set(file, hit); return hit;
}
function find(p) { // "/wallet" is wallet.html, "/explorer/block/7" is explorer.html
  if (p === '/') return read('index.html'); const deep = /^\/(explorer|scan)\/./.exec(p); if (deep) return read(deep[1] + '.html');
  return path.extname(p) ? read(p.slice(1)) : read(p.slice(1).replace(/\/$/, '') + '.html');
}
const json = (res, code, body) => { const b = JSON.stringify(body); res.writeHead(code, { ...HEADERS, 'content-type': 'application/json', 'access-control-allow-origin': '*', 'cache-control': 'no-store', 'content-length': Buffer.byteLength(b) }); res.end(b); };

const server = http.createServer((req, res) => {
  let p; try { p = decodeURIComponent(new URL(req.url, 'http://site').pathname); } catch { return json(res, 400, { error: 'bad address' }); }
  if (p === '/healthz') return json(res, 200, { ok: true, node: false });
  if (p === '/api/stats' && req.method === 'GET') return json(res, 200, null); // null means "no node", see common.js
  if (req.method === 'OPTIONS' && /^\/(rpc$|api\/)/.test(p)) { res.writeHead(204, { 'access-control-allow-origin': '*', 'access-control-allow-methods': 'GET, POST', 'access-control-allow-headers': 'content-type' }); return res.end(); }
  if (p === '/rpc' && req.method === 'POST') return json(res, 503, { jsonrpc: '2.0', id: null, error: { code: -32000, message: NO_NODE } });
  if (p.startsWith('/api/')) return json(res, 503, { error: NO_NODE });
  if (req.method !== 'GET' && req.method !== 'HEAD') return json(res, 405, { error: 'only GET and HEAD' });
  let code = 200, f = p.includes('\0') ? null : find(p); if (!f) { code = 404; f = read('404.html'); }
  const head = { ...HEADERS, 'content-type': f.type, etag: f.etag, vary: 'accept-encoding', 'cache-control': /html/.test(f.type) ? 'no-cache' : 'public, max-age=300' };
  if (/javascript/.test(f.type)) head['access-control-allow-origin'] = '*'; // the SDK may be imported from other sites
  if (code === 200 && req.headers['if-none-match'] === f.etag) { res.writeHead(304, head); return res.end(); }
  const zip = f.gzip && /\bgzip\b/.test(req.headers['accept-encoding'] || ''), body = zip ? f.gzip : f.body; if (zip) head['content-encoding'] = 'gzip'; head['content-length'] = body.length;
  res.writeHead(code, head); res.end(req.method === 'HEAD' ? undefined : body);
});
if (require.main === module) server.listen(PORT, () => console.log(`YEW website on http://localhost:${PORT}\nPages only: this folder has no YEW node, so the parts that need one say it is offline.`));
module.exports = server;
