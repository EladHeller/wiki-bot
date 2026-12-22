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
