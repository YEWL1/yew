// Runs contracts/script/Deploy.s.sol with the keys from the keys file (see keys.cjs), without ever printing a key.
//
//   node scripts/deploy.cjs                  dry run against Ink: what it would deploy, the gas, and the ETH it needs.
//                                            Nothing is sent and nothing is written.
//   node scripts/deploy.cjs --broadcast      the same dry run, then the real deployment if the deployer holds enough ETH.
//                                            It keeps contracts/deployments/ink.json, the file the website reads, only
//                                            after it has read all three contracts back from the chain.
//   --keys <file>  --rpc <url>               another keys file or chain (a local test chain, say)
'use strict';
const fs = require('fs'), os = require('os'), path = require('path'), { spawn } = require('child_process');
const { rlp } = require('../server/sender.js');
const { encodeCall, selector } = require('../server/abi.js');
const { load } = require('../test/lib.cjs');

const arg = (name, dflt) => { const i = process.argv.indexOf('--' + name); return i > 0 ? process.argv[i + 1] : dflt; };
const KEYS = path.resolve(arg('keys', process.env.YEW_KEYS || path.join(os.homedir(), '.yew', 'keys.json')));
const RPC = arg('rpc', process.env.YEW_DEPLOY_RPC || 'https://rpc-gel.inkonchain.com');
const BROADCAST = process.argv.includes('--broadcast');
const CONTRACTS = path.join(__dirname, '..', 'contracts');
const ORACLE = '0x420000000000000000000000000000000000000F'; // OP-stack GasPriceOracle: what the L1 data part costs

let id = 0;
async function rpc(method, params) {
  const r = await fetch(RPC, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ jsonrpc: '2.0', id: ++id, method, params }) });
  const j = await r.json();
  if (j.error) throw Object.assign(new Error(j.error.message), { data: j.error.data });
  return j.result;
}
const eth = (wei) => (Number(wei) / 1e18).toFixed(9) + ' ETH';

/** forge from the PATH, or from where Foundry installs itself: a PowerShell window often does not have that folder. */
function findForge() {
  const exe = process.platform === 'win32' ? 'forge.exe' : 'forge', home = path.join(os.homedir(), '.foundry', 'bin');
  const found = [...(process.env.PATH || '').split(path.delimiter), home].filter(Boolean).map((d) => path.join(d, exe)).find((f) => fs.existsSync(f));
  if (!found) throw new Error(`Foundry is needed to deploy, and ${exe} is neither on the PATH nor in ${home}. Install it from https://getfoundry.sh and run this again.`);
  return found;
}

function forge(env, hide, send) {
  const bin = findForge(), args = ['script', 'script/Deploy.s.sol:Deploy', '--rpc-url', RPC, ...(send ? ['--broadcast', '--slow'] : ['--skip-simulation'])];
  return new Promise((resolve, reject) => {
    const p = spawn(bin, args, { cwd: CONTRACTS, env: { ...process.env, ...env } });
    const clean = (b) => hide.reduce((s, h) => s.split(h).join('[hidden]').split(h.replace(/^0x/, '')).join('[hidden]'), b.toString());
    p.stdout.on('data', (b) => process.stdout.write(clean(b)));
    p.stderr.on('data', (b) => process.stderr.write(clean(b)));
    p.on('error', (e) => reject(new Error('Could not start ' + bin + ': ' + e.message)));
    p.on('close', (code) => (code === 0 ? resolve() : reject(new Error('forge script failed (' + code + ')'))));
  });
}

