#!/bin/sh
export LAMBDA_TASK_ROOT=/app
export _HANDLER="$1"
exec /usr/local/bin/node /app/node_modules/aws-lambda-ric/index.mjs
