/**
 * Usage: every engine call — page batches, briefs, dictionary lookups — is
 * recorded the same way, and the daily limit is checked before a call is made.
 */

import { loadSettings } from '../storage/settings-store';
import { engineIdentity } from '../storage/settings';
import type { InterlynDb } from '../storage/db';
import { recordUsage, tokensToday } from '../storage/stores';
import type { Logger } from '../shared/log';
import { EngineError } from './engines/errors';
import type { Usage } from './engines/types';

export interface UsageMeter {
  /** Throws a fatal EngineError once today's tokens reach the user's limit. */
  checkDailyLimit(): Promise<void>;
  record(pass: 'brief' | 'translate' | 'lookup', usage: Usage, url: string): void;
}

export function createUsageMeter(deps: { db: InterlynDb; log: Logger }): UsageMeter {
  return {
    async checkDailyLimit() {
      const settings = await loadSettings();
      const limit = settings.dailyTokenLimit;
      if (limit <= 0) return;
      const used = await tokensToday(deps.db, Date.now(), engineIdentity(settings).engine);
      if (used >= limit) {
        throw new EngineError('quota', 'daily token limit reached', {
          userText: `Daily token limit reached (${limit.toLocaleString()} tokens). You can change it in settings.`,
        });
      }
    },
    record(pass, usage, url) {
      deps.log.info('usage', {
        pass,
        input: usage.input,
        output: usage.output,
        cached: usage.cached,
      });
      void loadSettings()
        .then((settings) => {
          const { engine, model, briefModel } = engineIdentity(settings);
          return recordUsage(deps.db, {
            at: Date.now(),
            engine,
            model: pass === 'brief' ? briefModel : model,
            pass,
            ...usage,
            url,
          });
        })
        .catch((error: unknown) =>
          deps.log.warn('recording usage failed', { error: String(error) }),
        );
    },
  };
}
