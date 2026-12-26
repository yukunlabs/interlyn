/** Translates the captions of the video in a tab, apart from the translation of its page. */

import type { Logger } from '../shared/log';
import type { TypedPort, VideoDown, VideoUp } from '../shared/messages';
import { userMessage } from './engines/errors';
import type { TranslationEngine, Usage } from './engines/types';
import { createJobManager, type PipelineExtras } from './job-manager';
import { createWordLinker } from './word-linker';

export interface VideoService {
  accept(port: TypedPort<VideoUp, VideoDown>, tabId: number): void;
}

export function createVideoService(deps: {
  log: Logger;
  engine: () => TranslationEngine | Promise<TranslationEngine>;
  extras: (url: string) => Promise<PipelineExtras>;
  onUsage: (usage: Usage, pass: 'brief' | 'translate' | 'lookup', url: string) => void;
  /** Keeps Chrome from stopping the worker until `work` is over. */
  keepAwake: <T>(work: Promise<T>) => Promise<T>;
}): VideoService {
  const ports = new Map<number, TypedPort<VideoUp, VideoDown>>();
  const jobs = createJobManager({
    medium: 'captions',
    engine: async () => {
      const engine = await deps.engine();
      // Reading a long transcript takes a while in which nothing else happens. Stopped then, the
      // worker would start over, and the reader would pay again.
      return {
        ...engine,
        brief: (input, signal) => deps.keepAwake(engine.brief(input, signal)),
      };
    },
    extras: deps.extras,
    log: deps.log,
    firstMention: () => false,
    onUsage: (_tabId, usage, pass, url) => deps.onUsage(usage, pass, url),
    onJobError: (tabId, error) =>
      ports.get(tabId)?.post({ type: 'video/stopped', message: userMessage(error).slice(0, 500) }),
  });

  const linker = createWordLinker(deps);

  /** The job of each tab's video, for what goes beside its translation. */
  const current = new Map<
    number,
    { jobId: string; url: string; lang: string; controller: AbortController }
  >();
  const forget = (tabId: number, jobId?: string) => {
    const job = current.get(tabId);
    if (!job || (jobId !== undefined && job.jobId !== jobId)) return;
    job.controller.abort(new DOMException('job stopped', 'AbortError'));
    current.delete(tabId);
  };

  return {
    accept(port, tabId) {
      const previous = ports.get(tabId);
      ports.set(tabId, port);
      previous?.disconnect();
      port.onMessage((message) => {
        if (ports.get(tabId) !== port) return;
        if (message.type === 'job/start') {
          forget(tabId);
          const { url, lang } = message.doc;
          current.set(tabId, {
            jobId: message.jobId,
            url,
            lang,
            controller: new AbortController(),
          });
          jobs.start(tabId, message);
        } else if (message.type === 'job/stop') {
          forget(tabId, message.jobId);
          jobs.stop(tabId, message.jobId);
        } else if (message.type === 'links/request') {
          const job = current.get(tabId);
          // Subtitles work without the links: a failure costs only the highlight on hover.
          if (job?.jobId === message.jobId)
            void linker
              .link(job, message.lines, job.controller.signal, (id, pairs) =>
                port.post({ type: 'links/result', jobId: job.jobId, id, pairs }),
              )
              .catch((error: unknown) =>
                deps.log.warn('linking words failed', { error: String(error) }),
              );
        } else
          void jobs.request(tabId, message, (reply) => {
            if (reply.type === 'segment/result' || reply.type === 'segment/error') port.post(reply);
          });
      });
      port.onDisconnect(() => {
        if (ports.get(tabId) !== port) return;
        ports.delete(tabId);
        forget(tabId);
        jobs.stop(tabId);
      });
    },
  };
}
