#!/bin/sh
set -eu
sh build/build.sh "$@"
cp scripts/smoke-test.mjs dist/smoke-test.mjs
zip -q dist.zip dist/smoke-test.mjs build/t01.cf.yaml build/t02.cf.yaml
mv dist.zip lambda-smoke.zip
