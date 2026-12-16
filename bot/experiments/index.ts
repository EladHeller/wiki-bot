import { parseArgs } from 'node:util';
import WikiApi, { IWikiApi } from '../wiki/WikiApi';
import { withRun } from '../runHistory/identity';
import fixMarketValueTickers from '../scripts/oneTime/fixMarketValueTickers';

async function main(api: IWikiApi, fixTickers: boolean, apply: boolean) {
  if (fixTickers) await fixMarketValueTickers(api, apply);
}

process.env.NODE_ENV = 'development';

const { values } = parseArgs({
  options: {
    'run-id': { type: 'string' },
    'fix-market-value-tickers': { type: 'boolean', default: false },
    apply: { type: 'boolean', default: false },
  },
  allowPositionals: true,
  strict: false,
});

await withRun(values['run-id'], async (runId) => {
  console.log(`Wiki run ID: ${runId}`);
  const api = WikiApi();
  await api.login();
  await main(api, values['fix-market-value-tickers'] === true, values.apply === true);
}, { botName: 'הרצה מקומית' });
