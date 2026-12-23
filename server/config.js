// Where the contracts are. contracts/deployments/ink.json is written by the deploy script; contracts/deployments/
// account.json (the account's code hash and runtime, for counterfactual addresses and simulations) is written from the
// build. Environment variables override both, which is how a local test points the site at its own chain. Until the
// three contract addresses are known, /config.json says so and every page shows "not deployed yet".
'use strict';
const fs = require('fs'), path = require('path');
const DIR = path.join(__dirname, '..', 'contracts', 'deployments');
const readJson = (f) => { try { return JSON.parse(fs.readFileSync(path.join(DIR, f), 'utf8')); } catch { return {}; } };
const addr = (a) => (/^0x[0-9a-fA-F]{40}$/.test(a || '') ? a.toLowerCase() : null);

function load(env = process.env) {
  const ink = readJson(env.YEW_DEPLOYMENTS || 'ink.json'), account = readJson('account.json');
  const c = {
    chainId: +(env.YEW_CHAIN_ID || ink.chainId || 57073),
    rpc: env.YEW_RPC || 'https://rpc-gel.inkonchain.com', // what browsers ask
    serverRpc: env.YEW_SERVER_RPC || env.YEW_RPC || 'https://rpc-gel.inkonchain.com', // what this server asks
    explorer: env.YEW_EXPLORER || 'https://explorer.inkonchain.com',
    factory: addr(env.YEW_FACTORY || ink.factory),
    launchpad: addr(env.YEW_LAUNCHPAD || ink.launchpad),
    dex: addr(env.YEW_DEX || ink.dex),
    treasury: addr(env.YEW_TREASURY || ink.treasury),
    startBlock: +(env.YEW_START_BLOCK || ink.startBlock || 0),
    // the deploy script reads it from the factory on chain; the build's value is the fallback
    initCodeHash: ([ink.initCodeHash, account.initCodeHash].find((h) => /^0x[0-9a-f]{64}$/i.test(h || '')) || '').toLowerCase() || null,
    accountRuntime: /^0x[0-9a-f]+$/i.test(account.runtime || '') ? account.runtime.toLowerCase() : null,
    virtualEth: ink.virtualEth || null,
  };
  c.deployed = !!(c.factory && c.launchpad && c.dex && c.initCodeHash && c.accountRuntime);
  return c;
}
/** What browsers get: no server-only values. */
const publicView = (c, relay) => ({ chainId: c.chainId, rpc: c.rpc, explorer: c.explorer, deployed: c.deployed, factory: c.factory, launchpad: c.launchpad, dex: c.dex, treasury: c.treasury, startBlock: c.startBlock, initCodeHash: c.initCodeHash, accountRuntime: c.accountRuntime, virtualEth: c.virtualEth, relay });
module.exports = { load, publicView, DIR };
