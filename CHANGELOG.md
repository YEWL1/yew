# Changelog

Versions follow [Semantic Versioning](https://semver.org).

## 0.2.0, 24 December 2026 (UTC)

The project moves from planning a chain of its own to contracts on Ink.

### Added

- **Live on Ink.** The account factory, the launchpad and the DEX, at the addresses in the README.
- **YEW accounts.** A contract account on Ink that moves funds only on a Winternitz one-time signature (keccak-256, 1,024 keys under a Merkle root), opened by a CREATE2 factory with its first batch. No ECDSA owner.
- **Launchpad.** Fixed-supply tokens with no owner, an ETH bonding curve, slippage limits and deadlines, a partial fill with refund on the last buy, pull-based creator and treasury fees, and graduation into a locked DEX pool.
- **DEX.** x·y = k pools of ETH against one token, LP shares with 1,000 locked on the first deposit, slippage limits and deadlines.
- **Relay.** Carries signed batches to Ink and pays their gas, after checking they will run; hourly and daily limits.
- **Wallet, launchpad and DEX pages** that read and trade against the contracts, and say plainly that they are not deployed yet until they are.
- **Tests.** Unit, fuzz, invariant and review regression tests for the contracts, batches signed by the browser code run in the contracts, an end-to-end test on a copy of Ink, and Node tests for the wallet, the relay and the server.
- **Deploy script** with a dry run on Ink, and a key script that writes keys outside the repository.

### Changed

- The front page, docs, whitepaper and README describe post-quantum accounts, the launchpad and the DEX on Ink.
- `yew.js` keeps ML-DSA signing and checking for apps, and drops the calls to a YEW node.
- The scanner recognises YEW accounts.

### Removed from the site

- The explorer, faucet, node, validators, RPC, points, forge, vault, Lifeboat and migration pages are out of the navigation and redirect to the pages that replaced them. Their files stay in `client/`.

## 0.1.0, not released yet

### Added

- **Wallet keys.** ML-DSA-44 keys made in the browser, `yew1` addresses, seed backup and restore.
- **Signature lab.** Sign any text, change a letter or one byte, and see whether the signature still holds. ML-DSA-44 and ML-DSA-65.
- **Scanner.** Whether the public key behind a Bitcoin, Ethereum, Ink or Solana address is already visible.
- **$YEW on Ink.** The token is on Ink, chain id 57073. The scanner looks addresses up there, and the Lifeboat and migration pages read $YEW balances from it.
- **SDK.** One file that makes wallets, signs and checks signatures.
- **Docs and whitepaper.**
- **Pages for the chain:** explorer, launchpad, DEX, vaults, validators, Lifeboat, forge, points, migration and RPC.

### Missing

- **The node.** Until there is one, the chain pages have nothing to show.
