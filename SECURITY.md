# Security

YEW is in development. The code has not had an outside audit, and neither has the signing library it bundles (noble post-quantum 0.2.1).

## Reporting a problem

Please report privately: open the **Security** tab of this repository on GitHub and choose **Report a vulnerability**. Say how to reproduce it and what you saw. Do not open a public issue for anything on the list below.

## What matters most

- A seed or secret key leaving the browser, or being readable by another site
- A signature that checks out when it should not, or fails when it should pass
- An address that does not match its public key
- A page running text that came from somebody else, such as a token name, as code
- `server/evm.js` accepting a wallet signature from the wrong address
- `server/site.js` serving a file from outside `client/`

## How keys are kept

The wallet is one 32-byte seed in this browser's local storage. The secret key is worked out from it on the page and never sent. Anyone who can read the browser's storage can read the seed, so treat the device as part of the wallet. The site's content security policy limits where a page may send data.

## Supported versions

The `main` branch.
