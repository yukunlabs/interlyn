import { providerUrlProblem } from '../../shared/provider-url';
import { EngineError } from './errors';

/**
 * How long a server may take to start answering. Generous, because a local model may have to load
 * first; without any limit, a request that is never answered keeps its concurrency slot for good.
 */
const ANSWER_TIMEOUT_MS = 120_000;

/** Keep credentials and request bodies on the provider origin selected by the reader. */
export function createProviderFetch(
  baseUrl: string,
  send: typeof fetch = (...args) => fetch(...args),
  answerTimeoutMs = ANSWER_TIMEOUT_MS,
): typeof fetch {
  const problem = providerUrlProblem(baseUrl);
  if (problem) throw new EngineError('not_configured', problem, { userText: problem });
  const origin = new URL(baseUrl).origin;
  return async (input, init) => {
    const url = new URL(typeof input === 'string' || input instanceof URL ? input : input.url);
    if (url.origin !== origin) throw new EngineError('bad_request', 'Unexpected provider origin.');
    const unanswered = new AbortController();
    const timer = setTimeout(
      () => unanswered.abort(new EngineError('network', 'no answer')),
      answerTimeoutMs,
    );
    const signal = init?.signal
      ? AbortSignal.any([init.signal, unanswered.signal])
      : unanswered.signal;
    try {
      return await send(input, { ...init, redirect: 'error', signal });
    } finally {
      clearTimeout(timer);
    }
  };
}
