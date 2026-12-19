import { describe, expect, it } from '@jest/globals';
import { DEFAULT_BOT_HELP_MODEL, reasoningParams } from '../tag-bot/help/model';

describe('bot help model', () => {
  it('defaults to gpt-6-luna', () => {
    expect(DEFAULT_BOT_HELP_MODEL).toBe('gpt-6-luna');
  });

  it('disables reasoning for gpt-6 models', () => {
    expect(reasoningParams('gpt-6-luna')).toStrictEqual({ reasoning: { effort: 'none' } });
    expect(reasoningParams(DEFAULT_BOT_HELP_MODEL)).toStrictEqual({ reasoning: { effort: 'none' } });
  });

  it('sends no reasoning parameter to GPT-4.x models, which reject it', () => {
    expect(reasoningParams('gpt-4o-mini')).toStrictEqual({});
    expect(reasoningParams('test-model')).toStrictEqual({});
  });
});
