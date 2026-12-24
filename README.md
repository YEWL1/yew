# YEW

<!-- links -->
[yewl1.net](https://yewl1.net) · [Docs](https://yewl1.net/docs) · [X](https://x.com/YEWChain) · [$YEW on Ink](https://explorer.inkonchain.com/token/0x4b65b6b74ab65e736714e77084f7a32df04ac80d)
<!-- /links -->

Post-quantum accounts, a launchpad and a DEX on Ink, the Ethereum layer 2 with chain id 57073.

- **Accounts.** A YEW account is a contract that moves funds only on a Winternitz one-time signature (w = 16, keccak-256), one of 1,024 keys under a Merkle root, checked by the contract itself. There is no ECDSA owner and no way around the signature. Keys are made in the browser from one 32-byte secret.
- **Launchpad.** Fixed-supply tokens with no owner, sold for ETH on a bonding curve. When a curve sells out, its ETH and the rest of the supply open a DEX pool whose shares are locked for good.
- **DEX.** Constant-product pools of ETH against one token, 0.3% to liquidity providers, no protocol fee.

**The contracts have been live on Ink since block 64573301. There has been no outside audit.**

| Contract | Address |
|---|---|
| Account factory | [`0x7ec7393A64a44F6bd1C7Abfd6686F132fE041a5F`](https://explorer.inkonchain.com/address/0x7ec7393A64a44F6bd1C7Abfd6686F132fE041a5F) |
| Launchpad | [`0x7c11F35Fd7a4dCaC290893d61435965bCF22D875`](https://explorer.inkonchain.com/address/0x7c11F35Fd7a4dCaC290893d61435965bCF22D875) |
| DEX | [`0xEbeb585d87480836ed87c988a236103711F816B7`](https://explorer.inkonchain.com/address/0xEbeb585d87480836ed87c988a236103711F816B7) |
| Treasury (a YEW account) | [`0x8443C794718654C3edF35e42E674f6888dAA5965`](https://explorer.inkonchain.com/address/0x8443C794718654C3edF35e42E674f6888dAA5965) |

## Run it

```bash
npm start              # http://localhost:8386
npm test               # Node: the wallet, the signer, the relay, the server, the pages, the scripts
npm run test:browser   # the pages in headless Chrome
npm run test:contracts # Foundry: the contracts (see contracts/README.md)
```

Node.js 24 or newer; Foundry for the contracts. There is nothing to install.

## What is where

| Where | What it does |
|---|---|
| `/wallet` | Makes a YEW account in the browser, backs up and restores its secret, shows the keys left, sends ETH and tokens |
| `/launchpad` | Launches a token and trades it on its curve, from the YEW account |
| `/dex` | Swaps, adds and removes liquidity, from the YEW account |
| `/scan` | Looks an address up on Bitcoin, Ethereum, Ink or Solana and says whether its public key is already visible, or whether it is a YEW account |
| `/lab` | Signs any text with ML-DSA-44 or ML-DSA-65 and shows a changed letter failing the check |
| `/docs`, `/whitepaper` | How it works, what it costs and what it does not solve |
| `/yew.js` | An ML-DSA (FIPS 204) signing library for apps; YEW accounts do not use it |

`contracts/` holds the Solidity: the account and its factory, the launchpad, the token and the DEX, with their tests and the deploy script.

## Which signature does what

| What | Scheme | Quantum-resistant |
|---|---|---|
| Moving funds out of a YEW account | Winternitz one-time signature on keccak-256, checked on Ink | yes |
| Paying the gas for a batch (the relay or your browser wallet) | ECDSA on secp256k1 | no; this key can only pay |
| Ink itself: its sequencer, its bridge, Ethereum under it | ECDSA, and BLS for Ethereum's validators | no |
| The signature lab and `yew.js` | ML-DSA-44 and ML-DSA-65 | yes |

## The server

`server/site.js` serves `client/` and three things for it:

- `/config.json`: where the contracts are, read from `contracts/deployments/ink.json` or from `YEW_*` variables.
- `/api/relay`: takes a batch a YEW account signed, checks on Ink that it will run, and pays its gas. It cannot change a batch or move anything itself. It has hourly limits per IP address and per account, and a daily gas budget.
- `/api/tokens`, `/api/trades`, `/api/pool`, `/api/activity`: a read-only index of launchpad and DEX events, for trade lists and price lines. Trading never depends on it.

| Variable | What it is |
|---|---|
| `RELAYER_KEY` | The relay's gas key (secret). Without it the relay is off and pages send through the visitor's wallet. |
| `DATA_DIR` | A disk for the index, `/data` on a host with a volume |
| `PORT` | Defaults to 8386; the Dockerfile sets 8080 |
| `RELAY_DAILY_WEI`, `RELAY_MAX_BATCH_GAS`, `RELAY_PER_IP_HOUR`, `RELAY_PER_ACCOUNT_HOUR` | Relay limits: 5e15 wei a day, 3,000,000 gas a batch, 30 an hour per IP, 60 an hour per account |
| `YEW_RPC`, `YEW_SERVER_RPC`, `YEW_EXPLORER` | Other endpoints for Ink, if wanted |

## Deploying the contracts

```bash
node scripts/keys.cjs              # new keys in ~/.yew/keys.json, outside the repository; prints addresses only
node scripts/deploy.cjs            # dry run on Ink: addresses, gas and the ETH needed; sends nothing
node scripts/deploy.cjs --broadcast
```

The broadcast writes `contracts/deployments/ink.json`. Commit it and the site picks the contracts up.

## Launch values

The token address is not set yet. One command fills the launch values in everywhere, and an empty value takes them out again:

```bash
node scripts/configure.cjs --domain example.org --x handle --repo owner/name --ca 0x0000000000000000000000000000000000000000
```

`node scripts/rename.cjs NAME` gives the site another name. It leaves `contracts/` and the protocol values the browser shares with them alone, so accounts keep working.

## Kept from the earlier plan

The project first planned a chain of its own. Those pages (`explorer`, `node`, `validators`, `rpc`, `points`, `forge`, `vault`, `lifeboat`, `migrate`) stay in `client/` but are not linked, and their addresses redirect to the pages that replaced them. `client/keys.js` and `client/yew-node.js` belong to them.

## Security

None of this code has had an outside audit, and neither has the ML-DSA library the lab uses. A separate reviewer's findings and their fixes are in [contracts/README.md](contracts/README.md#review). See [SECURITY.md](SECURITY.md) to report a problem.

## Licence

[MIT](LICENSE). Third-party notices are in [NOTICE](NOTICE).
