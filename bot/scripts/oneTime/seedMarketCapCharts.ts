import {
  createMarketCapChartsDeps,
  runMarketCapCharts,
} from '../../marketCapCharts';
import shabathProtectorDecorator from '../../decorators/shabathProtector';
import { IWikiApi } from '../../wiki/WikiApi';

// One-time initial creation of the Commons market-cap chart pages, run locally
// by Elad from bot/experiments/index.ts after Commons approves the bot task.
// At one edit per 5 seconds, creating about 568 pages takes about 47 minutes.
// Safe to re-run: existing pages are updated only when their data changes.
async function seedMarketCapCharts(api: IWikiApi) {
  const deps = createMarketCapChartsDeps(api);
  const chunkSize = 50;
  let offset = 0;
  let eligible = Number.POSITIVE_INFINITY;
  while (offset < eligible) {
    const result = await runMarketCapCharts(deps, {
      apply: true,
      offset,
      limit: chunkSize,
    });
    eligible = result.eligible;
    offset += chunkSize;
    console.log(`Seeded market-cap charts up to company ${Math.min(offset, eligible)}/${eligible}`);
  }
}

export default shabathProtectorDecorator(seedMarketCapCharts);