/** Prints the gas each transaction uses, its L1 data fee and the ETH. Returns what the wallet must hold to send both. */
async function cost(chainId) {
  const file = path.join(CONTRACTS, 'broadcast', 'Deploy.s.sol', String(chainId), 'dry-run', 'run-latest.json');
  const run = JSON.parse(fs.readFileSync(file, 'utf8'));
  const [block, tipHex] = await Promise.all([rpc('eth_getBlockByNumber', ['latest', false]), rpc('eth_maxPriorityFeePerGas', []).catch(() => '0xf4240')]);
  const base = BigInt(block.baseFeePerGas), tip = BigInt(tipHex), maxFee = base * 2n + tip;
  const hasOracle = (await rpc('eth_getCode', [ORACLE, 'latest'])) !== '0x';
  let spent = 0n, hold = 0n;
  console.log(`\nCost on chain ${chainId} at block ${parseInt(block.number, 16)} (base fee ${base} wei, tip ${tip} wei):`);
  for (const t of run.transactions) {
    const tx = t.transaction, data = tx.input || tx.data;
    const used = BigInt(await rpc('eth_estimateGas', [{ from: tx.from, data, value: tx.value || '0x0' }, 'latest']));
    const limit = tx.gas ? BigInt(tx.gas) : (used * 13n) / 10n; // forge's default gas limit: 130% of the estimate
    let l1 = 0n;
    if (hasOracle) {
      const unsigned = Buffer.concat([Buffer.from([2]), rlp([BigInt(chainId), BigInt(tx.nonce), tip, maxFee, limit, Buffer.alloc(0), 0n, Buffer.from(data.slice(2), 'hex'), []])]);
      l1 = BigInt(await rpc('eth_call', [{ to: ORACLE, data: encodeCall('getL1Fee(bytes)', ['0x' + unsigned.toString('hex')]) }, 'latest']));
    }
    spent += used * (base + tip) + l1;
    hold += limit * maxFee + l1 * 2n;
    console.log(`  ${(t.contractName || '?').padEnd(18)} ${t.contractAddress}  gas ${used}  (limit ${limit})  L1 data fee ${l1} wei`);
  }
  console.log(`  ETH spent at these fees:            ${spent} wei = ${eth(spent)}`);
  console.log(`  ETH the deployer must hold to send: ${hold} wei = ${eth(hold)} (gas limits at twice the base fee, L1 fee x2)`);
  return hold;
}

/**
 * forge writes the deployment file before it sends anything, so a run that stops halfway leaves addresses with nothing
 * behind them. Reads everything back from the chain and returns what is wrong; an empty list means the file is right.
 */
async function problems(file, keys, initCodeHash) {
  if (!fs.existsSync(file)) return ['no deployment file was written'];
  const d = JSON.parse(fs.readFileSync(file, 'utf8')), wrong = [];
  for (const k of ['factory', 'launchpad', 'dex']) {
    let code = '0x';
    for (let i = 0; i < 10 && code === '0x'; i++) { if (i) await new Promise((r) => setTimeout(r, 2000)); code = await rpc('eth_getCode', [d[k], 'latest']).catch(() => '0x'); }
    if (code === '0x') wrong.push(`there is no contract at the ${k} address ${d[k]}`);
  }
  if (wrong.length) return wrong;
  const ask = (to, data) => rpc('eth_call', [{ to, data }, 'latest']).catch(() => '0x'), addr = (h) => '0x' + h.slice(-40).toLowerCase();
  const check = async (what, to, data, want, read = addr) => { const got = read(await ask(to, data)); if (got !== want) wrong.push(`${what} is ${got}, expected ${want}`); };
  await check("the launchpad's DEX", d.launchpad, selector('dex()'), d.dex.toLowerCase());
  await check("the DEX's launchpad", d.dex, selector('launchpad()'), d.launchpad.toLowerCase());
  await check("the launchpad's treasury", d.launchpad, selector('treasury()'), d.treasury.toLowerCase());
  await check('the treasury account of these keys', d.factory, encodeCall('addressOf(bytes32,bytes32)', [keys.treasury.root, keys.treasury.seed]), d.treasury.toLowerCase());
  await check("the factory's account code hash", d.factory, selector('initCodeHash()'), initCodeHash, (h) => h.toLowerCase());
  return wrong;
}

