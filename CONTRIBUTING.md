# Contributing

Thanks for looking. The site is plain HTML, CSS and JavaScript with no build step and no dependencies.

```bash
npm start              # http://localhost:8386
npm test
npm run test:browser   # needs Chrome or Chromium
```

Node.js 24 or newer.

## Making a change

1. Keep it small, and add a test that fails without it.
2. Run the test commands: `npm test`, `npm run test:browser`, and `npm run test:contracts` if you touched `contracts/`.
3. Open a pull request and say what you ran.

Words on the pages have to be true of the code in this repository. Until the contracts are deployed, say so wherever it matters. Numbers need a source: a test, a measurement or a published document.

Security problems go through [private reporting](SECURITY.md), not pull requests.
