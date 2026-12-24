#!/bin/sh
# Bundle jsdom into a single CommonJS file inside dist/node_modules.
# jsdom is CommonJS but require()s ESM-only dependencies (parse5 8,
# @exodus/bytes, ...). Lambda disables require(esm), so loading jsdom
# there fails with ERR_REQUIRE_ESM. Bundling removes the runtime
# require() calls between packages.
set -eu

JSDOM_DIR=dist/node_modules/jsdom
WORKER=$(find "$JSDOM_DIR" -name 'xhr-sync-worker.js' | head -n 1)

./node_modules/.bin/esbuild "$JSDOM_DIR/lib/api.js" \
  --bundle \
  --platform=node \
  --format=cjs \
  --outfile=dist/node_modules/jsdom-bundle.cjs

# jsdom resolves the sync XHR worker relative to its own file at runtime.
cp "$WORKER" dist/node_modules/xhr-sync-worker.js

rm -rf "$JSDOM_DIR"
mkdir "$JSDOM_DIR"
mv dist/node_modules/jsdom-bundle.cjs "$JSDOM_DIR/index.cjs"
mv dist/node_modules/xhr-sync-worker.js "$JSDOM_DIR/xhr-sync-worker.js"
printf '{"name":"jsdom","main":"index.cjs","type":"commonjs"}\n' > "$JSDOM_DIR/package.json"
