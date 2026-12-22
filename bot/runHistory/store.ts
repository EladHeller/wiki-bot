import { randomUUID } from 'node:crypto';
import { deflateRawSync, inflateRawSync } from 'node:zlib';
import {
  DynamoDBClient, PutItemCommand, QueryCommand, TransactWriteItemsCommand, TransactionCanceledException,
  UpdateItemCommand, ConditionalCheckFailedException, type AttributeValue,
} from '@aws-sdk/client-dynamodb';
import type { ActionReference, PublicAction } from './wiki';
import {
  actionIdentity, summarize, type Invocation, type RunStats,
} from './stats';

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
export type RunIndexEntry = {
  id: string; startedAt: string; botName?: string; botId?: string; executionId?: string; stats?: RunStats;
};

export function isActionCursor(value: string): boolean {
  return value.length <= 150 && keyPattern.test(value);
}

function actionFromKey(key: string): ActionReference {
  const [timestamp, wiki, kind, id] = key.split('#');
  return {
    timestamp, wiki, kind: kind as ActionReference['kind'], id: Number(id),
  };
}

const statsSchema = { N: '2' };
const summaryKey = (runId: string) => ({ runId: { S: `!summary#${runId}` }, action: { S: 'stats' } });
const invalidateSummary = (runId: string, tableName: string) => ({
  TableName: tableName,
  Key: summaryKey(runId),
  UpdateExpression: 'REMOVE #stats ADD #version :one',
  ExpressionAttributeNames: { '#stats': 'stats', '#version': 'version' },
  ExpressionAttributeValues: { ':one': { N: '1' } },
});

export async function storeActions(
  runId: string,
  actions: ActionReference[],
  tableName: string,
  { botName, signal }: RunWriteOptions = {},
  captured: PublicAction[] = [],
) {
  const byKey = new Map(actions.map(({
    timestamp, wiki, kind, id, ...details
  }) => [
    `${timestamp}#${wiki}#${kind}#${id}`, details,
  ]));
  const capturedByKey = new Map(captured.map((action) => [actionIdentity(action), action]));
  const keys = [...byKey.keys()];
  for (let start = 0; start < keys.length; start += historyBatchSize) {
    const batch = keys.slice(start, start + historyBatchSize).sort().reverse();
    const details = batch.map((key) => byKey.get(key));
    const snapshots = batch.map((key) => capturedByKey.get(actionIdentity(actionFromKey(key))) ?? null);
    const timestamp = batch[0].split('#')[0];
    const timeout = AbortSignal.timeout(5_000);
    await dynamo.send(new TransactWriteItemsCommand({
      TransactItems: [{
        Put: {
          TableName: tableName,
          Item: {
            runId: { S: runId },
            action: { S: `${timestamp}#batch#${randomUUID()}` },
            actions: { B: deflateRawSync(batch.join('\n')) },
            ...(details.some((detail) => Object.keys(detail as object).length) && {
              details: { B: deflateRawSync(JSON.stringify(details)) },
            }),
            ...(snapshots.some(Boolean) && {
              [snapshots.every(Boolean) ? 'publicDetails' : 'capturedDetails']: {
                B: deflateRawSync(JSON.stringify(snapshots)),
              },
            }),
            ...(botName && { botName: { S: botName } }),
          },
        },
      }, { Update: invalidateSummary(runId, tableName) }],
    }), { abortSignal: signal ? AbortSignal.any([signal, timeout]) : timeout });
  }
}

function unpackPublic(item: Record<string, AttributeValue>): (PublicAction | null)[] | undefined {
  if (!item.publicDetails?.B) return undefined;
  const actions: (PublicAction | null)[] = JSON.parse(inflateRawSync(item.publicDetails.B).toString());
  return actions.map((action) => (action?.kind === 'log' && action.label === 'העברה' && !action.operation
    ? { ...action, operation: 'move' } : action));
}

function unpackCaptured(item: Record<string, AttributeValue>): (PublicAction | null)[] {
  return item.capturedDetails?.B ? JSON.parse(inflateRawSync(item.capturedDetails.B).toString()) : [];
}

function unpackActions(item: Record<string, AttributeValue>): ActionReference[] {
  const keys = item.actions?.B ? inflateRawSync(item.actions.B).toString().split('\n') : [String(item.action.S)];
  const details: Partial<ActionReference>[] = item.details?.B
    ? JSON.parse(inflateRawSync(item.details.B).toString()) : [];
  const cached = unpackPublic(item) ?? unpackCaptured(item);
  return keys.map((key, index) => ({ ...details[index], ...cached?.[index], ...actionFromKey(key) }));
}

