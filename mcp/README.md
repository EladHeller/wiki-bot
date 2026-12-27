# Private Wikipedia MCP

This is an independent, on-demand deployment in the existing repository. It never loads
the bot's cookies, user/password, write credentials or run-history context.
The existing BaseWikiApi assumes a bot login and exposes writes; the MCP client
instead makes anonymous public requests and sends owner OAuth credentials only
for the explicit notification/watchlist query methods. The small stateless HTTP
transport uses Node APIs and the Lambda-provided AWS SDK for SSM, with no additional
production packages or lockfile changes.

## Deployment

No resources are created by normal wiki-bot deployments. Before deploying, check
the account's remaining Lambda, Cognito, API Gateway, CloudWatch and KMS usage.
There is no idle compute, paid secret, NAT, database, provisioned concurrency,
custom domain or new S3 artifact storage. CloudFormation receives the bundled
handler inline. API Gateway bills per request; Lambda bills for invocation/time;
Cognito Essentials bills above its shared MAU allowance; logs are retained for seven
days. SSM uses Standard throughput and the AWS-managed aws/ssm key.
Unauthorized requests may still incur HTTP API request charges. Two concurrent
Lambda invocations and API route throttling limit compute, not the total bill.
For illustration, 1,000 calls/month at 256 MB and two seconds each are 500 GB-s;
in us-east-1 the compute, request and HTTP API request charges together are
about $0.01/month before free allowances, excluding logs and data transfer.
No resources should be deployed until the account allowance has been checked.

1. In Wikimedia Meta, register Client credentials on the owner account
   (not the bot account). Grant read notifications and watchlist only, not editing or
   marking notifications. Save the credentials via the **AWS Systems Manager
   Parameter Store console** in the deployment region. Create
   `/wiki-bot/mcp/wikimedia-oauth` as a **Standard SecureString**, using the
   default AWS-managed KMS key, with a JSON value
   `{"clientId":"...","clientSecret":"..."}`. Do not paste secrets in chat,
   GitHub Actions, logs, Git or shell history.
2. Configure the production environment secrets `WIKI_MCP_COGNITO_USERNAME`
   (chosen private login) and `WIKI_MCP_WIKIMEDIA_USERNAME` (the exact Wikimedia
   account name). They are passed as deployment parameters and never hardcoded.
   The contact URL is derived from the repository context. Run the manual
   `Deploy Wikipedia MCP` workflow on master with a unique Cognito domain prefix.
   Leave `chatgpt_callback` empty on the initial deployment to use the template's
   bootstrap default, and on subsequent deployments to preserve the current stack
   value. Supply the exact redirect URI only when intentionally changing it.
   The production deployment role must be authorized for the
   resources in this stack; if it is not, have an administrator deploy the
   rendered template from a trusted checkout instead (do not expand the normal
   bot role automatically).
3. In the created Cognito user pool, create only the user configured in
   `WIKI_MCP_COGNITO_USERNAME` via the console (no public sign-up). Complete first login and set up MFA if desired.
4. Add a private custom MCP server in ChatGPT with the stack output `McpUrl`.
   Use **OAuth** (not Mixed/no-auth), the output `OAuthClientId` as the predefined
   public client ID, no client secret, and the output `OAuthScope` if requested.
   The dedicated app client uses authorization code + PKCE, not client credentials.
   If ChatGPT displays a callback-ID-specific redirect URI, rerun the workflow
   with that exact URL as `chatgpt_callback` before linking. Do not update the stack
   or the Cognito client directly. Never use a Wikimedia access token to
   authenticate to the MCP server.
5. Link Cognito. Verify OAuth discovery and authorization in the client;
   Cognito issues a resource-bound access token for the MCP URL, and both
   API Gateway and the handler reject missing audience, wrong client or owner,
   missing scope and ID tokens.
6. Test the actual MCP client with `get_page`, `get_notifications` and
   `get_watchlist`. The Wikimedia calls assert the account is the owner and
   never mark notifications read/seen. Check that anonymous calls to /mcp fail.
   If the OAuth client cannot negotiate resource binding or discovery, stop and
   fix its configuration; do not loosen authorization.

No private credentials, app OAuth tokens, tool arguments or responses are logged.
The only unauthenticated routes return public OAuth resource metadata.
The owner can revoke the Wikimedia app grant and disable or delete the Cognito user.

## Development

```sh
node --test mcp/test/*.node-check.mjs
node mcp/build.mjs
```

The MCP protocol supports stateless JSON responses, no SSE streams or sessions.
Query tools return raw API data with continuation; send the same inputs and
the returned continuation on the next call. Unknown parameters, arbitrary URLs,
writes and arbitrary private API calls are not supported. Results are bounded.
The tool list requires OAuth; no private information is returned by discovery.
