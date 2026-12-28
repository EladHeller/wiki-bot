import {
  createMarketCapChartsDeps,
  runMarketCapCharts,
} from '../../marketCapCharts';
import { EDIT_INTERVAL_MS } from '../../marketCapCharts/core';
import shabathProtectorDecorator from '../../decorators/shabathProtector';
import { IWikiApi } from '../../wiki/WikiApi';

async function seedMarketCapCharts(api: IWikiApi) {
  const deps = createMarketCapChartsDeps(api);
  const chunkCount = 6;
  for (let chunkIndex = 0; chunkIndex < chunkCount; chunkIndex += 1) {
    const result = await runMarketCapCharts(deps, { apply: true, chunkIndex, chunkCount });
    if (result.skippedForShabbat) {
      return;
    }
    if (result.outcomes.some(({ status }) => status === 'failed' || status === 'deferred')) {
      throw new Error(`Market-cap seed incomplete in partition ${chunkIndex + 1}/${chunkCount}; rerun to recover`);
    }
    console.log(`Seeded market-cap charts partition ${chunkIndex + 1}/${chunkCount}`);
    if (result.edits > 0 && chunkIndex < chunkCount - 1) {
      await deps.sleepMs(EDIT_INTERVAL_MS);
    }
  }
}

export default shabathProtectorDecorator(seedMarketCapCharts);
