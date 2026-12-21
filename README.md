# YEW

<!-- links -->
[yewl1.net](https://yewl1.net) · [Docs](https://yewl1.net/docs) · [X](https://x.com/YEWChain)
<!-- /links -->

A quantum-resistant layer 1 in development. Accounts sign with ML-DSA-44 and validators with ML-DSA-65 (NIST FIPS 204), and every hash is SHA3-256. $YEW, the project's token, is on Ink, an Ethereum layer 2 (chain id 57073).

This repository holds the website, the browser wallet, the signature lab, the address scanner and the SDK. **It does not hold a YEW node.** Nothing here makes blocks, keeps balances or answers the API that the chain pages call, so those pages open and say that no node is answering.

## Run it

```bash
npm start              # http://localhost:8386
npm test               # keys, signatures, SDK, pages, scripts
npm run test:browser   # the same pages in headless Chrome
```

Node.js 24 or newer. There is nothing to install.

## What the tests check

- **The signatures follow the standard.** 68 of NIST's official ML-DSA test vectors run every time: 50 for key generation, 8 for signing and 10 for checking, among them signatures that have to be refused.
- **Two implementations agree.** What the browser library signs, Node's built-in ML-DSA accepts, and the other way round.
- **The wallet keeps its secret.** The seed never shows up in anything that is sent, and a wallet comes back from its seed unchanged.
- **The site holds together.** Every link leads somewhere, no page asks a service that is not on the list, and nothing outside `client/` can be read.
- **In Chrome:** every page at 1440, 768 and 375 pixels with no errors, plus the wallet, the lab, the SDK and the printed whitepaper, all used with real clicks.

There are no chain tests, because there is no chain in this repository.

## What works today

| Where | What it does |
|---|---|
| `/wallet` | Makes an ML-DSA-44 key in the browser, shows its `yew1` address, backs up and restores the seed |
| `/lab` | Signs any text with ML-DSA-44 or ML-DSA-65, then lets you change a letter or a byte and watch the check fail |
| `/scan` | Looks an address up on Bitcoin, Ethereum, Ink or Solana and says whether its public key is already visible |
| `/docs`, `/whitepaper` | How YEW is designed, what it costs and what it does not solve |
| `/yew.js` | The SDK: makes wallets, signs and checks signatures. Sending needs a node |

## What needs a node

`/explorer`, `/launchpad`, `/dex`, `/vault`, `/node`, `/validators`, `/rpc`, `/lifeboat`, `/points`, `/forge`, the faucet, sending, and the live numbers on the front page. These pages are laid out and wired to the API listed at `/docs#api`, but they have never been run against a chain.

## Launch values

The token address is not set yet. One command fills the launch values in everywhere, and an empty value takes them out again:

```bash
node scripts/configure.cjs --domain example.org --x handle --repo owner/name --ca 0x0000000000000000000000000000000000000000
```

`node scripts/rename.cjs NAME` gives the project another name: addresses, coin, files and all.

## Files

- `client/` is the site: one HTML file per page, with shared `yew.css`, `common.js` and `keys.js`. No build step.
- `client/vendor/pq.js` is the signing library, noble post-quantum 0.2.1. `entry.mjs` next to it has the command that rebuilds it byte for byte.
- `client/yew-node.js` is the script a validator would run. It needs a node to talk to.
- `server/site.js` serves `client/` and nothing else. Any static host can do the same.
- `server/evm.js` checks Ink wallet signatures and reads token balances. It is tested and waiting for a node to use it.
- `scripts/` sets the launch values and the name. `test/` holds the tests.

## Security

None of this code has had an outside audit, and neither has the signing library. See [SECURITY.md](SECURITY.md) for how to report a problem.

## Licence

[MIT](LICENSE). Third-party notices are in [NOTICE](NOTICE).
