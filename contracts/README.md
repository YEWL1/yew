# YEW contracts

Post-quantum accounts, a launchpad and a DEX for Ink (chain id 57073). Solidity 0.8.24, Foundry, Cancun opcodes, optimizer at 200 runs, `via_ir` off.

**There has been no outside audit.** The contracts have unit, fuzz, invariant and fork tests, and an adversarial review by a separate reviewer (below). That is not an audit.

| File | What it is |
|---|---|
| `src/YewAccount.sol` | `YewAccount`, a contract account that moves funds only on a hash-based one-time signature, and `YewAccountFactory`, which opens accounts at CREATE2 addresses |
| `src/HashSig.sol` | The signature check: Winternitz chains and the Merkle path, keccak-256 |
| `src/YewLaunchpad.sol` | `YewLaunchpad`: ETH bonding curve, fees, graduation |
| `src/YewToken.sol` | `YewToken`: fixed supply, no owner, made by the launchpad |
| `src/YewDex.sol` | `YewDex`: x·y = k pools of ETH against one token each |
| `script/Deploy.s.sol` | Deploys the factory, then the launchpad, which creates the DEX |
| `test/` | Unit, fuzz and invariant tests, the review's regression tests, batches signed by the browser code, and the end-to-end test on a copy of Ink |
| `bench/` | The account comparison that picked the design: a Falcon-512 account and a hash-based account, measured on a copy of Ink |
| `deployments/account.json` | The account's init code hash and runtime, from the build (`node ../scripts/account-code.cjs`) |
| `deployments/ink.json` | Written by the deployment on Ink (block 64573301): the addresses the website reads |

## Run the tests

```bash
forge test                                                   # everything except the fork test
YEW_FORK=true forge test --match-path test/ForkE2E.t.sol -vv # the whole flow on a copy of Ink, each step from a YEW account
FOUNDRY_PROFILE=bench forge test -vv                         # Falcon-512 against hash-based accounts on a copy of Ink
```

The fork tests use Ink's public RPC (`https://rpc-gel.inkonchain.com`).

## The account

Each account holds the Merkle root of 1,024 Winternitz one-time keys (w = 16, 67 hash chains, keccak-256, a tree 10 levels high). A batch of 1 to 10 calls runs only with a signature from one of those keys, over:

```
keccak256(abi.encode(keccak256("YEW account batch v1"), chainid, account, epoch, key, nonce, deadline, gas, callsHash))
callsHash = keccak256(abi.encode(to, value, keccak256(data)) of each call, joined)
```

- Keys go forward only. A batch that runs spends its key and nonce and logs `Executed`.
- A batch that fails fails its whole transaction: nothing moves and nothing is spent, so a courier cannot burn a key.
- A batch past its deadline, or with a nonce that was already used, is skipped: its key counts as spent, the nonce stays, `Skipped` is logged. A nonce from the future is refused.
- Before running, the account checks that the batch will get the gas it was signed with (the 63/64 rule plus a reserve).
- Key 1,023 can only install the next root, directly. The zero root and the current root are refused.
- No reentry while a batch runs. Failure reasons are cut to 256 bytes.
- No owner, admin, upgrade, pause or recovery path. Whoever sends the transaction only pays for it.

The account does not accept ERC-721 or ERC-1155 safe transfers (no receiver hooks). ETH and ERC-20 tokens arrive normally.

## Launchpad

- `YewToken`: 1,000,000,000 supply, 18 decimals, minted once to the launchpad. No owner, no mint, no pause.
- 800,000,000 sell on the curve `(V_eth + e) · (V_tok − s) = V_eth · V_tok`, with `V_eth` set at deployment (3 ETH in `Deploy.s.sol`) and `V_tok = 800M² / 600M`, so the curve ends exactly at the price of its pool. With 3 ETH the curve raises 9 ETH.
- 1% of the ETH in each trade, charged once: half to the creator, half to the treasury, both pulled with `withdraw`. The treasury address is fixed at deployment; `Deploy.s.sol` sets it to a YEW account.
- Every trade has a minimum out and a deadline. The launch and the creator's first buy are one transaction.
- The last buy fills only what is left and refunds the rest of its ETH, then graduates the token in the same transaction: the 9 ETH and the other 200,000,000 tokens open its DEX pool at the curve's last price, and those pool shares belong to no address.

## DEX

- Pools of ETH and one token. 0.3% of each swap stays in the pool. No protocol fee, no owner.
- The first deposit mints √(ETH × tokens) shares and locks 1,000 of them forever.
- Reserves are counted by the contract, so ETH or tokens sent to it directly change nothing. Tokens are credited by what actually arrives.
- A launchpad token's pool is reserved for the launchpad until graduation: nobody can open it first or set its price.

## Why hash-based accounts

Measured on a copy of Ink before writing the account (whole-transaction gas for a 0.01 ETH payment):

| Account | Signature | Gas |
|---|---|---|
| Falcon-512 account (`bench/talon`) | 666 B | 2,052,644 (1,891,952 for the signature check alone) |
| Winternitz keys under a Merkle root (`bench/notch`) | 2,464 B | 284,764 |
| YEW (that design, rebuilt with the rules above), block 64,507,141 | 2,464 B | 238,805; a token transfer 200,215 |

Hash-based keys are about 8.6 times cheaper here and rest on keccak-256 alone. The cost is state: a one-time key must never sign twice, which the account enforces on chain.

## The flow on a copy of Ink

`test/ForkE2E.t.sol`, block 64,507,130, every step signed by a YEW account:

| Step | Gas |
|---|---|
| Open an account, launch a token, buy 0.1 ETH | 1,924,078 |
| Open an account, buy 1 ETH | 1,345,363 |
| Approve and sell | 263,339 |
| A buy past its price limit (the transaction fails, nothing is spent) | 206,649 |
| The last buy: partial fill, refund, graduation | 453,489 |
| DEX buy | 214,684 |
| Approve and DEX sell | 253,541 |
| Approve and add liquidity | 267,339 |
| Remove liquidity | 228,372 |
| Collect creator fees | 196,065 |
| Send ETH out | 210,154 |

All eleven cost 1,865,154,007,158 wei together at that block's base fee, L1 data fee included.

## Review

A separate reviewer attacked the contracts for about half an hour on 23 December 2026 and proved three problems, all in `YewAccount`. None let anyone forge a signature or take funds. Each is fixed and has a regression test in `test/review/`:

1. **Medium.** A courier could carry a batch from inside a launchpad or DEX call it had entered, make the batch fail on the reentrancy guard, and so burn its key and nonce. Now a failing batch fails its whole transaction.
2. **Low.** A last-key rotation signed with too little gas could never land. Now the last key installs the next root directly.
3. **Low.** Long revert data let a signer make the relay pay about 800,000 gas per try. Now reasons are cut to 256 bytes and nothing is logged on failure.

Also from the review: no rotation onto the current root, and `page()` cannot overflow. Left as documented limits: a token that blocks its own transfers can block withdrawals from its own pool (launchpad tokens cannot), and accounts have no NFT receiver hooks.

## Deploying

From the repository root:

```bash
node scripts/keys.cjs              # new deployer, relayer and treasury keys in ~/.yew/keys.json; prints addresses only
node scripts/deploy.cjs            # dry run on Ink: addresses, gas, L1 fees and the ETH the deployer needs
node scripts/deploy.cjs --broadcast
```

The deployer must not have sent a transaction before, so the addresses come out as predicted. The deploy script checks that the treasury's keys still come out of its secret the way the wallet makes them, then writes `deployments/ink.json`.