async function cacheBatch(
  runId: string,
  tableName: string,
  item: Record<string, AttributeValue>,
  actions: (PublicAction | null)[],
) {
  try {
    await dynamo.send(new TransactWriteItemsCommand({
      TransactItems: [{
        Update: {
          TableName: tableName,
          Key: { runId: { S: runId }, action: item.action },
          UpdateExpression: 'SET publicDetails = :details',
          ConditionExpression: 'attribute_exists(runId) AND attribute_not_exists(publicDetails)',
          ExpressionAttributeValues: { ':details': { B: deflateRawSync(JSON.stringify(actions)) } },
        },
      }, { Update: invalidateSummary(runId, tableName) }],
    }));
  } catch (error) {
    if (!(error instanceof TransactionCanceledException)
      || error.CancellationReasons?.[0]?.Code !== 'ConditionalCheckFailed') throw error;
  }
}

async function loadActionPage(runId: string, cursor: string | undefined, tableName: string) {
  const key = { S: runId };
  const result = await dynamo.send(new QueryCommand({
    TableName: tableName,
    KeyConditionExpression: 'runId = :run',
    ExpressionAttributeValues: { ':run': key },
    ExclusiveStartKey: cursor ? { runId: key, action: { S: cursor } } : undefined,
    ScanIndexForward: false,
    Limit: pageSize,
    ConsistentRead: true,
  }));
  const actions: ActionReference[] = [];
  const items: Record<string, AttributeValue>[] = [];
  let lastKey: string | undefined;
  let botName: string | undefined;
  for (const item of result.Items ?? []) {
    const actionKey = String(item.action.S);
    const batch = unpackActions(item);
    if (actions.length + batch.length > pageSize) {
      return {
        actions, items, botName, next: lastKey,
      };
    }
    actions.push(...batch);
    items.push(item);
    botName ??= item.botName?.S;
    lastKey = actionKey;
  }
  return {
    actions, items, botName, next: result.LastEvaluatedKey?.action.S,
  };
}

export async function loadActions(runId: string, cursor: string | undefined, tableName: string) {
  const { actions, botName, next } = await loadActionPage(runId, cursor, tableName);
  return { actions, botName, next };
}

export async function loadPublicActions(
  runId: string,
  cursor: string | undefined,
  tableName: string,
  fetchActions: (actions: ActionReference[]) => Promise<PublicAction[]>,
) {
  const { items, botName, next } = await loadActionPage(runId, cursor, tableName);
  const missing = items.filter((item) => !item.publicDetails?.B);
  const known = new Map<string, PublicAction | null>();
  items.forEach((item) => {
    const cached = unpackPublic(item);
    const snapshots = cached ?? unpackCaptured(item);
    unpackActions(item).forEach((action, index) => {
      const value = snapshots[index];
      if (cached || value) known.set(actionIdentity(action), value);
    });
  });
  const unresolved = missing.flatMap(unpackActions).filter((action) => !known.has(actionIdentity(action)));
  const fresh = unresolved.length ? await fetchActions(unresolved) : [];
  fresh.forEach((action) => known.set(actionIdentity(action), action));
  const unresolvedIds = new Set(unresolved.map(actionIdentity));
  const toCache = missing.filter((entry) => (
    unpackActions(entry).some((action) => unresolvedIds.has(actionIdentity(action)))
  ));
  for (const item of toCache) {
    const publicDetails = unpackActions(item).map((action) => known.get(actionIdentity(action)) ?? null);
    await cacheBatch(runId, tableName, item, publicDetails);
  }
  const visible = [...known.values()].filter((action): action is PublicAction => action !== null)
    .sort((a, b) => b.timestamp.localeCompare(a.timestamp));
  const missingCount = new Set(items.flatMap(unpackActions).map(actionIdentity)).size - visible.length;
  return {
    visible, botName, next, missingCount,
  };
}

const runIndexKey = (id: string) => ({ S: `id#${id}` });

