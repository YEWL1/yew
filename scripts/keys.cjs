// Makes the keys a deployment needs and keeps them in a file outside the repository. Prints addresses, never keys.
//
//   node scripts/keys.cjs                      ~/.yew/keys.json for Ink (57073)
//   node scripts/keys.cjs --file <path> --chain <id>
//
// Three secrets: the deployer key (sends the two deploy transactions, then has no power over anything it deployed), the
// relayer key (pays gas for YEW batches; it can only pay) and the treasury secret, which is a YEW account: the account
// that collects the treasury half of the launchpad fee is itself post-quantum. Restore that secret on /wallet to
// collect. An existing file is read, never overwritten.
'use strict';
const fs = require('fs'), os = require('os'), path = require('path'), crypto = require('crypto');
const { addressOf } = require('../server/sender.js');
const { kec, encode } = require('../server/abi.js');
const { load } = require('../test/lib.cjs');

const arg = (name, dflt) => { const i = process.argv.indexOf('--' + name); return i > 0 ? process.argv[i + 1] : dflt; };
const FILE = path.resolve(arg('file', process.env.YEW_KEYS || path.join(os.homedir(), '.yew', 'keys.json')));
const CHAIN = Number(arg('chain', 57073));
const strip = (h) => h.replace(/^0x/, '');

/** Address of a contract created by `from` with `nonce` (nonces below 128). */
const created = (from, nonce) => '0x' + strip(kec('0xd694' + strip(from) + (nonce === 0 ? '80' : nonce.toString(16).padStart(2, '0')))).slice(24);
const create2 = (factory, salt, codeHash) => '0x' + strip(kec('0xff' + strip(factory) + strip(salt) + strip(codeHash))).slice(24);

function freshKey() {
  for (;;) { const k = '0x' + crypto.randomBytes(32).toString('hex'); try { addressOf(k); return k; } catch { /* outside the curve order: draw again */ } }
}

/** The treasury's first key root and seed, made exactly as the wallet makes them (client/account.js and hashsig.js). */
async function treasuryOf(secret, chainId) {
  const { keysFor } = await load('account.js'), { tree, bytes, hex, rootOfTree } = await load('hashsig.js');
  const t = tree(bytes('0x' + keysFor(secret, chainId)), 0);
  return { root: hex(rootOfTree(t.levels)), seed: hex(t.seed) };
}

async function main() {
  let keys;
  if (fs.existsSync(FILE)) {
    keys = JSON.parse(fs.readFileSync(FILE, 'utf8'));
    console.log('Read the existing keys file (nothing was changed):', FILE);
  } else {
    const secret = crypto.randomBytes(32).toString('hex');
    keys = {
      note: 'YEW deployment keys. Never commit, paste or share this file. deployer: sends the two deploy transactions. relayer: RELAYER_KEY on the server, pays gas for YEW batches. treasury: the secret of the YEW account that collects the treasury half of the launchpad fee; restore it on /wallet.',
      made: new Date().toISOString(),
      deployer: { key: freshKey() },
      relayer: { key: freshKey() },
      treasury: { secret, chainId: CHAIN, ...(await treasuryOf(secret, CHAIN)) },
    };
    keys.deployer.address = addressOf(keys.deployer.key);
    keys.relayer.address = addressOf(keys.relayer.key);
    fs.mkdirSync(path.dirname(FILE), { recursive: true });
    fs.writeFileSync(FILE, JSON.stringify(keys, null, 2) + '\n', { mode: 0o600, flag: 'wx' });
    console.log('Wrote new keys to', FILE);
  }
  // check what was read: the addresses must belong to the keys, and the treasury to its secret
  if (addressOf(keys.deployer.key) !== keys.deployer.address || addressOf(keys.relayer.key) !== keys.relayer.address) throw new Error('an address in the keys file does not match its key');
  const t = await treasuryOf(keys.treasury.secret, keys.treasury.chainId);
  if (t.root !== keys.treasury.root || t.seed !== keys.treasury.seed) throw new Error('the treasury root or seed does not match its secret');

  const factory = created(keys.deployer.address, 0), launchpad = created(keys.deployer.address, 1), dex = created(launchpad, 1);
  let account = {};
  try { account = JSON.parse(fs.readFileSync(path.join(__dirname, '..', 'contracts', 'deployments', 'account.json'), 'utf8')); } catch { /* not built */ }
  const treasury = account.initCodeHash ? create2(factory, kec(encode(['bytes32', 'bytes32'], [keys.treasury.root, keys.treasury.seed])), account.initCodeHash) : '(build the contracts first)';
  console.log(`
chain                 ${keys.treasury.chainId}
deployer              ${keys.deployer.address}
relayer               ${keys.relayer.address}
treasury key root     ${keys.treasury.root}
treasury seed         ${keys.treasury.seed}

If the deployer's first two transactions are the deployment:
factory               ${factory}
launchpad             ${launchpad}
dex                   ${dex}
treasury YEW account  ${treasury}`);
}
main().catch((e) => { console.error(e.message); process.exit(1); });
