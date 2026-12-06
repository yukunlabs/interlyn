import type { EngineChoice } from '../shared/types';

/** How the extension pages name the engines (settings list, popup footer). */
export const ENGINE_LABELS: Record<EngineChoice, { name: string; hint: string }> = {
  'chatgpt-subscription': {
    name: 'ChatGPT subscription',
    hint: 'Sign in with your ChatGPT account. No API key required.',
  },
  'openai-compatible': {
    name: 'OpenAI-compatible API',
    hint: 'OpenAI, DeepSeek, OpenRouter, Ollama',
  },
  anthropic: { name: 'Anthropic', hint: 'Claude API key' },
  mock: { name: 'Mock', hint: 'Offline test engine' },
};
