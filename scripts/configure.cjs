#!/usr/bin/env node
// One command for everything that is only known at launch:
//
//   node scripts/configure.cjs --domain example.org --x handle --repo owner/name --ca 0x…
//
// The values are kept in project.config.json and written into the site, the node script, the README and the brand kit.
// With no options it applies the file as it is. An empty value ("") hides the matching button or link again.
'use strict';
const fs = require('fs'), path = require('path');
const ROOT = path.resolve(process.env.PROJECT_ROOT || path.join(__dirname, '..')), at = (...p) => path.join(ROOT, ...p), FILE = at('project.config.json');
const stop = (m) => { console.error(m); process.exit(1); };

const CHECK = {
  domain: (v) => { v = v.replace(/^https?:\/\//i, '').replace(/\/+$/, '').toLowerCase(); if (v && !/^([a-z0-9]([a-z0-9-]*[a-z0-9])?\.)+[a-z]{2,}$/.test(v)) stop(`--domain: "${v}" is not a domain name`); return v; },
  x: (v) => { v = v.replace(/^https?:\/\/(www\.)?(x|twitter)\.com\//i, '').replace(/^@/, '').replace(/\/+$/, ''); if (v && !/^\w{1,15}$/.test(v)) stop(`--x: "${v}" is not an X handle`); return v; },
  repo: (v) => { v = v.replace(/^https?:\/\/github\.com\//i, '').replace(/(\.git)?\/*$/, ''); if (v && !/^[\w-]+\/[\w.-]+$/.test(v)) stop(`--repo: "${v}" is not owner/name`); return v; },
  ca: (v) => { if (v && !/^0x[0-9a-fA-F]{40}$/.test(v)) stop(`--ca: "${v}" is not a 0x address with 40 hex characters`); return v; },
};
const config = JSON.parse(fs.readFileSync(FILE, 'utf8')), args = process.argv.slice(2);
for (let i = 0; i < args.length; i += 2) { const k = args[i].replace(/^--/, ''); if (!args[i].startsWith('--') || !CHECK[k] || args[i + 1] === undefined) stop('Options: --domain example.org --x handle --repo owner/name --ca 0x…'); config[k] = args[i + 1]; }
for (const k of Object.keys(CHECK)) config[k] = CHECK[k](String(config[k] || '').trim());

const url = config.domain && 'https://' + config.domain, x = config.x && 'https://x.com/' + config.x, gh = config.repo && 'https://github.com/' + config.repo, q = (s) => `'${s}'`;
// every replacement must find its place exactly once, so a changed file is noticed and nothing is half written
const out = new Map(); const edit = (file, pattern, text) => { const s = out.get(file) ?? fs.readFileSync(at(file), 'utf8'), n = [...s.matchAll(new RegExp(pattern, 'g' + (pattern.flags || '').replace('g', '')))].length; if (n !== 1) stop(`${file}: expected one place for ${pattern}, found ${n}`); out.set(file, s.replace(pattern, () => text)); };

edit('client/common.js', /const SITE = \{[^\n]*\};/, `const SITE = { url: ${q(url)}, x: ${q(x)}, github: ${q(gh)}, token: ${q(config.ca)}, explorer: 'https://robinhoodchain.blockscout.com' };`);
const script = fs.readdirSync(at('client')).find((f) => /^[a-z]+-node\.js$/.test(f)); edit('client/' + script, /_RPC \|\| '[^']*'/, `_RPC || '${url || 'http://localhost:8386'}'`);
// link previews need a full address for the picture
for (const f of fs.readdirSync(at('client')).filter((f) => f.endsWith('.html') && f !== '404.html')) edit('client/' + f, /property="og:image" content="[^"]*\/og\.png"/, `property="og:image" content="${url}/og.png"`);
const links = [url && `[${config.domain}](${url})`, url && `[Docs](${url}/docs)`, x && `[X](${x})`, config.ca && `[$${config.ticker} on Robinhood Chain](https://robinhoodchain.blockscout.com/token/${config.ca})`].filter(Boolean).join(' · ');
edit('README.md', /<!-- links -->[\s\S]*?<!-- \/links -->/, `<!-- links -->${links ? '\n' + links + '\n' : ''}<!-- /links -->`);
const pkg = JSON.parse(fs.readFileSync(at('package.json'), 'utf8')); delete pkg.homepage; delete pkg.repository; if (url) pkg.homepage = url; if (gh) pkg.repository = { type: 'git', url: `git+${gh}.git` };
out.set('package.json', JSON.stringify(pkg, null, 2) + '\n'); out.set('project.config.json', JSON.stringify(config, null, 2) + '\n');

let changed = 0; for (const [file, text] of out) if (fs.readFileSync(at(file), 'utf8') !== text) { fs.writeFileSync(at(file), text); changed++; }
for (const k of Object.keys(CHECK)) console.log(`${k.padEnd(7)} ${config[k] || '(not set yet)'}`);
console.log(`${changed} file${changed === 1 ? '' : 's'} updated.`);
const kit = at('_studio', 'xkit.cjs'); if (fs.existsSync(kit)) { require(kit).write(config); console.log('brand/X-KIT.md rewritten with these values. To put them on the pictures and films too:\n  node _studio/kit.cjs\n  node _studio/videos.cjs'); }
