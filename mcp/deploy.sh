#!/usr/bin/env bash
set -euo pipefail

if [[ -z "$COGNITO_OWNER" || -z "$WIKIMEDIA_OWNER" ]]; then
  echo "Configure both required owner username secrets before deployment." >&2
  exit 1
fi

parameters=(
  "CognitoDomainPrefix=$DOMAIN_PREFIX"
  "OwnerUsername=$COGNITO_OWNER"
  "WikimediaOwnerUsername=$WIKIMEDIA_OWNER"
  "WikimediaContactUrl=$CONTACT_URL"
)
if [[ -n "${CHATGPT_CALLBACK:-}" ]]; then
  parameters+=("ChatGPTCallback=$CHATGPT_CALLBACK")
fi

aws cloudformation validate-template --template-body file:///tmp/wiki-bot-mcp.yaml
aws cloudformation deploy --stack-name wiki-bot-mcp \
  --template-file /tmp/wiki-bot-mcp.yaml --capabilities CAPABILITY_IAM \
  --no-fail-on-empty-changeset --parameter-overrides "${parameters[@]}"
aws cloudformation describe-stacks --stack-name wiki-bot-mcp --query 'Stacks[0].Outputs'
