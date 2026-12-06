/** Builds the engine selected in settings (the only place that knows every engine). */

import { configurationProblem, type Settings } from '../../storage/settings';
import type { ChatGptAuth } from '../auth/chatgpt-auth';
import { createAnthropicTransport } from './anthropic';
import { createChatGptTransport } from './chatgpt-subscription';
import { EngineError } from './errors';
import { createLlmEngine } from './llm-engine';
import { createMockEngine } from './mock';
import { createOpenAiCompatibleTransport } from './openai-compatible';
import type { ChatTransport, TranslationEngine } from './types';

/** Services some engines need besides settings. */
export interface EngineServices {
  chatgpt?: ChatGptAuth;
}

export function transportFromSettings(
  settings: Settings,
  services: EngineServices = {},
): ChatTransport | null {
  switch (settings.engine) {
    case 'openai-compatible':
      return createOpenAiCompatibleTransport({
        baseUrl: settings.openai.baseUrl,
        apiKey: settings.openai.apiKey,
      });
    case 'anthropic':
      return createAnthropicTransport({
        apiKey: settings.anthropic.apiKey,
        ...(settings.anthropic.baseUrl ? { baseUrl: settings.anthropic.baseUrl } : {}),
      });
    case 'chatgpt-subscription': {
      const auth = services.chatgpt;
      if (!auth) throw new EngineError('not_configured', 'ChatGPT sign-in is unavailable here');
      return createChatGptTransport({
        apiBase: auth.endpoints.api,
        accessToken: (options) => auth.accessToken(options),
      });
    }
    case 'mock':
      return null;
  }
}

/** Throws EngineError('not_configured') if the selected engine is missing something. */
export function engineFromSettings(
  settings: Settings,
  services: EngineServices = {},
): TranslationEngine {
  const problem = configurationProblem(settings);
  if (problem) throw new EngineError('not_configured', problem, { userText: problem });
  if (settings.engine === 'mock') return createMockEngine();
  const transport = transportFromSettings(settings, services)!;
  const pick = (choice: { model: string; briefModel: string }) => ({
    translate: choice.model,
    brief: choice.briefModel || choice.model,
  });
  const models =
    settings.engine === 'openai-compatible'
      ? pick(settings.openai)
      : settings.engine === 'anthropic'
        ? pick(settings.anthropic)
        : pick(settings.chatgpt);
  return createLlmEngine(transport, models, {
    contextWindowTokens: settings.engine === 'anthropic' ? 1_000_000 : 128_000,
  });
}
