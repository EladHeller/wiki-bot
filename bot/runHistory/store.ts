import { BatchWriteItemCommand, DynamoDBClient, QueryCommand } from '@aws-sdk/client-dynamodb';
import { setTimeout } from 'node:timers/promises';
import type { ActionReference } from './wiki';

export const dynamo = new DynamoDBClient({ region: process.env.RUN_HISTORY_REGION });
const pageSize = 50;
const keyPattern = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}Z#[a-z0-9.-]+#(?:edit|log)#\d+$/;

export function isActionCursor(value: string): boolean {
  return value.length <= 150 && keyPattern.test(value);
}

function actionFromKey(key: string): ActionReference {
  const [timestamp, wiki, kind, id] = key.split('#');
  return {
    timestamp, wiki, kind: kind as ActionReference['kind'], id: Number(id),
  };
}

export async function storeActions(runId: string, actions: ActionReference[], tableName: string) {
  const keys = [...new Set(actions.map(({
    timestamp, wiki, kind, id,
  }) => `${timestamp}#${wiki}#${kind}#${id}`))];
  for (let start = 0; start < keys.length; start += 25) {
    let items = keys.slice(start, start + 25).map((key) => ({
      PutRequest: { Item: { runId: { S: runId }, action: { S: key } } },
    }));
    for (let attempt = 0; items.length > 0; attempt += 1) {
      if (attempt === 7) throw new Error('DynamoDB did not store all run actions');
      const result = await dynamo.send(new BatchWriteItemCommand({ RequestItems: { [tableName]: items } }));
      items = (result.UnprocessedItems?.[tableName] ?? []) as typeof items;
      if (items.length) await setTimeout(25 * (2 ** attempt));
    }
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
  return {
    actions: (result.Items ?? []).map((item) => actionFromKey(String(item.action.S))),
    next: result.LastEvaluatedKey?.action.S,
  };
}
