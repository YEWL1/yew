// Runs contracts/script/Deploy.s.sol with the keys from the keys file (see keys.cjs), without ever printing a key.
//
//   node scripts/deploy.cjs                  dry run against Ink: what it would deploy, the gas, and the ETH it needs.
//                                            Nothing is sent and nothing is written.
//   node scripts/deploy.cjs --broadcast      deploys for real and writes contracts/deployments/ink.json
//   --keys <file>  --rpc <url>               another keys file or chain (a local test chain, say)
'use strict';
const fs = require('fs'), os = require('os'), path = require('path'), { spawn } = require('child_process');
const { rlp } = require('../server/sender.js');
const { encodeCall } = require('../server/abi.js');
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

function forge(env, hide) {
  const args = ['script', 'script/Deploy.s.sol:Deploy', '--rpc-url', RPC, ...(BROADCAST ? ['--broadcast', '--slow'] : ['--skip-simulation'])];
  return new Promise((resolve, reject) => {
    const p = spawn(process.platform === 'win32' ? 'forge.exe' : 'forge', args, { cwd: CONTRACTS, env: { ...process.env, ...env } });
    const clean = (b) => hide.reduce((s, h) => s.split(h).join('[hidden]').split(h.replace(/^0x/, '')).join('[hidden]'), b.toString());
    p.stdout.on('data', (b) => process.stdout.write(clean(b)));
    p.stderr.on('data', (b) => process.stderr.write(clean(b)));
    p.on('close', (code) => (code === 0 ? resolve() : reject(new Error('forge script failed (' + code + ')'))));
  });
}

/** Gas each transaction uses, its L1 data fee, and the ETH: spent at today's fees, and what the wallet must hold. */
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
}

async function main() {
  if (!fs.existsSync(KEYS)) throw new Error('No keys file at ' + KEYS + '. Make one with: node scripts/keys.cjs');
  const keys = JSON.parse(fs.readFileSync(KEYS, 'utf8'));
  const chainId = parseInt(await rpc('eth_chainId', []), 16);
  if (keys.treasury.chainId !== chainId) throw new Error(`The treasury account in ${KEYS} was made for chain ${keys.treasury.chainId}, and this RPC is chain ${chainId}.`);
  // The treasury is fixed at deployment for good, so check that the wallet code of today still makes this root and seed
  // from the treasury secret. If it did not, nobody could sign for the treasury.
  const { keysFor } = await load('account.js'), hs = await load('hashsig.js'), t = hs.tree(hs.bytes('0x' + keysFor(keys.treasury.secret, chainId)), 0);
  if (hs.hex(hs.rootOfTree(t.levels)) !== keys.treasury.root || hs.hex(t.seed) !== keys.treasury.seed) throw new Error('The wallet no longer makes this treasury root and seed from the treasury secret, so it could not sign for the treasury. Do not deploy with these keys.');
  if (BROADCAST) {
    const nonce = parseInt(await rpc('eth_getTransactionCount', [keys.deployer.address, 'latest']), 16);
    if (nonce !== 0) throw new Error('The deployer has sent transactions before; the addresses would differ. Make fresh keys.');
  }
  console.log(`${BROADCAST ? 'DEPLOYING' : 'Dry run'} on chain ${chainId} (${RPC}) with deployer ${keys.deployer.address}\n`);
  const hide = [keys.deployer.key, keys.relayer.key, keys.treasury.secret];
  await forge({ DEPLOYER_KEY: keys.deployer.key, TREASURY_ROOT: keys.treasury.root, TREASURY_SEED: keys.treasury.seed }, hide);
  if (!BROADCAST) await cost(chainId);
}
main().catch((e) => { console.error('\n' + e.message); process.exit(1); });
