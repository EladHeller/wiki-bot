import OpenAI from 'openai';
import instructions from './instructions';
import { DEFAULT_BOT_HELP_MODEL, reasoningParams } from '../help/model';

const vectorId = process.env.VECTOR_STORE_ID;
const openai = new OpenAI();
export default async function askGPT(question: string) {
  if (!vectorId) {
    throw new Error('No assistant ID');
  }
  const resp = await openai.responses.create({
    model: DEFAULT_BOT_HELP_MODEL,
    ...reasoningParams(DEFAULT_BOT_HELP_MODEL),
    instructions,
    input: question,
    tool_choice: {
      type: 'file_search',
    },
    tools: [{
      vector_store_ids: [vectorId],
      type: 'file_search',
    }],
  });
  return resp.output_text;
}
