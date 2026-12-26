/**
 * One translation job per tab: owns the job's pipeline, runs its batches
 * through a shared concurrency gate (3 per engine, viewport first), streams results back, and
 * aborts everything when the job stops, the tab goes away or a new job replaces it.
 *
 * Fatal engine errors (429, quota, auth, bad request, not configured) stop the job and are
 * reported through `onJobError` — never retried in a loop.
 */

import { escapeText, toPlainText } from '../core/serializer';
import { classifyKind } from '../core/text-filters';
import type { Logger } from '../shared/log';
import type { B2C, C2B, DocPayload } from '../shared/messages';
import type { Medium, Style } from '../shared/types';
import { EngineError, isFatal, toEngineError } from './engines/errors';
import type { TranslationEngine, Usage } from './engines/types';
import {
  createPipeline,
  type Limit,
  type Pipeline,
  type PipelineDeps,
  type Priority,
} from './pipeline';

/** What the background adds to every pipeline: cache, user glossary, daily-limit check. */
export type PipelineExtras = Pick<
  PipelineDeps,
  'cache' | 'cacheId' | 'userGlossary' | 'beforeEngineCall' | 'targetLang'
>;

type JobStart = Extract<C2B, { type: 'job/start' }>;
type SegmentsRequest = Extract<C2B, { type: 'segments/request' }>;
type Send = (message: B2C) => void;

interface Job {
  jobId: string;
  tabId: number;
  style: Style;
  doc: DocPayload;
  controller: AbortController;
  pipeline: Promise<Pipeline>;
}

const DEFAULT_MAX_CONCURRENT_BATCHES = 3;

/** FIFO semaphore with two priority lanes. */
function createLimiter(max: number) {
  let active = 0;
  const lanes = { viewport: [] as Array<() => void>, background: [] as Array<() => void> };
  const next = () => {
    const run = lanes.viewport.shift() ?? lanes.background.shift();
    if (run) {
      active += 1;
      run();
    }
  };
  const acquire = (
    priority: Exclude<Priority, 'selection'>,
    signal: AbortSignal,
  ): Promise<void> => {
    if (active < max) {
      active += 1;
      return Promise.resolve();
    }
    if (signal.aborted) return Promise.reject(new EngineError('aborted', 'aborted'));
    return new Promise((resolve, reject) => {
      // The listener goes when the slot comes, so a long job's signal doesn't collect them.
      const onAbort = () => {
        const lane = lanes[priority];
        const index = lane.indexOf(entry);
        if (index >= 0) {
          lane.splice(index, 1);
          reject(new EngineError('aborted', 'aborted'));
        }
      };
      const entry = () => {
        signal.removeEventListener('abort', onAbort);
        resolve();
      };
      lanes[priority].push(entry);
      signal.addEventListener('abort', onAbort, { once: true });
    });
  };
  const release = () => {
    active -= 1;
    next();
  };
  return {
    acquire,
    release,
    /** Runs `fn` inside the gate, bound to `signal`. */
    gate(signal: AbortSignal): Limit {
      return async (priority, fn, callSignal) => {
        // The reader is waiting for a selection: never queue it behind the page's batches.
        if (priority === 'selection') return fn();
        await acquire(priority, callSignal ?? signal);
        try {
          return await fn();
        } finally {
          release();
        }
      };
    },
    get active() {
      return active;
    },
  };
}

/** One-off selections get this long before they are abandoned. */
export const SELECTION_TIMEOUT_MS = 60_000;

export type SelectionResult = { ok: true; translated: string } | { ok: false; error: EngineError };

export interface JobManager {
  start(tabId: number, message: JobStart): void;
  /**
   * Translates a selection. Inside a page that is being translated, the job's
   * pipeline is reused (its brief and glossary apply); otherwise a one-off pipeline uses the
   * surrounding paragraph as context, without a Pass 1. `onPartial` sees the text while it is
   * written; `signal` cancels just this call.
   */
  translateSelection(
    tabId: number,
    input: { text: string; context: string; url: string; title: string },
    options?: { signal?: AbortSignal; onPartial?: (text: string) => void },
  ): Promise<SelectionResult>;
  request(tabId: number, message: SegmentsRequest, send: Send): Promise<void>;
  stop(tabId: number, jobId?: string): void;
  has(tabId: number): boolean;
}

