import {
  DeleteItemCommand, PutItemCommand, QueryCommand, UpdateItemCommand,
} from '@aws-sdk/client-dynamodb';
import { dynamo } from './store';
import type { ActionReference } from './wiki';

export type HistoryWindow = { runId: string; wiki: string; actor: string; minute: number };
export type WindowProgress = { kind: ActionReference['kind']; continuation?: Record<string, string> };
type PendingWindow = { action: string; window: HistoryWindow; progress: WindowProgress };

const partition = { S: '!windows' };
const indexDelayMs = 150_000;
const order = (ms: number) => String(ms).padStart(13, '0');
const key = (action: string) => ({ runId: partition, action: { S: action } });

export async function registerWindow(table: string, window: HistoryWindow) {
  const {
    minute, runId, wiki, actor,
  } = window;
  const action = `${order(minute + indexDelayMs)}#${runId}#${wiki}#${actor}`;
  await dynamo.send(new PutItemCommand({
    TableName: table,
    Item: { ...key(action), window: { S: JSON.stringify(window) } },
  }), { abortSignal: AbortSignal.timeout(8_000) });
}

export async function readyWindows(table: string, now: number): Promise<PendingWindow[]> {
  const result = await dynamo.send(new QueryCommand({
    TableName: table,
    KeyConditionExpression: 'runId = :partition AND #action < :until',
    ExpressionAttributeNames: { '#action': 'action' },
    ExpressionAttributeValues: {
      ':partition': partition,
      ':until': { S: `${order(now)}~` },
    },
    Limit: 25,
  }));
  return (result.Items ?? []).map((item) => ({
    action: String(item.action.S),
    window: JSON.parse(String(item.window.S)) as HistoryWindow,
    progress: JSON.parse(item.progress?.S ?? '{"kind":"edit"}') as WindowProgress,
  }));
}

export async function checkpointWindow(table: string, action: string, progress: WindowProgress) {
  await dynamo.send(new UpdateItemCommand({
    TableName: table,
    Key: key(action),
    UpdateExpression: 'SET progress = :progress',
    ConditionExpression: 'attribute_exists(#action)',
    ExpressionAttributeNames: { '#action': 'action' },
    ExpressionAttributeValues: { ':progress': { S: JSON.stringify(progress) } },
  }));
}

export async function completeWindow(table: string, action: string) {
  await dynamo.send(new DeleteItemCommand({ TableName: table, Key: key(action) }));
}
