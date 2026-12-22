# TemplateData maps report

Maintenance report that derives Wikidata property-to-parameter mappings for infobox templates and
diffs them against each template's TemplateData `maps`. It exists so the template wizard can show
fetched Wikidata values as placeholders for every field a template actually fetches.

## Scope

The union of קטגוריה:תבניות מידע שמשתמשות בוויקינתונים and a complementary
`insource:"#invoke:תבנית מידע"` search in the template namespace, deduplicated and excluding
documentation and sandbox subpages. The category alone misses templates that fetch only through a
base module without explicit `-ויקינתונים` parameters. Templates without TemplateData are listed
in the report, not created.

## Derivation

Each run reads the template wikitext, discovers its literal #invoke calls, and follows literal
require and mw.loadData references to Lua modules. The bot parses each discovered source as
syntax and derives mappings through the recognized calls and argument bindings. Module source
is never executed by the bot.

- Explicit `-ויקינתונים`, `-ויקינתונים-מרובה`, `-ויקינתונים-פשוט` and `-ויקינתונים-גובר`
  invocation parameters and the `{{{param|{{#property:P}}}}` fallback come from template wikitext.
  Information rows using the Wikidata fallback templates can also bind the override parameter.
- The generic infobox, personality, and official website profiles come from their Lua source.
  This includes the image fallback, native-name priority, life events, and activity dates.
- For טווח זמנים, explicitly configured properties and target fields come from the same
  invocation. The defaults come from the Lua module.
- For טבלת ניווט, the Lua associates each positional argument with a property default.
  The invocation may override those defaults. When a series argument is present, the preceding
  and following values are qualifiers of the series statement and are excluded from direct maps.

Image slots use only the unmodified `-ויקינתונים` argument; other modifiers are only supported
for regular rows. Unsupported image property declarations remain in the report.
Image slots and row labels resolve to the referenced user parameter where possible. Parameter
aliases are converted to their canonical TemplateData names before comparing or proposing mappings.
A missing or unparsable core module aborts report generation. Optional modules whose source
could not be analyzed appear in the report. The scan follows named imports, so a module name
computed at runtime may require manual investigation.

## Classification

The report separates safe additions from cases that need a human decision:

- Conditional mappings fetched only when the parameter is `+` (for example עיסוק and מעסיק in the
  personality profile, or `-ויקינתונים-מפורש`) are not proposed as additions, because a wizard
  placeholder would imply fetching when empty. Field-specific guards on the Lua helper's fetch-disable
  argument are also conditional (for example, the religious-leader guard on P140).
  Navigation inside a conditional parser-function
  branch is likewise reported as conditional.
- Properties that feed multiple parameters, such as P26 and P451 for בן זוג/בת זוג, are reported
  as ambiguous, including when an existing mapping uses one of the targets.
- Conflicts with existing `maps`, and target parameters missing from TemplateData, are reported.
- A recognized property read with no known field appears as an unassigned property, accompanied by
  the module or template source. This includes templates without TemplateData. A read can be
  conditional or used for a check, so these observations do not imply a proposed map.
- Existing `maps` entries that cannot be derived are never proposed for deletion; they may come
  from other modules or manual edits.

## Running

The bot adds only safe, previously absent mappings, by editing the single existing inline
TemplateData block in the template's source. It verifies the source still matches the analyzed
version, parameter names, aliases and raw Wikidata maps agree with the API, and the target
parameters exist. It preserves other source text and uses the current base revision for edits.
Missing or indirect TemplateData,
changed pages, malformed data, and failed or deferred edits remain in the report with reasons.
All other classifications are report-only; existing maps are never overwritten or deleted.

Invoke the Lambda with `{}` to apply safe additions and create or update
the report at ויקיפדיה:בוט/רענון maps ב-TemplateData, or with `{"dryRun":true}` to return the
report without editing Wikipedia. The monthly schedule on the 15th at 08:00 UTC is disabled until
the report is reviewed.

Preview locally after `npm ci` with `USER_NAME` and `PASSWORD` set:

```sh
npm run build
BASE_URL=https://he.wikipedia.org BOT_NAME=Sapper-bot node --input-type=module -e \
  'import { main } from "./dist/maintenance/templateDataMaps/index.js"; const { report } = await main({ dryRun: true }); console.log(report);'
```

Deletions and changes to existing mappings stay manual.
