import { parseArgs } from 'node:util';
import WikiApi from '../wiki/WikiApi';
import { withRun } from '../runHistory/identity';

process.env.NODE_ENV = 'development';

async function main() {
  const { values } = parseArgs({
    options: { 'run-id': { type: 'string' } },
    allowPositionals: true,
    strict: false,
  });
  await withRun(values['run-id'], async (runId) => {
    console.log(`Wiki run ID: ${runId}`);
    const api = WikiApi();
    await api.login();
  });
}

await main();
