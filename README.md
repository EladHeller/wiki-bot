[![CI](https://github.com/EladHeller/tradeBoot/actions/workflows/linter.yml/badge.svg?branch=develop)](https://github.com/EladHeller/tradeBoot/actions/workflows/linter.yml) [![CD](https://github.com/EladHeller/tradeBoot/actions/workflows/deploy.yml/badge.svg)](https://github.com/EladHeller/tradeBoot/actions/workflows/deploy.yml) [![CodeQL](https://github.com/EladHeller/wiki-bot/actions/workflows/github-code-scanning/codeql/badge.svg)](https://github.com/EladHeller/wiki-bot/actions/workflows/github-code-scanning/codeql)

## Wiki Bot
This bot operates in the AWS environment, and updates the Hebrew Wikipedia.

### Tasks
* Daily updates to market values of companies via [dedicated template](https://he.wikipedia.org/wiki/%D7%AA%D7%91%D7%A0%D7%99%D7%AA:%D7%A9%D7%95%D7%95%D7%99_%D7%A9%D7%95%D7%A7_%D7%97%D7%91%D7%A8%D7%94_%D7%91%D7%95%D7%A8%D7%A1%D7%90%D7%99%D7%AA). 
* Update yearly reports data.
* More tasks here - https://he.wikipedia.org/wiki/user:Sapper-bot

### JUDI domain report (POC)

The bot compares JUDI and its linked domain archives with the latest Hebrew Wikipedia `externallinks` and `page`
dumps. It matches hostnames and their subdomains, excludes public suffixes, and groups results by domain and article.
The report lists every matched article under its domain and ranks domains by article count. The scan uses no
persistent state and makes no requests to the listed domains.

Preview after `npm ci` with `USER_NAME` and `PASSWORD` set:

```sh
npm run build
BASE_URL=https://he.wikipedia.org BOT_NAME=Sapper-bot node --input-type=module -e \
  'import { main } from "./dist/maintenance/usurpedDomains/index.js"; const { report } = await main({ dryRun: true }); console.log(report);'
```

Invoke the Lambda with `{}` to create or update the report at `ויקיפדיה:בוט/קישורים חשודים`. Invoke it with
`{"dryRun":true}` to return the report without editing Wikipedia. The monthly schedule on the 15th at 08:00 UTC is
disabled for the POC.

### AWS Architecture

#### Scheduled Bots (e.g., Market Value, Kineret Level)
```mermaid
graph LR
    Cron[EventBridge Scheduler] --> LambdaRuntime[Lambda Runtime]
    LambdaRuntime --> WikiAPI[Wikipedia API]
    LambdaRuntime -. "On failure" .-> DLQ[SQS: wiki-bot-dlq]
    DLQ --> DLQLogger[GeneralDlqProcessorFunction]
    
    subgraph LambdaGroup["AWS Lambda Functions - Bot Code"]
        F1[MarketValueFunction]
        F2[KineretLevelFunction]
        F3[ArchiveUserTalkFunction]
        F4[...]
    end
    
    LambdaRuntime --- LambdaGroup
```

#### Tag Bot (Full Cycle)
```mermaid
graph TD
    subgraph Wikipedia [Wikipedia Environment]
        User[User tags Bot]
        WikiNotif[Wikipedia Notification System]
        WikipediaAPI[Wikipedia API]
    end

    subgraph AWS [AWS Environment]
        SES[AWS SES]
        S3[email saved to S3]
        S3Lambda[S3 Trigger Lambda]
        SQS[SQS: tag-bot-queue]
        PlaywrightQueue[SQS: tag-bot-playwright-queue]
        TagBotLambda[TagBotFunction]
        TagBotPlaywrightLambda[TagBotPlaywrightFunction]
    end

    User --> WikiNotif
    WikiNotif -- Sends Email --> SES
    SES --> S3
    S3 --> S3Lambda
    S3Lambda --> SQS
    SQS --> TagBotLambda
    TagBotLambda -- "1. Fetch Notification Details" --> WikipediaAPI
    TagBotLambda -- "2. Perform Action" --> WikipediaAPI
    TagBotLambda -- "3. Queue 403 fallback" --> PlaywrightQueue
    PlaywrightQueue --> TagBotPlaywrightLambda
    TagBotPlaywrightLambda --> WikipediaAPI
```

### TypeScript

The `build` and `type-check` scripts use TypeScript 7 via `typescript-native`.
`ts-jest` and `typescript-eslint` still resolve `typescript` to 6 for its compiler API.
[Issue #1327](https://github.com/EladHeller/wiki-bot/issues/1327) tracks when both tools can move to TypeScript 7.

### CI - CD
CI run on each PR before merging to master. After merging, CD run to updates production environment.

The deployment workflow authenticates to AWS with GitHub Actions OIDC and short-lived credentials. Configure an IAM
OIDC provider for `https://token.actions.githubusercontent.com` with the audience `sts.amazonaws.com`, then create an
IAM role with the deployment permissions and this trust policy:

```json
{
  "Version": "2012-10-17",
  "Statement": [
    {
      "Effect": "Allow",
      "Principal": {
        "Federated": "arn:aws:iam::<AWS_ACCOUNT_ID>:oidc-provider/token.actions.githubusercontent.com"
      },
      "Action": "sts:AssumeRoleWithWebIdentity",
      "Condition": {
        "StringEquals": {
          "token.actions.githubusercontent.com:aud": "sts.amazonaws.com",
          "token.actions.githubusercontent.com:sub": "repo:EladHeller/wiki-bot:environment:production"
        }
      }
    }
  ]
}
```

Set `AWS_ROLE_ARN` as a GitHub Actions variable on the `production` environment.
### Run history

The production stack in `us-east-1` serves the index at `https://wikibot.eladheller.com/runs` and
individual runs at `/run/<runId>`. Both the custom hostname and the original `RunHistoryUrl` Lambda
endpoint support these paths. The old index path `/` redirects to `/runs`, retaining the pagination cursor.
The bot directory is served at `/bots`. Each bot's recorded runs have a permanent link at `/bots/<function-name>`
using a stable logical bot ID when configured, otherwise the lowercase Lambda function name. The directory lists
bots with recorded activity. The previous combined bot pages remain available as shared historical records.
The index lists the newest runs first and loads older pages as the reader scrolls.
The interface is available in English (the default) and Hebrew. It negotiates supported languages using
`Accept-Language`; the language selector overrides the browser setting using a site-wide preference cookie.
Selecting the browser default clears that cookie. Permanent run and bot URLs and pagination remain unchanged.
Wiki-supplied titles and edit summaries are displayed in their original language.

The deploy workflow discovers the existing public `eladheller.com` Route 53 zone and provisions the
site's DNS-validated ACM certificate and CloudFront aliases. CloudFront uses the existing Lambda URL
and forwards pagination cursors, language selection, the `Accept-Language` header and the language
preference cookie without caching run history. The Lambda caches public action details in DynamoDB after their first successful lookup.

To make run pages reachable from MediaWiki edit summaries, create one Toolforge
tool and run its [shared HTTP redirect container](https://wikitech.wikimedia.org/wiki/Tool:Containers#Redirect_container).
Set `REDIRECT_HOST` to the hostname of `RunHistoryUrl` (or a public AWS domain in front of it).
The default redirect path preserves `/run/<runId>`. Once the redirect is ready, set the GitHub repository variable
`WIKI_RUN_HISTORY_TOOL_NAME` to the Toolforge tool name and deploy. The bot appends a run details link to edit
summaries and log reasons when the tool name is configured. Indexed runs can also be opened directly from
`RunHistoryUrl` with their run ID.

Scheduled invocations get a random run ID. Set `runId` in a manual Lambda event to choose the ID, or run
`npm run dev -- --run-id=example-run` locally. Supplied IDs may use ASCII letters, digits and hyphens. The same supplied ID intentionally groups activities together.

For a Lambda containing multiple logical bots, the supplied ID instead identifies the shared execution (a random ID
is generated if absent). Each bot gets its own deterministic run ID from the execution ID and the bot ID; the
execution ID appears on recorded run pages. The existing run history of each combined Lambda is kept unchanged.
Logical bots execute sequentially and flush their own logs before the next bot starts. A thrown failure does not stop
independent siblings; the Lambda reports an aggregate failure at the end, retaining the failed bot IDs and run IDs.
Existing per-item error handling remains in each bot. A new bot is not started when at most one second remains.
A Lambda retry may run the successful siblings again; the grouping does not imply exactly-once execution.
A hard timeout may leave an incomplete run, as before.
To index local writes, set `RUN_HISTORY_TABLE=wiki-bot-run-history` and
`RUN_HISTORY_REGION` in `.env` and use AWS credentials allowed to put items in that table. Set
`RUN_HISTORY_TOOL_NAME` to include the run details link in summaries and log reasons.

The deployment creates a DynamoDB Standard table with fixed provisioned capacity of 8 RCUs and 20 WCUs.
Each run writes completed actions directly to DynamoDB in batches of up to 25 references per item. Full
batches are written in the background, and the run waits for the remaining writes before returning. If MediaWiki
doesn't return the action ID, the writer looks it up within the operation's time window using the authenticated
wiki account and either the run link or the page and original summary or reason.
History failures are logged without failing the bot. An interrupted invocation can leave its history incomplete.
The writer adds a run to the index after storing its first action batch. Reusing a run ID preserves its original
index entry. Listing runs queries the same table in date order.

Each invocation has a separate random identity and summary record, including its start/finish times,
recorded writes, status, wiki-client requests, unsuccessful writes and no-change results. Invocations without
actions are not indexed. An invocation interrupted before its final summary remains without a recorded
finish time. The status describes whether the callback returned or threw, not whether all its internal work succeeded.

Action batches keep their original reference format and may contain compressed numeric metadata (page ID,
action type, old revision size and estimated size change). No page content is persisted.
Revision reads that already request content also request the revision size, without another MediaWiki request.
The viewer can calculate the exact delta when the old size is known and MediaWiki returns the new size. Otherwise
an estimated delta is marked as such or omitted. Aggregates use available recorded deltas, including estimates.
Public titles, summaries, log details and exact revision sizes are saved in the original action batch on first access.
Missing or hidden actions are cached as unavailable; temporary API errors are not cached. Cached visibility is not rechecked.

A completed single-invocation run has a precomputed summary in both run indexes.
When the run ID is reused, the first invocation's index summary is invalidated rather than presenting stale totals.
The detail page keeps a versioned summary in DynamoDB for every run. It deduplicates actions by wiki, type and ID,
reads all batches on a cache miss, and invalidates the summary atomically with new batches or public detail enrichment.
A concurrent write prevents stale totals from being cached.
The summary counts recorded actions, including actions that may no longer be publicly visible.
The number of distinct edited pages and size totals are labelled with their coverage.
No new AWS resources are introduced. Transactional writes invalidate a small summary record alongside each batch;
first access also writes compressed public details and the aggregate. Existing provisioned capacity is unchanged.

Run pages link to the global index and, when the bot can be identified, to its own run page. They show up to
50 actions per page, including edits to the bot's diagnostic log. The viewer uses cached details when available. Purges and dry runs do not add history entries on their own.