export async function loadRunBot(runId: string, tableName: string) {
  const result = await dynamo.send(new QueryCommand({
    TableName: tableName,
    KeyConditionExpression: 'runId = :index AND #action = :id',
    ExpressionAttributeNames: { '#action': 'action' },
    ExpressionAttributeValues: { ':index': indexPartition, ':id': runIndexKey(runId) },
    Limit: 1,
    ConsistentRead: true,
  }));
  const item = result.Items?.[0];
  return {
    botId: item?.botId?.S, botName: item?.botName?.S, executionId: item?.executionId?.S, startedAt: item?.startedAt?.S,
  };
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
              startedAt: { S: startedAt },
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
    return true;
  } catch (error) {
    if (!(error instanceof TransactionCanceledException)
      || error.CancellationReasons?.[0]?.Code !== 'ConditionalCheckFailed') throw error;
    return false;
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
    const stats = item.stats?.S ? JSON.parse(item.stats.S) as RunStats : undefined;
    return {
      id, startedAt, botName: item.botName?.S, ...(stats && { stats }),
    };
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

const invocationPartition = (runId: string) => ({ S: `!inv#${runId}` });

export async function storeInvocation(runId: string, invocation: Invocation, tableName: string, signal?: AbortSignal) {
  const timeout = AbortSignal.timeout(5_000);
  await dynamo.send(new PutItemCommand({
    TableName: tableName,
    Item: {
      runId: invocationPartition(runId),
      action: { S: invocation.id },
      invocation: { S: JSON.stringify(invocation) },
    },
  }), { abortSignal: signal ? AbortSignal.any([signal, timeout]) : timeout });
}

export async function loadInvocations(runId: string, tableName: string) {
  const invocations: Invocation[] = [];
  let cursor: Record<string, AttributeValue> | undefined;
  do {
    const result = await dynamo.send(new QueryCommand({
      TableName: tableName,
      KeyConditionExpression: 'runId = :invocations',
      ExpressionAttributeValues: { ':invocations': invocationPartition(runId) },
      ExclusiveStartKey: cursor,
      ConsistentRead: true,
    }));
    invocations.push(...(result.Items ?? []).flatMap((item) => (item.invocation?.S
      ? [JSON.parse(item.invocation.S) as Invocation] : [])));
    cursor = result.LastEvaluatedKey;
  } while (cursor);
  return invocations.sort((a, b) => a.startedAt.localeCompare(b.startedAt) || a.id.localeCompare(b.id));
}

export async function loadRunStats(runId: string, tableName: string) {
  const key = summaryKey(runId);
  const cached = await dynamo.send(new QueryCommand({
    TableName: tableName,
    KeyConditionExpression: 'runId = :summaryKey',
    ExpressionAttributeValues: { ':summaryKey': key.runId },
    ConsistentRead: true,
  }));
  const item = cached.Items?.[0];
  if (item?.stats?.S) {
    const stats = JSON.parse(item.stats.S) as RunStats;
    if (!stats.otherLogs || item.statsSchema?.N === statsSchema.N) return { stats, partial: false };
  }
  const actions: ActionReference[] = [];
  let cursor: Record<string, AttributeValue> | undefined;
  do {
    const result = await dynamo.send(new QueryCommand({
      TableName: tableName,
      KeyConditionExpression: 'runId = :summaryRun',
      ExpressionAttributeValues: { ':summaryRun': { S: runId } },
      ExclusiveStartKey: cursor,
      Limit: 80,
      ConsistentRead: true,
      ScanIndexForward: false,
    }));
    actions.push(...(result.Items ?? []).flatMap(unpackActions));
    cursor = result.LastEvaluatedKey;
  } while (cursor);
  const stats = summarize(actions);
  if (!actions.length) return { stats, partial: false };
  try {
    await dynamo.send(new UpdateItemCommand({
      TableName: tableName,
      Key: key,
      UpdateExpression: 'SET #stats = :stats, statsSchema = :schema',
      ConditionExpression: item?.version?.N ? '#version = :version' : 'attribute_not_exists(#version)',
      ExpressionAttributeNames: { '#stats': 'stats', '#version': 'version' },
      ExpressionAttributeValues: {
        ':stats': { S: JSON.stringify(stats) },
        ':schema': statsSchema,
        ...(item?.version?.N && { ':version': item.version }),
      },
    }));
  } catch (error) {
    if (!(error instanceof ConditionalCheckFailedException)) throw error;
    return { stats, partial: true };
  }
  return { stats, partial: false };
}

export async function updateIndexStats(
  runId: string,
  tableName: string,
  startedAt: string,
  botId: string | undefined,
  stats?: RunStats,
  signal?: AbortSignal,
) {
  const partitions = [indexPartition, ...(botId ? [botPartition(botId)] : [])];
  const timeout = AbortSignal.timeout(5_000);
  await Promise.all(partitions.map(async (partition) => {
    try {
      await dynamo.send(new UpdateItemCommand({
        TableName: tableName,
        Key: { runId: partition, action: { S: `${datePrefix}${startedAt}#${runId}` } },
        UpdateExpression: stats ? 'SET #stats = :stats' : 'SET reused = :yes REMOVE #stats',
        ExpressionAttributeNames: { '#stats': 'stats' },
        ExpressionAttributeValues: stats ? { ':stats': { S: JSON.stringify(stats) } } : { ':yes': { BOOL: true } },
        ConditionExpression: stats
          ? 'attribute_exists(runId) AND attribute_not_exists(reused)' : 'attribute_exists(runId)',
      }), { abortSignal: signal ? AbortSignal.any([signal, timeout]) : timeout });
    } catch (error) {
      if (!(error instanceof ConditionalCheckFailedException)) throw error;
    }
  }));
}