export function createJobManager(deps: {
  /** The engine for a new job (reads settings). May throw EngineError('not_configured'). */
  engine: () => TranslationEngine | Promise<TranslationEngine>;
  log: Logger;
  /** What this manager's jobs translate; a page by default. */
  medium?: Medium;
  firstMention?: () => boolean | Promise<boolean>;
  maxConcurrentBatches?: number;
  firstScreenTimeoutMs?: number;
  backoffMs?: number[];
  onJobError?: (tabId: number, error: EngineError) => void;
  onUsage?: (tabId: number, usage: Usage, pass: 'brief' | 'translate', url: string) => void;
  /** Per-document additions: cache, the user's terms for the site, limits. */
  extras?: (url: string) => Promise<PipelineExtras>;
}): JobManager {
  const jobs = new Map<number, Job>();
  const limiter = createLimiter(deps.maxConcurrentBatches ?? DEFAULT_MAX_CONCURRENT_BATCHES);

  const stop = (tabId: number, jobId?: string) => {
    const job = jobs.get(tabId);
    if (!job || (jobId !== undefined && job.jobId !== jobId)) return;
    job.controller.abort(new DOMException('job stopped', 'AbortError'));
    jobs.delete(tabId);
    deps.log.info('job stopped', { tabId, jobId: job.jobId });
  };

  const fail = (
    send: Send,
    jobId: string,
    ids: string[],
    error: 'engine_error' | 'stopped' | 'job_not_found',
  ) => {
    for (const id of ids) send({ type: 'segment/error', jobId, id, error });
  };

  return {
    has: (tabId) => jobs.has(tabId),
    stop,
    async translateSelection(tabId, input, options = {}) {
      const segment = {
        id: 'selection#0',
        kind: classifyKind(input.text, input.text.includes('\n')),
        source: escapeText(input.text.replace(/\s+/g, ' ').trim()),
        placeholders: {},
      };
      const job = jobs.get(tabId);
      // The reader closing the bubble, or the time limit — whichever comes first. Bound to this
      // call only, also when it runs on the page's own pipeline (its terms and brief apply).
      const signal = AbortSignal.any([
        AbortSignal.timeout(SELECTION_TIMEOUT_MS),
        ...(options.signal ? [options.signal] : []),
      ]);
      try {
        const pipeline = job
          ? await job.pipeline
          : createPipeline({
              ...(await (deps.extras?.(input.url) ?? Promise.resolve({}))),
              engine: await deps.engine(),
              doc: {
                url: input.url,
                title: input.title,
                outline: [],
                mainText: input.context,
                lang: '',
              },
              style: 'faithful',
              firstMention: false,
              skipBrief: true,
              log: deps.log,
              signal,
              ...(deps.backoffMs ? { backoffMs: deps.backoffMs } : {}),
              onUsage: (usage, pass) => deps.onUsage?.(tabId, usage, pass, input.url),
            });
        let translated: string | undefined;
        await pipeline.translate(
          [segment],
          'selection',
          (event) => {
            if (signal.aborted) return;
            if (event.type === 'result') translated = toPlainText(event.result.translated);
            else if (event.type === 'partial') options.onPartial?.(toPlainText(event.text));
          },
          { signal },
        );
        return translated
          ? { ok: true, translated }
          : { ok: false, error: new EngineError('invalid_output', 'no translation') };
      } catch (error) {
        return { ok: false, error: toEngineError(error) };
      }
    },
    start(tabId, message) {
      const existing = jobs.get(tabId);
      if (existing?.jobId === message.jobId) return; // duplicate announcement: keep the job
      if (existing) stop(tabId);
      const controller = new AbortController();
      const pipeline = (async () => {
        const [engine, firstMention, extras] = await Promise.all([
          deps.engine(),
          message.mode === 'split' ? false : (deps.firstMention?.() ?? true),
          deps.extras?.(message.doc.url) ?? Promise.resolve({}),
        ]);
        return createPipeline({
          ...extras,
          engine,
          doc: message.doc,
          ...(deps.medium ? { medium: deps.medium } : {}),
          style: message.style,
          firstMention,
          log: deps.log,
          signal: controller.signal,
          limit: limiter.gate(controller.signal),
          ...(deps.firstScreenTimeoutMs !== undefined
            ? { firstScreenTimeoutMs: deps.firstScreenTimeoutMs }
            : {}),
          ...(deps.backoffMs ? { backoffMs: deps.backoffMs } : {}),
          onUsage: (usage, pass) => deps.onUsage?.(tabId, usage, pass, message.doc.url),
        });
      })();
      pipeline.catch(() => {}); // surfaced on the first request
      jobs.set(tabId, {
        jobId: message.jobId,
        tabId,
        style: message.style,
        doc: message.doc,
        controller,
        pipeline,
      });
      deps.log.info('job started', {
        tabId,
        jobId: message.jobId,
        mode: message.mode,
        mainTextChars: message.doc.mainText.length,
      });
    },
    async request(tabId, message, send) {
      const job = jobs.get(tabId);
      const ids = message.segments.map((s) => s.id);
      if (!job || job.jobId !== message.jobId) {
        fail(send, message.jobId, ids, 'job_not_found');
        return;
      }
      const answered = new Set<string>();
      try {
        const pipeline = await job.pipeline;
        await pipeline.translate(message.segments, message.priority, (event) => {
          if (job.controller.signal.aborted || event.type === 'partial') return;
          const id = event.type === 'result' ? event.result.id : event.id;
          answered.add(id);
          if (event.type === 'result')
            send({ type: 'segment/result', jobId: job.jobId, result: event.result });
          else send({ type: 'segment/error', jobId: job.jobId, id, error: event.error });
        });
      } catch (error) {
        const engineError = toEngineError(error);
        if (engineError.kind === 'aborted' || job.controller.signal.aborted) return;
        if (isFatal(engineError)) {
          deps.log.warn('job stopped by engine error', {
            tabId,
            kind: engineError.kind,
            status: engineError.status,
          });
          // e.g. not configured (no pipeline at all): answer whatever is still open.
          fail(
            send,
            job.jobId,
            ids.filter((id) => !answered.has(id)),
            'stopped',
          );
          stop(tabId, job.jobId);
          deps.onJobError?.(tabId, engineError);
        } else {
          deps.log.warn('batch failed', { tabId, kind: engineError.kind });
        }
      }
    },
  };
}
