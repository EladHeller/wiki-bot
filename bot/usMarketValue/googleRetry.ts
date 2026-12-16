import { createHash } from 'node:crypto';
import { ConflictException, CreateScheduleCommand, SchedulerClient } from '@aws-sdk/client-scheduler';
import type { GooglePause } from './googleFallback';

const minute = 60_000;
const scheduler = new SchedulerClient({ region: process.env.AWS_REGION });

export type GoogleRetry = {
  kind: 'google-finance-retry';
  runId: string;
  parentRunId: string;
  attempt: 1 | 2;
  firstStoppedAt: number;
  candidates: GooglePause['candidates'];
};

export default async function scheduleGoogleRetry(
  parentRunId: string,
  attempt: GoogleRetry['attempt'],
  firstStoppedAt: number,
  pause: GooglePause,
  targetArn: string,
) {
  const group = process.env.MARKET_VALUE_RETRY_GROUP;
  const roleArn = process.env.MARKET_VALUE_RETRY_ROLE_ARN;
  const dlqArn = process.env.MARKET_VALUE_RETRY_DLQ_ARN;
  if (!group || !roleArn || !dlqArn) throw new Error('Missing market-value retry scheduler configuration');

  const runId = createHash('sha256').update(`${parentRunId}:google-finance:${attempt}`).digest('hex').slice(0, 24);
  const name = `market-value-${runId}`;
  const event: GoogleRetry = {
    kind: 'google-finance-retry',
    runId,
    parentRunId,
    attempt,
    firstStoppedAt,
    candidates: pause.candidates.map(({ id, ticker, listing }) => ({ id, ticker, listing })),
  };
  const earliest = Math.max(firstStoppedAt + attempt * 10 * minute, pause.retryAfter ?? 0, Date.now() + 1_000);
  const time = new Date(Math.ceil(earliest / minute) * minute).toISOString();
  const command = new CreateScheduleCommand({
    Name: name,
    GroupName: group,
    ClientToken: name,
    ScheduleExpression: `at(${time.slice(0, 19)})`,
    ScheduleExpressionTimezone: 'UTC',
    FlexibleTimeWindow: { Mode: 'OFF' },
    ActionAfterCompletion: 'DELETE',
    Target: {
      Arn: targetArn,
      RoleArn: roleArn,
      Input: JSON.stringify(event),
      DeadLetterConfig: { Arn: dlqArn },
      RetryPolicy: { MaximumEventAgeInSeconds: 300, MaximumRetryAttempts: 1 },
    },
  });
  try {
    await scheduler.send(command);
  } catch (error) {
    if (!(error instanceof ConflictException)) throw error;
  }
  return { runId, time };
}
