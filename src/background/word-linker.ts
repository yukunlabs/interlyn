/** Finds which words of a subtitle became which of its translation, with the reader's engine. */

import { linksKey } from '../core/cache-key';
import { isPairs, type LinkLine } from '../core/prompt/links';
import type { WordPair } from '../core/word-links';
import type { TranslationEngine, Usage } from './engines/types';
import type { PipelineExtras } from './job-manager';

const TIMEOUT_MS = 60_000;

export function createWordLinker(deps: {
  engine: () => TranslationEngine | Promise<TranslationEngine>;
  extras: (url: string) => Promise<PipelineExtras>;
  onUsage: (usage: Usage, pass: 'lookup', url: string) => void;
}) {
  return {
    /** Answers from the cache first, then asks the engine for the rest in one request. */
    async link(
      video: { url: string; lang: string },
      lines: readonly LinkLine[],
      stopped: AbortSignal,
      found: (id: string, pairs: WordPair[]) => void,
    ): Promise<void> {
      const signal = AbortSignal.any([stopped, AbortSignal.timeout(TIMEOUT_MS)]);
      const extras = await deps.extras(video.url);
      const engine = await deps.engine();
      const keyOf = new Map(
        lines.map(({ id, source, translation }) => [
          id,
          linksKey({ source, translation, engine: extras.cacheId ?? engine.id }),
        ]),
      );
      const cached = await extras.cache?.get([...keyOf.values()]).catch(() => undefined);
      const missing = lines.filter(({ id }) => {
        const stored = cached?.get(keyOf.get(id)!);
        const pairs: unknown = stored === undefined ? null : JSON.parse(stored);
        if (!isPairs(pairs)) return true;
        found(id, pairs);
        return false;
      });
      if (missing.length === 0 || signal.aborted) return;
      await extras.beforeEngineCall?.();
      const fresh: Array<{ key: string; translated: string }> = [];
      const input = {
        lines: missing,
        sourceLang: video.lang,
        targetLang: extras.targetLang ?? 'zh-CN',
      };
      for await (const event of engine.link(input, signal)) {
        if (event.type === 'usage') {
          deps.onUsage(event.usage, 'lookup', video.url);
          continue;
        }
        const key = keyOf.get(event.id);
        if (!key || !isPairs(event.pairs)) continue;
        found(event.id, event.pairs);
        fresh.push({ key, translated: JSON.stringify(event.pairs) });
      }
      await extras.cache?.put(fresh);
    },
  };
}
