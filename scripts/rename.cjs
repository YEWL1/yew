#!/usr/bin/env node
// Give the project another name:
//
//   node scripts/rename.cjs FERN
//
// The name is also the ticker, the storage keys and the file names, so all of them change together.
//
// Two things keep the old name on purpose. The contracts/ folder is left exactly as it is: the account contract's signed
// message and code are fixed, and its tests and fixtures were made from them. Lines marked rename:keep are left too: they
// are the protocol values the browser shares with the contracts (what a batch signs, which keys a secret makes), so an
// account made before a rename keeps working after it.
'use strict';
const fs = require('fs'), path = require('path');
const ROOT = path.resolve(process.env.PROJECT_ROOT || path.join(__dirname, '..')), FILE = path.join(ROOT, 'project.config.json'), config = JSON.parse(fs.readFileSync(FILE, 'utf8'));
const stop = (m) => { console.error(m); process.exit(1); }, cap = (s) => s[0].toUpperCase() + s.slice(1).toLowerCase();
const from = config.name, to = String(process.argv[2] || '').toUpperCase();
if (!/^[A-Z]{2,10}$/.test(to)) stop('Give a new name of 2 to 10 letters, for example: node scripts/rename.cjs FERN'); if (to === from) stop('It is already called ' + from);

const TEXT = /\.(html|js|cjs|mjs|css|svg|json|md|yml|txt)$|^(Dockerfile|LICENSE|NOTICE|\.dockerignore|\.gitignore)$/, SKIP = new Set(['.git', 'node_modules', 'frames', 'contracts']), KEEP = 'rename:keep';
const files = []; (function walk(dir) { for (const e of fs.readdirSync(dir, { withFileTypes: true })) { const p = path.join(dir, e.name); if (e.isDirectory()) SKIP.has(e.name) || walk(p); else if (TEXT.test(e.name)) files.push(p); } })(ROOT);

// the old name may only appear as a name. If it sits inside a longer word, stop before touching anything.
const low = from.toLowerCase(), any = new RegExp(`${from}|${cap(from)}|${low}`, 'g'), inside = new RegExp(`[a-z]{2,}${low}|${low}[a-z]{2,}`), forms = { [from]: to, [cap(from)]: cap(to), [low]: to.toLowerCase() };
const texts = files.map((f) => [f, fs.readFileSync(f, 'utf8')]).filter(([, s]) => s.search(any) >= 0);
for (const [f, s] of texts) { const m = inside.exec(s); if (m) stop(`${path.relative(ROOT, f)} has the word "${m[0]}". Reword it first.`); }
const about = new RegExp(`\\b((${low}|${cap(from)})(s| trees?)|the ${low})\\b`), lines = texts.flatMap(([f, s]) => s.split('\n').flatMap((l, i) => (about.test(l) && !f.endsWith('rename.cjs') ? [`  ${path.relative(ROOT, f)}:${i + 1}`] : [])));
let places = 0; for (const [f, s] of texts) fs.writeFileSync(f, s.split('\n').map((l) => (l.includes(KEEP) ? l : l.replace(any, (m) => (places++, forms[m])))).join('\n'));
for (const f of files) { const base = path.basename(f); if (base.includes(low)) fs.renameSync(f, path.join(path.dirname(f), base.split(low).join(to.toLowerCase()))); }
console.log(`${from} is now ${to}: ${places} places in ${texts.length} files.\nStill yours to do: rename the folder and run \`npm test\`.${fs.existsSync(path.join(ROOT, '_studio')) ? ' For new pictures and films:\n  node _studio/kit.cjs\n  node _studio/videos.cjs\n  node _studio/xkit.cjs' : ''}`);
if (lines.length) console.log(`These lines speak of the ${low} as a tree. Read them again under the new name:\n${lines.join('\n')}`);
