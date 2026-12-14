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

## Preview and apply

From the repository root, after installing dependencies:

```sh
node --import tsx bot/scripts/migrateUsMarketValues.ts > market-value-preview.jsonl
```

The preview reads Hebrew Wikipedia anonymously and prints the proposed revisions followed by a
summary, including unpaired or ambiguous date calls. Review the preview before publication.

With the normal Wikipedia bot credentials configured in `.env`, apply the migration in data,
wrapper, article order:

```sh
node --env-file=.env --import tsx bot/scripts/migrateUsMarketValues.ts --apply
```

The script uses the base revision for each edit. An edit conflict stops the run. Rerunning skips
changes that already landed. Confirm that the data supplier's terms cover publication on Wikipedia
before enabling the bot.

The Lambda uses the existing Playwright image. The CloudFormation update replaces the ZIP function
with `US-stocks-browser-function` and keeps the existing scheduler disabled. The scheduled time is
06:45 UTC, after the StocksScores nightly feed usually finishes and after the Tokyo regular session.
