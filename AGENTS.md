# wiki-bot

Hebrew Wikipedia/Wikidata bot on AWS Lambda (`nodejs26.x`). Read `package.json`, `tsconfig.json`, and `.eslintrc.yml` for stack, layout, and lint rules.

## Pull requests

- Open pull requests as ready for review.
- Obtain explicit approval from the repository owner in the active conversation before merging any pull request. Approval applies to the specific pull request and the head commit being merged. If the head changes, ask again.
- Apply the same approval requirement before enabling auto-merge, entering a merge queue, or landing a pull request's changes by direct push.
- State the pull request number and the head commit when requesting approval. Verify the head commit when executing the merge.

## Style (team preference, not in linter)

- No comments or JSDoc unless truly necessary
- Prefer functional style (map/filter/reduce over imperative loops)
- Hebrew only in user-facing messages; not in logs or docs
- Production: `console` for informational messages only; errors and warnings via `logger`
- All new logic needs unit tests; aim for 100% coverage and never reduce coverage on existing tests
- Avoid personal names and account identifiers in skills, docs, tests and source. Use role descriptions, configuration variables and non-personal test fixtures wherever possible.

## AWS costs

- Change infrastructure and configuration through repository code and its existing CI/CD workflows. Never make direct production changes when they can be made through code, even to resolve an incident or configuration error.
- When asking the user to reconnect the AWS account, explain which AWS operation requires it and why before or alongside the request.
- Verify pricing, idle and peak usage, and the account's remaining Free Tier before introducing AWS resources. State the expected cost and what may incur charges.

## Reading Wikipedia

- To check whether pages or dated templates exist, pass their exact titles to `IWikiApi.info` and use the `missing` flag.
- To extract usernames from user-page links or `{{א}}` in wikitext, read with `IWikiApi.articleContent` and reuse `parseMembers` from `bot/maintenance/inactiveKnowledgeExperts/memberships.ts`. Use rendered HTML only when the feature needs rendered output.

## When to load skills

- `wiki-bot-dependencies`: changing `package.json` or production dependencies
- `wiki-bot-editing`: wiki markup, templates, MediaWiki/Wikidata API behavior
- `wiki-bot-mcp`: reading Wikipedia/Wikidata through the private MCP tools or configuring the owner connection
