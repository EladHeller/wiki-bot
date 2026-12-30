#!/bin/sh
set -eu
npm run build
node build/prepare-docker.mjs --all-handlers
docker buildx build --platform=linux/arm64 --provenance=false --load -t wiki-bot-playwright build/.docker-context
