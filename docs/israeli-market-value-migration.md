# Israeli market value migration

The first parameter is the company's Maya ID. The optional second parameter retrieves that company's date:

```wikitext
{{שווי שוק חברה בורסאית|604}}
{{שווי שוק חברה בורסאית|604|תאריך}}
```

Deploy the updated bot and run it successfully before migrating the wrapper and articles, so the
first update populates actual company dates rather than copying the old shared date.
Run the one-time migration using the regular bot credentials, from `main(api)` in `bot/experiments/index.ts`:

```ts
import migrateIsraeliMarketValues from '../scripts/oneTime/migrateIsraeliMarketValues';

async function main(api: IWikiApi) {
  await migrateIsraeliMarketValues(api);
}
```

Run `npm run dev`. The migration applies edits in data, wrapper, article order with revision checks,
and reports missing company data or ambiguous/unpaired date calls. Review those reports manually.
The existing shared date is used only to seed missing company dates during migration; it represents
the previously published date, not independently verified company dates. The scheduled bot uses the
actual Maya securities validity date for each company. The old named ID and shared timestamp calls
continue to work; the shared timestamp advances only if all published company dates agree.
