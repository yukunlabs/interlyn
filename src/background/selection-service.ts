/**
 * Selections: translating a selection and looking up a word — streamed to
 * the bubble as the model writes, cancelled when the reader closes it — and saving what the
 * reader keeps from them: glossary terms and vocabulary words.
 */

import { browser } from 'wxt/browser';

import { lookupEntrySchema } from '../core/prompt/lookup';
import type { Logger } from '../shared/log';
import type { SelectionAsk, SelectionReply, TypedPort } from '../shared/messages';
import { GLOBAL_SCOPE, type InterlynDb } from '../storage/db';
import { loadSettings } from '../storage/settings-store';
import type { Settings } from '../storage/settings';
import { addWord, hasWord, hostOf, saveTerm } from '../storage/stores';
import { engineFromSettings, type EngineServices } from './engines';
import { toEngineError, userMessage } from './engines/errors';
import { SELECTION_TIMEOUT_MS, type JobManager } from './job-manager';
import type { UsageMeter } from './usage-meter';

type Answer = { ok: boolean; message: string };

export interface SelectionService {
  answer(
    ask: SelectionAsk,
    port: TypedPort<SelectionAsk, SelectionReply>,
    tabId: number,
  ): Promise<void>;
  addTerm(
    tabId: number,
    term: { source: string; target: string; scope: 'global' | 'site' },
  ): Promise<Answer>;
  addWord(
    tabId: number,
    request: { entry: unknown; sentence: string; at?: number },
  ): Promise<Answer>;
}

export function createSelectionService(deps: {
  db: InterlynDb;
  jobs: JobManager;
  services: EngineServices;
  usage: UsageMeter;
  /** Settings problems plus what only the background knows (ChatGPT sign-in). */
  engineProblem(settings: Settings): Promise<string | null>;
  /** The tab's translation picks up a changed term. */
  retranslate(tabId: number): Promise<void>;
  log: Logger;
}): SelectionService {
  const { db, log } = deps;
  const tabOf = (tabId: number) => browser.tabs.get(tabId).catch(() => undefined);

  return {
    async answer(ask, port, tabId) {
      const signal = AbortSignal.any([
        AbortSignal.timeout(SELECTION_TIMEOUT_MS),
        closedSignal(port),
      ]);
      const started = Date.now();
      let firstMs: number | undefined;
      const progress = (reply: SelectionReply) => {
        firstMs ??= Date.now() - started;
        port.post(reply);
      };
      try {
        const settings = await loadSettings();
        const problem = await deps.engineProblem(settings);
        if (problem) return void port.post({ type: 'error', message: problem });
        const tab = await tabOf(tabId);
        if (ask.type === 'translate') {
          const result = await deps.jobs.translateSelection(
            tabId,
            { text: ask.text, context: ask.context, url: tab?.url ?? '', title: tab?.title ?? '' },
            { signal, onPartial: (text) => progress({ type: 'partial', text }) },
          );
          port.post(
            result.ok
              ? { type: 'translated', text: result.translated }
              : { type: 'error', message: userMessage(result.error) },
          );
        } else {
          await deps.usage.checkDailyLimit();
          const { entry, usage } = await engineFromSettings(settings, deps.services).lookup(
            {
              text: ask.text,
              context: ask.context,
              ...(ask.translation ? { translation: ask.translation } : {}),
              title: tab?.title ?? '',
              targetLang: settings.targetLang,
            },
            signal,
            (draft) => progress({ type: 'draft', draft }),
          );
          deps.usage.record('lookup', usage, tab?.url ?? '');
          const saved = await hasWord(db, entry.headword).catch(() => false);
          port.post({ type: 'entry', entry, saved });
        }
        // Timing only (no text): where a slow selection spends its time.
        log.info('selection answered', { kind: ask.type, firstMs, ms: Date.now() - started });
      } catch (error) {
        const engineError = toEngineError(error);
        if (engineError.usage)
          deps.usage.record('lookup', engineError.usage, (await tabOf(tabId))?.url ?? '');
        if (engineError.kind !== 'aborted')
          port.post({ type: 'error', message: userMessage(engineError) });
      } finally {
        port.disconnect();
      }
    },

    async addTerm(tabId, term) {
      if (!term.source.trim() || !term.target.trim())
        return { ok: false, message: 'Enter a source term and its translation.' };
      try {
        const host = hostOf((await tabOf(tabId))?.url ?? '');
        const scope = term.scope === 'site' && host ? host : GLOBAL_SCOPE;
        await saveTerm(db, { source: term.source, target: term.target, scope });
      } catch (error) {
        log.warn('saving a term failed', { error: String(error) });
        return { ok: false, message: 'Could not save. Try again.' };
      }
      void deps.retranslate(tabId);
      return { ok: true, message: 'Added to glossary. Updating the translation.' };
    },

    async addWord(tabId, request) {
      // Re-validated here: the entry came back from a page.
      const parsed = lookupEntrySchema.safeParse(request.entry);
      if (!parsed.success) return { ok: false, message: 'Invalid dictionary entry.' };
      try {
        const tab = await tabOf(tabId);
        const result = await addWord(db, {
          entry: parsed.data,
          sentence: request.sentence,
          url: atTime(tab?.url ?? '', request.at),
          title: tab?.title ?? '',
        });
        return {
          ok: true,
          message: result === 'added' ? 'Added to vocabulary' : 'Updated in vocabulary',
        };
      } catch (error) {
        log.warn('saving a word failed', { error: String(error) });
        return { ok: false, message: 'Could not save. Try again.' };
      }
    },
  };
}

/** The address of a video at the moment a word is said. */
export function atTime(address: string, seconds: number | undefined): string {
  if (seconds === undefined || !URL.canParse(address)) return address;
  const url = new URL(address);
  if (url.hostname !== 'www.youtube.com' || url.pathname !== '/watch') return address;
  url.searchParams.set('t', `${seconds}s`);
  return url.href;
}

/** Aborts when the bubble's Port closes (the reader closed the bubble or left the page). */
function closedSignal(port: TypedPort<SelectionAsk, SelectionReply>): AbortSignal {
  const controller = new AbortController();
  port.onDisconnect(() => controller.abort(new DOMException('closed', 'AbortError')));
  return controller.signal;
}
