---
name: wiki-bot-dependencies
description: Validates production dependency changes for wiki-bot Lambda compatibility. Use when editing package.json, upgrading npm packages, or adding production dependencies, especially jsdom.
---

# wiki-bot dependencies

## Lambda constraint

Production code runs on **AWS Lambda Node.js 26** (`nodejs26.x`). Dependencies must work in that runtime, not only on the dev machine.

## jsdom (known regression)

- `jsdom@28+` is CommonJS but require()s ESM-only dependencies, and Lambda disables require(esm), so it fails there with `ERR_REQUIRE_ESM`
- `build/build.sh` therefore bundles jsdom into a single CommonJS file (`build/bundle-jsdom.sh`, esbuild) inside the deployment ZIP; keep that step when upgrading jsdom, and check the sync XHR worker copy still works

## Required validation

After any change:

```bash
npm run test:ci
```
