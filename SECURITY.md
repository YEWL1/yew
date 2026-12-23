# Security

YEW is in development and its contracts are not deployed yet. None of the code has had an outside audit: not the contracts, not the browser wallet, and not the ML-DSA library the lab bundles (noble post-quantum 0.2.1). A separate reviewer's findings and their fixes are listed in [contracts/README.md](contracts/README.md#review).

## Reporting a problem

Please report privately: open the **Security** tab of this repository on GitHub and choose **Report a vulnerability**. Say how to reproduce it and what you saw. Do not open a public issue for anything on the list below.

## What matters most

- A batch that runs in a YEW account without a valid one-time signature, or with a signature made for other calls, another account, chain, nonce, deadline or gas
- A one-time key the browser signs with twice, or a key or nonce spent by a batch that did not run
- Any way to take ETH or tokens out of the launchpad or the DEX other than the trades, withdrawals and liquidity removals the contracts offer
- A launchpad token's pool opened or priced by anyone but the launchpad, or a fee charged twice
- The relay paying for a batch that does nothing, or being made to spend past its limits
- A secret leaving the browser, or being readable by another site
- A page running text that came from somebody else, such as a token name, as code
- `server/site.js` serving a file from outside `client/`

## How keys are kept

A YEW account is one 32-byte secret in this browser's local storage, with the key set it makes. Keys are worked out from it on the page and never sent. Anyone who can read the browser's storage can read the secret, so treat the device as part of the account, and keep its backup offline. Only one copy of a secret should be in use at a time: the browser never signs twice with a one-time key, but two copies cannot see each other.

The relay's gas key is an ordinary secp256k1 key on the server. It can only pay for batches; the account contract ignores who sends them.

## Supported versions

The `main` branch.
