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

Mappings are derived from the template wikitext, not from documentation lists, which lag behind
the code:

- Explicit `-ויקינתונים`, `-ויקינתונים-מרובה`, `-ויקינתונים-פשוט` and `-ויקינתונים-גובר`
  invocation parameters and the `{{{param|{{#property:P}}}}` fallback pattern.
- For טווח זמנים, the user parameter and its list of properties come from the same invocation.
  The unit defaults to P580 and P582 for the start and end dates when no properties are specified.
- The generic infobox base profile: P18 to תמונה when automatic fetching is enabled and no
  explicit image property is configured,
  P1705/P1476/P1559 to שם בשפת המקור (unless a custom title or subtemplate is used), and P625 to
  קואורדינטות.
- The personality profile for תבנית מידע/אישיות, including P2031 and P2032 for the activity dates.
- P856 to אתר אינטרנט for תבנית מידע/אתר.

Image slots (תמונה ימין/שמאל) resolve to the referenced user parameter, such as סמל or דגל, and
row labels resolve to parameter names through תווית-מידעN/מידע-פרמטריN pairs. Parameter aliases
are converted to their canonical TemplateData names before comparing or proposing mappings.

## Classification

The report separates safe additions from cases that need a human decision:

- Conditional mappings fetched only when the parameter is `+` (for example עיסוק and מעסיק in the
  personality profile, or `-ויקינתונים-מפורש`) are not proposed as additions, because a wizard
  placeholder would imply fetching when empty.
- Properties that feed multiple parameters, such as P26 and P451 for בן זוג/בת זוג, are reported
  as ambiguous, including when an existing mapping uses one of the targets.
- Conflicts with existing `maps`, and target parameters missing from TemplateData, are reported.
- Existing `maps` entries that cannot be derived are never proposed for deletion; they may come
  from other modules or manual edits.

## Running

This is report-only: no template is ever edited. Invoke the Lambda with `{}` to create or update
the report at ויקיפדיה:בוט/רענון maps ב-TemplateData, or with `{"dryRun":true}` to return the
report without editing Wikipedia. The monthly schedule on the 15th at 08:00 UTC is disabled until
the report is reviewed.

Preview locally after `npm ci` with `USER_NAME` and `PASSWORD` set:

```sh
npm run build
BASE_URL=https://he.wikipedia.org BOT_NAME=Sapper-bot node --input-type=module -e \
  'import { main } from "./dist/maintenance/templateDataMaps/index.js"; const { report } = await main({ dryRun: true }); console.log(report);'
```

Automatic additive edits are a possible future phase, after the monthly reports are trusted.
Deletions stay manual in every phase.