async function main() {
  if (!fs.existsSync(KEYS)) throw new Error('No keys file at ' + KEYS + '. Make one with: node scripts/keys.cjs');
  const keys = JSON.parse(fs.readFileSync(KEYS, 'utf8')), from = keys.deployer.address;
  const chainId = parseInt(await rpc('eth_chainId', []), 16);
  if (keys.treasury.chainId !== chainId) throw new Error(`The treasury account in ${KEYS} was made for chain ${keys.treasury.chainId}, and this RPC is chain ${chainId}.`);
  // The treasury is fixed at deployment for good, so check that the wallet code of today still makes this root and seed
  // from the treasury secret. If it did not, nobody could sign for the treasury.
  const { keysFor } = await load('account.js'), hs = await load('hashsig.js'), t = hs.tree(hs.bytes('0x' + keysFor(keys.treasury.secret, chainId)), 0);
  if (hs.hex(hs.rootOfTree(t.levels)) !== keys.treasury.root || hs.hex(t.seed) !== keys.treasury.seed) throw new Error('The wallet no longer makes this treasury root and seed from the treasury secret, so it could not sign for the treasury. Do not deploy with these keys.');
  const name = chainId === 57073 ? 'ink.json' : `chain-${chainId}.json`, file = path.join(CONTRACTS, 'deployments', name);
  if (BROADCAST) {
    if (chainId === 57073 && fs.existsSync(file)) throw new Error('contracts/deployments/ink.json is already there, so the website already points at a deployment. Nothing was sent.');
    const nonce = parseInt(await rpc('eth_getTransactionCount', [from, 'latest']), 16);
    if (nonce !== 0) throw new Error(`The deployer has already sent ${nonce} transaction${nonce === 1 ? '' : 's'}, so the addresses would differ. Nothing was sent.`);
  }

  const env = { DEPLOYER_KEY: keys.deployer.key, TREASURY_ROOT: keys.treasury.root, TREASURY_SEED: keys.treasury.seed }, hide = [keys.deployer.key, keys.relayer.key, keys.treasury.secret];
  console.log(`Dry run on chain ${chainId} (${RPC}) with deployer ${from}\n`);
  await forge(env, hide, false);
  const hold = await cost(chainId), has = BigInt(await rpc('eth_getBalance', [from, 'latest']));
  console.log(`  ETH the deployer holds now:         ${has} wei = ${eth(has)}`);
  if (has < hold) {
    const send = `Send ETH to the deployer on chain ${chainId} first: ${from}\n0.001 ETH leaves plenty of room. Nothing was sent.`;
    if (BROADCAST) throw new Error('Not enough ETH to deploy. ' + send);
    return console.log('\n' + send);
  }
  if (!BROADCAST) return console.log('\nThe deployer holds enough. Add --broadcast to deploy.');

  console.log(`\nDEPLOYING on chain ${chainId}\n`);
  let failed = null;
  try { await forge(env, hide, true); } catch (e) { failed = e.message; }
  const account = JSON.parse(fs.readFileSync(path.join(CONTRACTS, 'deployments', 'account.json'), 'utf8')), wrong = await problems(file, keys, account.initCodeHash.toLowerCase());
  if (failed || wrong.length) {
    fs.rmSync(file, { force: true });
    const sent = await rpc('eth_getTransactionCount', [from, 'latest']).then((n) => parseInt(n, 16), () => 'an unknown number');
    throw new Error(`The deployment did not finish${failed ? ' (' + failed + ')' : ''}:\n${wrong.map((w) => '  ' + w).join('\n')}\nThe deployer has sent ${sent} of 2 transactions. ${name} was removed, so the website still says "not deployed yet".`);
  }
  console.log(`\nDeployed. The factory, the launchpad and the DEX answer on chain ${chainId} and point at each other and at the treasury.\nTheir addresses are in contracts/deployments/${name}. Commit that file and rebuild the website.`);
}
main().catch((e) => { console.error('\n' + e.message); process.exit(1); });
