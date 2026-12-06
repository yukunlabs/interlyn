/** The settings page's engine checks: connection test and the list of models to choose from. */

import { parseTranslation } from '../core/serializer';
import type { Logger } from '../shared/log';
import type { EngineTestResult } from '../shared/messages';
import { loadSettings } from '../storage/settings-store';
import type { Settings } from '../storage/settings';
import { engineFromSettings, transportFromSettings, type EngineServices } from './engines';
import { EngineError, readableDetail, toEngineError, userMessage } from './engines/errors';
import { isPartialEvent, isUsageEvent } from './engines/types';

const ENGINE_CHECK_TIMEOUT_MS = 30_000;

export function createEngineAdmin(deps: {
  services: EngineServices;
  engineProblem(settings: Settings): Promise<string | null>;
  log: Logger;
}) {
  return {
    /** One short sample through the real engine and the placeholder validator. */
    async test(): Promise<EngineTestResult> {
      const started = Date.now();
      const signal = AbortSignal.timeout(ENGINE_CHECK_TIMEOUT_MS);
      const segment = {
        id: 'test#0',
        kind: 'short' as const,
        source: 'The <g1>agent</g1> remembers context.',
        placeholders: { g1: { kind: 'pair' as const, tagName: 'b' } },
      };
      try {
        const settings = await loadSettings();
        const problem = await deps.engineProblem(settings);
        if (problem) return { ok: false, message: problem };
        const engine = engineFromSettings(settings, deps.services);
        for await (const item of engine.translate(
          { segments: [segment], style: 'faithful', targetLang: settings.targetLang },
          signal,
        )) {
          if (isUsageEvent(item) || isPartialEvent(item) || item.id !== segment.id) continue;
          if (!parseTranslation(item.translated, segment.placeholders).ok) {
            return {
              ok: false,
              message: `Connected, but the response format was invalid: ${item.translated.slice(0, 120)}`,
            };
          }
          return { ok: true, sample: item.translated, ms: Date.now() - started };
        }
        return { ok: false, message: 'Connected, but the model returned no translation.' };
      } catch (error) {
        const engineError = signal.aborted
          ? new EngineError('network', 'timeout')
          : toEngineError(error);
        return { ok: false, message: userMessage(engineError) };
      }
    },

    async models(): Promise<{ ok: true; models: string[] } | { ok: false; message: string }> {
      try {
        const transport = transportFromSettings(await loadSettings(), deps.services);
        if (!transport) return { ok: true, models: ['mock'] };
        const models = await transport.listModels(AbortSignal.timeout(ENGINE_CHECK_TIMEOUT_MS));
        deps.log.info('models listed', { engine: transport.id, count: models.length });
        return { ok: true, models };
      } catch (error) {
        const engineError = toEngineError(error);
        deps.log.warn('listing models failed', {
          kind: engineError.kind,
          status: engineError.status,
        });
        return {
          ok: false,
          message: `Could not load models: ${userMessage(engineError)} (${
            engineError.status ? `HTTP ${engineError.status}: ` : ''
          }${readableDetail(engineError.message)})`,
        };
      }
    },
  };
}
