export const DEFAULT_BOT_HELP_MODEL = 'gpt-6-luna';

// Reasoning tokens count against the help calls' 100-600 token output caps,
// so gpt-6 models run with effort 'none'; GPT-4.x rejects the parameter.
export function reasoningParams(model: string): { reasoning: { effort: 'none' } } | Record<string, never> {
  return model.startsWith('gpt-6-') ? { reasoning: { effort: 'none' } } : {};
}
