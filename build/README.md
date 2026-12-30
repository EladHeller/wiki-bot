## Run lambda from cli
``` sh
aws lambda invoke \
    --function-name run-scripts-function \
    --log-type Tail \
    --payload '' \
    lambda-res.json > output-res.json
```
## stop lambda from cli
``` sh
aws lambda put-function-concurrency --function-name run-scripts-function --reserved-concurrent-executions 0
```

## TODO
Check docker before it
## Lambda dependency smoke test

Deploy `build/smoke-test.cf.yaml` once in the production AWS account (for
example, `us-east-1`) using an administrator or infrastructure deployment
role, not the regular CI role. It assumes that the GitHub Actions OIDC
provider already exists in that account.

```sh
aws cloudformation deploy --region us-east-1 --stack-name wiki-bot-smoke-test \
  --template-file build/smoke-test.cf.yaml --capabilities CAPABILITY_IAM
aws cloudformation describe-stacks --region us-east-1 --stack-name wiki-bot-smoke-test \
  --query "Stacks[0].Outputs[?OutputKey=='RoleArn'].OutputValue | [0]" --output text
```

Set the repository Actions variable `AWS_SMOKE_ROLE_ARN` to the returned
role ARN and `AWS_SMOKE_REGION` if using a different region. Do not use
the production deployment role or production secrets.

The existing PR lint/test workflow builds the same ZIP as production, adds
only the smoke handler and deployment manifests, and publishes it for one
day. The default-branch `workflow_run` workflow downloads the artifact
from a successful same-repository PR run (including Dependabot), without
executing its contents in the credentialed runner. It updates and invokes
only the isolated Lambda function, verifies the uploaded code hash and
checks both the Lambda invocation metadata and the returned result.

The Lambda execution role has no resource permissions and no bot secrets.
It imports ZIP handlers but does not invoke the bots. Docker-only handlers
remain covered by the local smoke test. There are no scheduled invocations,
and the function is limited to one concurrent execution.

After merging the workflows and deploying the stack, rerun the dependency
PR's lint/test workflow. Verify the commit status named `Lambda smoke test`
and optionally require it in branch protection (same-repository PRs only;
external forks do not receive this status). The privileged workflow must
exist on the default branch before it can be triggered.

At 1 GB memory and 100 tests of 10 seconds each per month, compute costs
approximately $0.017/month before the shared Lambda free tier in us-east-1.
No idle compute is billed and the execution role does not write CloudWatch
logs. Check the account's remaining free tier before deployment.

## Incremental deployment

Production compiles TypeScript once. `prepare-docker.mjs` stages the compiled
module graph of the image functions defined in `t01.cf.yaml` (including the
Dockerfile's default handler) with their shared dependencies, the package
manifests, entrypoint and Dockerfile. An unresolved runtime dependency falls
back to the complete compiled tree. The context contains neither checkout
metadata nor host dependencies or environment files. The local `npm run
docker-build` command still stages all handlers for manual invocation.

The context's SHA-256 is used as an ECR lookup tag. A missing image is built
and pushed with GitHub Actions BuildKit caching; the resolved immutable image
digest is passed to CloudFormation. A failed deployment does not prevent a
later run from finding and deploying the correct image. Start the Deploy
workflow manually on master with `force_docker` to refresh mutable base
images and system packages even when source inputs are unchanged.

`prepare-zip.mjs` fingerprints the compiled ZIP inputs, package manifests,
packaging scripts and runtime versions. The S3 versions in each region are
reused if their stored build fingerprint matches; otherwise the ZIP is built
and uploaded only if its full-object MD5 differs. CloudFormation still checks
configuration and template changes even when both artifacts are unchanged.
Initial uploads without fingerprint metadata remain compatible with ETag
comparison and acquire metadata on the next actual content change.

The deployment workflow serializes production deployments; the two regional
bucket stacks and ZIP uploads can run concurrently. The application stacks
are updated in parallel when the primary stack exists, and in dependency
order on initial creation. The CI workflow continues to manage infrastructure through CloudFormation. ECR's existing retention policy and the shared ZIP artifact are
unchanged.
