# Changelog

Versions follow [Semantic Versioning](https://semver.org).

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
