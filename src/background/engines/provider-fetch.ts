import { providerUrlProblem } from '../../shared/provider-url';
import { EngineError } from './errors';

/** Keep credentials and request bodies on the provider origin selected by the reader. */
export function createProviderFetch(
  baseUrl: string,
  send: typeof fetch = (...args) => fetch(...args),
): typeof fetch {
  const problem = providerUrlProblem(baseUrl);
  if (problem) throw new EngineError('not_configured', problem, { userText: problem });
  const origin = new URL(baseUrl).origin;
  return (input, init) => {
    const url = new URL(typeof input === 'string' || input instanceof URL ? input : input.url);
    if (url.origin !== origin) throw new EngineError('bad_request', 'Unexpected provider origin.');
    return send(input, { ...init, redirect: 'error' });
  };
}
