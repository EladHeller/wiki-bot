import { parseArgs } from 'node:util';
import { botNames } from '../runHistory/botNames';
import WikiApi, { IWikiApi } from '../wiki/WikiApi';
import { withRun } from '../runHistory/identity';

const bot = {
  botId: 'local-run',
  botName: botNames.localRun.he,
};

// eslint-disable-next-line no-empty-function, no-unused-vars, @typescript-eslint/no-unused-vars
async function main(api: IWikiApi) {
}

process.env.NODE_ENV = 'development';

const { values } = parseArgs({
  options: { 'run-id': { type: 'string' } },
  allowPositionals: true,
  strict: false,
});

await withRun(values['run-id'], async (runId) => {
  console.log(`Wiki run ID: ${runId}`);
  const api = WikiApi();
  await api.login();
  await main(api);
}, bot);
