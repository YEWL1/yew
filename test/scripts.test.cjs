'use strict';
// configure and rename run on a copy, so the real files are never touched
const test = require('node:test'), assert = require('assert'), fs = require('fs'), os = require('os'), path = require('path'), { spawnSync } = require('child_process'), ROOT = path.join(__dirname, '..');
const KEEP = ['client', 'server', 'scripts', 'test', '.github', 'package.json', 'project.config.json', 'README.md', 'SECURITY.md', 'CONTRIBUTING.md', 'CHANGELOG.md', 'CODE_OF_CONDUCT.md', 'LICENSE', 'NOTICE', 'Dockerfile', '.dockerignore', '.gitignore', 'contracts/deployments', 'contracts/test/fixtures'];
const copy = () => { const d = fs.mkdtempSync(path.join(os.tmpdir(), 'scripts-test-')); for (const k of KEEP) fs.cpSync(path.join(ROOT, k), path.join(d, k), { recursive: true }); return d; };
const run = (dir, script, ...args) => spawnSync(process.execPath, [path.join(dir, 'scripts', script), ...args], { encoding: 'utf8', cwd: dir }), read = (d, f) => fs.readFileSync(path.join(d, f), 'utf8');
const walk = (d, out = []) => { for (const e of fs.readdirSync(d, { withFileTypes: true })) e.isDirectory() ? walk(path.join(d, e.name), out) : out.push(path.join(d, e.name)); return out; }, snapshot = (d) => Object.fromEntries(walk(d).map((f) => [path.relative(d, f), fs.readFileSync(f, 'latin1')]));
const dirs = []; const fresh = () => { const d = copy(); dirs.push(d); return d; }; test.after(() => dirs.forEach((d) => fs.rmSync(d, { recursive: true, force: true })));
const CA = '0x' + 'Ab'.repeat(20);
// any name will do for the rename test, as long as it is not the project's own
const OLD = JSON.parse(fs.readFileSync(path.join(ROOT, 'project.config.json'), 'utf8')).name, NEW = OLD === 'FERN' ? 'OAK' : 'FERN', was = new RegExp(OLD, 'i'), now = NEW.toLowerCase();

test('configure fills every place, accepts pasted links, and can be undone exactly', () => {
  const d = fresh(); run(d, 'configure.cjs', '--domain', '', '--x', '', '--repo', '', '--ca', ''); const before = snapshot(d); const r = run(d, 'configure.cjs', '--domain', 'https://Example.org/', '--x', '@some_handle', '--repo', 'https://github.com/owner/name.git', '--ca', CA); assert.equal(r.status, 0, r.stderr);
  assert.ok(read(d, 'client/common.js').includes(`const SITE = { url: 'https://example.org', x: 'https://x.com/some_handle', github: 'https://github.com/owner/name', token: '${CA}',`)); assert.match(read(d, 'client/yew-node.js'), /_RPC \|\| 'https:\/\/example\.org'/);
  for (const f of fs.readdirSync(path.join(d, 'client')).filter((f) => f.endsWith('.html') && f !== '404.html')) assert.ok(read(d, 'client/' + f).includes('content="https://example.org/og.png"'), f);
  assert.match(read(d, 'README.md'), /\[example\.org\]\(https:\/\/example\.org\)[\s\S]*some_handle[\s\S]*0xAb/); const pkg = JSON.parse(read(d, 'package.json')); assert.equal(pkg.homepage, 'https://example.org'); assert.equal(pkg.repository.url, 'git+https://github.com/owner/name.git');
  assert.match(run(d, 'configure.cjs').stdout, /0 files updated/); run(d, 'configure.cjs', '--domain', '', '--x', '', '--repo', '', '--ca', ''); assert.deepEqual(snapshot(d), before);
});
test('configure refuses nonsense and changes nothing', () => { const d = fresh(), before = snapshot(d); for (const a of [['--domain', 'not a domain'], ['--x', 'way_too_long_for_x_handle'], ['--repo', 'justname'], ['--ca', '0x123'], ['--token', 'x'], ['--domain']]) { const r = run(d, 'configure.cjs', ...a); assert.equal(r.status, 1, a.join(' ')); assert.ok(r.stderr.trim()); } assert.deepEqual(snapshot(d), before); });
test('rename reaches every file, and the renamed project still passes its own tests', () => {
  const d = fresh(), r = run(d, 'rename.cjs', now); assert.equal(r.status, 0, r.stderr); const inContracts = (f) => path.relative(d, f).startsWith('contracts' + path.sep), left = walk(d).filter((f) => !inContracts(f) && (was.test(path.basename(f)) || (!/\.png$/.test(f) && fs.readFileSync(f, 'utf8').split('\n').some((l) => was.test(l) && !l.includes('rename:keep'))))); assert.deepEqual(left.map((f) => path.relative(d, f)), []);
  // the contracts and the protocol values the browser shares with them stay exactly as they were
  for (const f of walk(path.join(d, 'contracts'))) assert.equal(fs.readFileSync(f, 'utf8'), fs.readFileSync(path.join(ROOT, path.relative(d, f)), 'utf8'), path.relative(d, f)); assert.ok(read(d, 'client/account.js').includes(`keccak('${OLD} account batch v1')`));
  for (const f of ['.js', '.css', '-node.js']) assert.ok(fs.existsSync(path.join(d, 'client', now + f)), f); assert.ok(read(d, 'client/keys.js').includes(now + '1[0-9a-f]')); assert.ok(read(d, 'client/common.js').includes(`NAME = '${NEW}', TICKER = '$${NEW}'`));
  const t = spawnSync(process.execPath, ['--test', ...['crypto', 'wallet', 'sdk', 'site', 'pages', 'account', 'relay'].map((n) => `test/${n}.test.cjs`)], { cwd: d, encoding: 'utf8', env: { ...process.env, NODE_TEST_CONTEXT: undefined } }); assert.equal(t.status, 0, t.stdout.slice(-3000));
});
test('rename refuses bad names', () => { const d = fresh(), before = snapshot(d); for (const a of [[], ['A'], ['X1'], ['YEW'], ['WAYTOOLONGNAME']]) assert.equal(run(d, 'rename.cjs', ...a).status, 1); assert.deepEqual(snapshot(d), before); });
