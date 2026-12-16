import {
  afterEach, beforeEach, describe, expect, it, jest,
} from '@jest/globals';
import { ConflictException, CreateScheduleCommand, SchedulerClient } from '@aws-sdk/client-scheduler';
import scheduleGoogleRetry from '../usMarketValue/googleRetry';

const stoppedAt = Date.parse('2026-12-16T06:46:15Z');
const candidates = [{ id: '6758', ticker: '6758', listing: '6758:TYO' }];
const pause = { candidates, stoppedAt };
const target = 'arn:aws:lambda:us-east-1:123456789012:function:US-stocks-browser-function';

describe('google Finance retry scheduling', () => {
  beforeEach(() => {
    jest.replaceProperty(process, 'env', {
      ...process.env,
      MARKET_VALUE_RETRY_GROUP: 'market-retries',
      MARKET_VALUE_RETRY_ROLE_ARN: 'arn:aws:iam::123456789012:role/scheduler',
      MARKET_VALUE_RETRY_DLQ_ARN: 'arn:aws:sqs:us-east-1:123456789012:wiki-bot-dlq',
    });
    jest.spyOn(Date, 'now').mockReturnValue(stoppedAt);
    jest.spyOn(SchedulerClient.prototype, 'send').mockResolvedValue({} as never);
  });

  afterEach(() => {
    jest.restoreAllMocks();
  });

  it('creates a self-cleaning one-time schedule with a stable name and the remaining listings', async () => {
    const first = await scheduleGoogleRetry('original-run', 1, stoppedAt, pause, target);
    const second = await scheduleGoogleRetry('original-run', 1, stoppedAt, pause, target);
    const [command] = jest.mocked(SchedulerClient.prototype.send).mock.calls[0] as unknown as [CreateScheduleCommand];

    expect(first).toStrictEqual(second);
    expect(first.time).toBe('2026-12-16T06:57:00.000Z');
    expect(command.input).toMatchObject({
      Name: `market-value-${first.runId}`,
      ClientToken: `market-value-${first.runId}`,
      GroupName: 'market-retries',
      ScheduleExpression: 'at(2026-12-16T06:57:00)',
      ScheduleExpressionTimezone: 'UTC',
      FlexibleTimeWindow: { Mode: 'OFF' },
      ActionAfterCompletion: 'DELETE',
      Target: {
        Arn: target,
        RoleArn: process.env.MARKET_VALUE_RETRY_ROLE_ARN,
        DeadLetterConfig: { Arn: process.env.MARKET_VALUE_RETRY_DLQ_ARN },
        Input: JSON.stringify({
          kind: 'google-finance-retry',
          runId: first.runId,
          parentRunId: 'original-run',
          attempt: 1,
          firstStoppedAt: stoppedAt,
          candidates,
        }),
      },
    });
  });

  it('schedules the last retry relative to the first interruption and honors a later Retry-After', async () => {
    const last = await scheduleGoogleRetry('original-run', 2, stoppedAt, { ...pause, stoppedAt: stoppedAt + 12 * 60_000 }, target);
    const delayed = await scheduleGoogleRetry('original-run', 2, stoppedAt, {
      ...pause, retryAfter: Date.parse('2026-12-16T07:09:00Z'),
    }, target);

    expect(last.time).toBe('2026-12-16T07:07:00.000Z');
    expect(delayed.time).toBe('2026-12-16T07:09:00.000Z');
  });

  it('uses the next available minute when the original window has passed', async () => {
    jest.mocked(Date.now).mockReturnValue(Date.parse('2026-12-16T07:15:42Z'));
    const { time } = await scheduleGoogleRetry('original-run', 2, stoppedAt, pause, target);

    expect(time).toBe('2026-12-16T07:16:00.000Z');
  });

  it('treats an existing schedule as already queued but surfaces other failures', async () => {
    jest.mocked(SchedulerClient.prototype.send)
      .mockRejectedValueOnce(new ConflictException({ $metadata: {}, message: 'Conflict', Message: 'Conflict' }))
      .mockRejectedValueOnce(new Error('denied'));

    await expect(scheduleGoogleRetry('original-run', 1, stoppedAt, pause, target)).resolves.toHaveProperty('runId');
    await expect(scheduleGoogleRetry('original-run', 1, stoppedAt, pause, target)).rejects.toThrow('denied');
  });

  it.each(['MARKET_VALUE_RETRY_GROUP', 'MARKET_VALUE_RETRY_ROLE_ARN', 'MARKET_VALUE_RETRY_DLQ_ARN'])('requires %s', async (key) => {
    delete process.env[key];

    await expect(scheduleGoogleRetry('original-run', 1, stoppedAt, pause, target)).rejects.toThrow('Missing market-value retry scheduler configuration');
    expect(SchedulerClient.prototype.send).not.toHaveBeenCalled();
  });
});
