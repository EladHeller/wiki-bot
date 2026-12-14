# US market value migration

The data template keeps its existing ticker keys and the shared `timestamp` key for compatibility.
Each ticker now also supports `/date`, `/close` and `/close-date`. The wrapper exposes these as
`field=date`, `field=close` and `field=close-date`. The default still displays market capitalization.

The migration seeds per-ticker market-cap dates from the existing shared date, installs the compatible
wrapper, and rewrites paired date calls in articles to use the stock's ID. It leaves existing close
prices and dates intact. The bot fills in a closing price only when it can associate the regular-session
price with a trading date. For reliable bulk snapshots taken after the verified US session,
the bot can update the market cap while retrieving each security's closing quote in parallel
with Google Finance. A failed lookup preserves the preceding values and dates.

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
