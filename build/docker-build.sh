#!/bin/sh
set -eu
TAG="$1"
DIGEST=$(node build/docker-image.mjs "$TAG")
if [ -n "$DIGEST" ] && [ "${FORCE_DOCKER:-false}" != true ]; then
  echo "Docker image already exists: $TAG" >&2
  printf '%s\n' "$DIGEST"
  exit 0
fi
REGISTRY="$AWS_ACCOUNT_ID.dkr.ecr.$AWS_REGION.amazonaws.com"
aws ecr get-login-password --region "$AWS_REGION" | docker login --username AWS --password-stdin "$REGISTRY" >&2
if [ "${FORCE_DOCKER:-false}" = true ]; then
  set -- --pull --no-cache
else
  set --
fi
docker buildx build --platform=linux/amd64 --provenance=false --push "$@" \
  -t "$REGISTRY/wiki-bot-playwright:$TAG" build/.docker-context >&2
DIGEST=$(node build/docker-image.mjs "$TAG")
[ -n "$DIGEST" ]
printf '%s\n' "$DIGEST"
