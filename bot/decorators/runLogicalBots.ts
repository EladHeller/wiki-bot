import { createHash, randomBytes } from 'node:crypto';
import { currentRun, isRunId, runIdFromEvent } from '../runHistory/identity';
import isBotId from '../runHistory/botId';
import type { IWikiApi } from '../wiki/WikiApi';
import { runWithBotLogger } from './botLoggerDecorator';

type LogicalBot = {
  botId: string;
  botName: string;
  run: (api: IWikiApi) => Promise<void>;
};

type LambdaContext = { getRemainingTimeInMillis(): number };

export function logicalRunId(executionId: string, botId: string): string {
  return createHash('sha256').update(JSON.stringify([executionId, botId])).digest('hex').slice(0, 24);
}

export default async function runLogicalBots(
  bots: readonly LogicalBot[],
  event?: unknown,
  context?: LambdaContext,
) {
  const requestedId = runIdFromEvent(event);
  const executionId = requestedId === undefined ? currentRun()?.id ?? randomBytes(12).toString('hex') : requestedId;
  if (!isRunId(executionId)) throw new Error('Invalid runId');
  const ids = bots.map(({ botId }) => botId);
  if (ids.some((id) => !isBotId(id)) || new Set(ids).size !== ids.length) throw new Error('Invalid or duplicate botId');

  const errors: Error[] = [];
  for (const { botId, botName, run } of bots) {
    const runId = logicalRunId(executionId, botId);
    const remainingMs = context?.getRemainingTimeInMillis();
    if (remainingMs !== undefined && remainingMs <= 1_000) {
      errors.push(new Error(`${botId}: insufficient invocation time; not started`));
    } else {
      console.log(`Starting ${botId}, execution ${executionId}, run ${runId}`);
      try {
        await runWithBotLogger(run, { botId, botName, executionId }, runId, remainingMs);
      } catch (error) {
        errors.push(new Error(`${botId} (run ${runId}): ${String(error)}`, { cause: error }));
      }
    }
  }
  if (errors.length) {
    throw new AggregateError(errors, `Execution ${executionId} failed: ${errors.map((error) => error.message).join('; ')}`);
  }
}
