import { randomUUID } from 'node:crypto';
import { deflateRawSync, inflateRawSync } from 'node:zlib';
import {
  DynamoDBClient, PutItemCommand, QueryCommand, TransactWriteItemsCommand, TransactionCanceledException,
} from '@aws-sdk/client-dynamodb';
import type { ActionReference } from './wiki';

const dynamo = new DynamoDBClient({ region: process.env.RUN_HISTORY_REGION });
export const historyBatchSize = 25;
const pageSize = 50;
const indexPageSize = 25;
const indexPartition = { S: '!runs' };
const botDirectory = { S: '!bots' };
const botPartition = (botId: string) => ({ S: `!bot#${botId}` });
const datePrefix = 'date#';
const keyPattern = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}Z#(?:[a-z0-9.-]+#(?:edit|log)#\d+|batch#[a-f0-9-]{36})$/;

export type RunWriteOptions = { botName?: string; botId?: string; executionId?: string; signal?: AbortSignal };
export type RunIndexEntry = { id: string; startedAt: string; botName?: string; botId?: string; executionId?: string };

export function isActionCursor(value: string): boolean {
  return value.length <= 150 && keyPattern.test(value);
}

function actionFromKey(key: string): ActionReference {
  const [timestamp, wiki, kind, id] = key.split('#');
  return {
    timestamp, wiki, kind: kind as ActionReference['kind'], id: Number(id),
  };
}

export async function storeActions(
  runId: string,
  actions: ActionReference[],
  tableName: string,
  { botName, signal }: RunWriteOptions = {},
) {
  const keys = [...new Set(actions.map(({
    timestamp, wiki, kind, id,
  }) => `${timestamp}#${wiki}#${kind}#${id}`))];
  for (let start = 0; start < keys.length; start += historyBatchSize) {
    const batch = keys.slice(start, start + historyBatchSize).sort().reverse();
    const timestamp = batch[0].split('#')[0];
    const timeout = AbortSignal.timeout(5_000);
    await dynamo.send(new PutItemCommand({
      TableName: tableName,
      Item: {
        runId: { S: runId },
        action: { S: `${timestamp}#batch#${randomUUID()}` },
        actions: { B: deflateRawSync(batch.join('\n')) },
        ...(botName && { botName: { S: botName } }),
      },
    }), { abortSignal: signal ? AbortSignal.any([signal, timeout]) : timeout });
  }
}

export async function loadActions(runId: string, cursor: string | undefined, tableName: string) {
  const key = { S: runId };
  const result = await dynamo.send(new QueryCommand({
    TableName: tableName,
    KeyConditionExpression: 'runId = :run',
    ExpressionAttributeValues: { ':run': key },
    ExclusiveStartKey: cursor ? { runId: key, action: { S: cursor } } : undefined,
    ScanIndexForward: false,
    Limit: pageSize,
  }));
  const actions: ActionReference[] = [];
  let lastKey: string | undefined;
  let botName: string | undefined;
  for (const item of result.Items ?? []) {
    const actionKey = String(item.action.S);
    const keys = item.actions?.B ? inflateRawSync(item.actions.B).toString().split('\n') : [actionKey];
    if (actions.length + keys.length > pageSize) return { actions, botName, next: lastKey };
    actions.push(...keys.map(actionFromKey));
    botName ??= item.botName?.S;
    lastKey = actionKey;
  }
  return { actions, botName, next: result.LastEvaluatedKey?.action.S };
}

const runIndexKey = (id: string) => ({ S: `id#${id}` });

export async function loadRunBot(runId: string, tableName: string) {
  const result = await dynamo.send(new QueryCommand({
    TableName: tableName,
    KeyConditionExpression: 'runId = :index AND #action = :id',
    ExpressionAttributeNames: { '#action': 'action' },
    ExpressionAttributeValues: { ':index': indexPartition, ':id': runIndexKey(runId) },
    Limit: 1,
  }));
  const item = result.Items?.[0];
  return { botId: item?.botId?.S, botName: item?.botName?.S, executionId: item?.executionId?.S };
}

export async function indexRun(run: RunIndexEntry, tableName: string, signal?: AbortSignal) {
  const {
    id, startedAt, botName, botId, executionId,
  } = run;
  const listing = {
    action: { S: `${datePrefix}${startedAt}#${id}` },
    ...(botName && { botName: { S: botName } }),
  };
  const botItems = botId && botName ? [
    { runId: botPartition(botId), ...listing },
    { runId: botDirectory, action: { S: botId }, botName: { S: botName } },
  ] : [];
  const timeout = AbortSignal.timeout(5_000);
  try {
    await dynamo.send(new TransactWriteItemsCommand({
      TransactItems: [
        {
          Put: {
            TableName: tableName,
            Item: {
              runId: indexPartition,
              action: runIndexKey(id),
              ...(botName && { botName: { S: botName } }),
              ...(botId && { botId: { S: botId } }),
              ...(executionId && { executionId: { S: executionId } }),
            },
            ConditionExpression: 'attribute_not_exists(runId)',
          },
        },
        {
          Put: {
            TableName: tableName,
            Item: { runId: indexPartition, ...listing },
          },
        },
        ...botItems.map((Item) => ({ Put: { TableName: tableName, Item } })),
      ],
    }), { abortSignal: signal ? AbortSignal.any([signal, timeout]) : timeout });
  } catch (error) {
    if (!(error instanceof TransactionCanceledException)
      || error.CancellationReasons?.[0]?.Code !== 'ConditionalCheckFailed') throw error;
  }
}

export async function loadRunIndex(cursor: string | undefined, tableName: string, botId?: string) {
  const partition = botId ? botPartition(botId) : indexPartition;
  const result = await dynamo.send(new QueryCommand({
    TableName: tableName,
    KeyConditionExpression: 'runId = :index AND begins_with(#action, :date)',
    ExpressionAttributeNames: { '#action': 'action' },
    ExpressionAttributeValues: { ':index': partition, ':date': { S: datePrefix } },
    ExclusiveStartKey: cursor ? { runId: partition, action: { S: cursor } } : undefined,
    ScanIndexForward: false,
    Limit: indexPageSize,
  }));
  const runs = (result.Items ?? []).map((item): RunIndexEntry => {
    const [, startedAt, id] = String(item.action.S).split('#');
    return { id, startedAt, botName: item.botName?.S };
  });
  return { runs, next: result.LastEvaluatedKey?.action.S };
}

export async function loadBotDirectory(tableName: string) {
  const result = await dynamo.send(new QueryCommand({
    TableName: tableName,
    KeyConditionExpression: 'runId = :directory',
    ExpressionAttributeValues: { ':directory': botDirectory },
  }));
  return (result.Items ?? []).map((item) => ({
    id: String(item.action.S), botName: String(item.botName.S),
  })).sort((a, b) => a.botName.localeCompare(b.botName, 'he'));
}
