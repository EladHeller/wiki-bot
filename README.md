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

Production writes use plain run IDs by default. To create the AWS run history infrastructure, set the
GitHub Actions variable `WIKI_RUN_HISTORY_ENABLED` to `true` and deploy. Check the account's available
Free Tier and pricing before enabling it. DynamoDB on-demand requests, SQS polling, and calls to the public
viewer can incur charges. Disabling an existing deployment retains the DynamoDB table and its stored data.

An enabled production deployment outputs `RunHistoryUrl` from the primary `wiki-bot` stack. It serves
`/run/<runId>` directly from AWS. To make that URL reachable from MediaWiki edit summaries, create one Toolforge
tool and run its [shared HTTP redirect container](https://wikitech.wikimedia.org/wiki/Tool:Containers#Redirect_container).
Set `REDIRECT_HOST` to the hostname of `RunHistoryUrl` (or a public AWS domain in front of it).
The default redirect path preserves `/run/<runId>`. Once the redirect is ready, set the GitHub repository variable
`WIKI_RUN_HISTORY_TOOL_NAME` to the Toolforge tool name and deploy. An empty value marks each write with a plain run ID. Both marker formats
are indexed in AWS.

Scheduled invocations get a random run ID. Set `runId` in a manual Lambda event to choose the ID, or run
`npm run dev -- --run-id=example-run` locally. Supplied IDs may use ASCII letters, digits and hyphens. The same supplied ID intentionally groups activities together.
Local writes use plain run IDs by default. To index local writes in AWS, set `RUN_HISTORY_QUEUE_URL`
(the `wiki-bot-run-history` SQS queue URL) and `RUN_HISTORY_REGION` in `.env` and use AWS credentials
allowed to send messages to that queue. Set `RUN_HISTORY_TOOL_NAME` to make those IDs clickable.
When indexing is configured, a failed enqueue stops the affected write before it is sent to MediaWiki.

The producer queues one lookup window per active minute, wiki and authenticated account before writing to the wiki.
The collector retries failed lookups through SQS and indexes matching public revision and log IDs in DynamoDB.
The delayed lookup covers writes accepted before the bot process died or the HTTP response was lost.
Run pages can take a few minutes to fill in. They show 50 actions per page and check visibility against the public
wiki API when opened, so a later suppression is reflected. Purges, local dry runs, and existing diagnostic log
writes from the logger decorator do not add run-history entries.
