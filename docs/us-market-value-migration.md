# US market value migration

Use the ticker as the first parameter. Add `תאריך` as the second parameter to retrieve that ticker's market-cap date.

```wikitext
{{שווי שוק חברה בורסאית (ארצות הברית)|AAPL}}
{{שווי שוק חברה בורסאית (ארצות הברית)|AAPL|תאריך}}
```

The migration seeds missing per-ticker dates from the existing shared date, installs the wrapper,
then converts article transclusions to the positional syntax. The wrapper accepts the old named syntax
for any transclusions still awaiting migration. The data template stores market caps and their dates,
and the bot preserves the preceding values and dates when a lookup fails.

## Running the migration

The migration is a one-time function in `bot/scripts/oneTime/migrateUsMarketValues.ts`. Call it
from `main` in `bot/experiments/index.ts` and run `npm run dev` with the normal Wikipedia bot
credentials configured in `.env`:

```ts
import migrateUsMarketValues from '../scripts/oneTime/migrateUsMarketValues';

async function main(api: IWikiApi) {
  await migrateUsMarketValues(api);
}
```

It applies the migration in data, wrapper, article order and prints a summary, including unpaired
or ambiguous date calls. Each edit uses its base revision, so an edit conflict stops the run.
Rerunning skips changes that already landed. Confirm that the data supplier's terms cover
publication on Wikipedia before enabling the bot.

The Lambda uses the existing Playwright image. The CloudFormation update replaces the ZIP function
with `US-stocks-browser-function` and keeps the existing scheduler disabled. The scheduled time is
06:45 UTC, after the StocksScores nightly feed usually finishes and after the Tokyo regular session.
