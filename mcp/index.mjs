import { createWikiClient } from './wiki.mjs';
import { createHandler } from './server.mjs';

async function loadCredentials() {
  const { SSMClient, GetParameterCommand } = await import('@aws-sdk/client-ssm');
  const client = new SSMClient({});
  const { Parameter } = await client.send(new GetParameterCommand({
    Name: process.env.WIKI_CREDENTIALS_PARAMETER,
    WithDecryption: true,
  }));
  return JSON.parse(Parameter.Value);
}

const api = createWikiClient({
  fetcher: fetch,
  loadCredentials,
  now: Date.now,
  owner: process.env.WIKI_OWNER_USERNAME,
  userAgent: process.env.WIKI_USER_AGENT,
});
export const handler = createHandler(api, {
  resource: process.env.MCP_RESOURCE,
  issuer: process.env.MCP_ISSUER,
  scope: process.env.MCP_SCOPE,
  clientId: process.env.MCP_CLIENT_ID,
  owner: process.env.MCP_OWNER,
});
