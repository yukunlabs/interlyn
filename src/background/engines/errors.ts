/**
 * Common error categories let the pipeline retry transient failures and stop on quota,
 * authentication, rate-limit and request errors across providers.
 */

import type { Usage } from './types';

export type EngineErrorKind =
  | 'not_configured'
  | 'auth'
  | 'rate_limit'
  | 'quota'
  | 'bad_request'
  | 'refusal'
  | 'network'
  | 'server'
  | 'aborted'
  | 'invalid_output';

export class EngineError extends Error {
  readonly kind: EngineErrorKind;
  readonly status: number | undefined;
  readonly retryAfterMs: number | undefined;
  /** Engine-specific explanation shown instead of the generic message. */
  readonly userText: string | undefined;
  /** Tokens spent although the answer was unusable. */
  readonly usage: Usage | undefined;

  constructor(
    kind: EngineErrorKind,
    message: string,
    options: { status?: number; retryAfterMs?: number; userText?: string; usage?: Usage } = {},
  ) {
    super(message);
    this.name = 'EngineError';
    this.kind = kind;
    this.status = options.status;
    this.retryAfterMs = options.retryAfterMs;
    this.userText = options.userText;
    this.usage = options.usage;
  }
}

/** Retry transient network or server failures with exponential backoff. */
export const isTransient = (error: EngineError) =>
  error.kind === 'network' || error.kind === 'server';

/** Stops the whole job and is reported to the user. */
export const isFatal = (error: EngineError) =>
  error.kind === 'not_configured' ||
  error.kind === 'auth' ||
  error.kind === 'rate_limit' ||
  error.kind === 'quota' ||
  error.kind === 'bad_request';

const isTimeout = (reason: unknown) =>
  reason instanceof DOMException && reason.name === 'TimeoutError';
const timedOut = () =>
  new EngineError('network', 'timed out', {
    userText: 'The translation service took too long to answer. Try again.',
  });

/** Why `signal` ended the work: its time limit (worth telling the reader) or a cancellation. */
export const endedBy = (signal: AbortSignal): EngineError =>
  isTimeout(signal.reason) ? timedOut() : new EngineError('aborted', 'aborted');

export function toEngineError(error: unknown): EngineError {
  if (error instanceof EngineError) return error;
  if (error instanceof DOMException && error.name === 'AbortError')
    return new EngineError('aborted', 'aborted');
  if (isTimeout(error)) return timedOut();
  if (error instanceof TypeError) return new EngineError('network', error.message); // fetch: network failure
  return new EngineError('server', error instanceof Error ? error.message : String(error));
}

/**
 * A provider's error text as the reader sees it: short, and without diagnostics such as request
 * ids (those stay in the logs).
 */
export function readableDetail(message: string): string {
  return message.replace(/\s*\(request id [^)]*\)/gi, '').slice(0, 200);
}

export function userMessage(error: EngineError): string {
  if (error.userText) return error.userText;
  switch (error.kind) {
    case 'not_configured':
      return 'Configure a translation engine in Settings. Enter an API key and model.';
    case 'auth':
      return 'The API key is invalid or lacks permission. Check it in Settings.';
    case 'rate_limit':
      return 'The provider rate limit was reached. Try again later.';
    case 'quota':
      return 'The provider quota has been reached. Check your account balance and usage limits.';
    case 'bad_request':
      return `The provider rejected the request (HTTP ${error.status ?? '?'}). ${readableDetail(error.message)}`;
    case 'refusal':
      return 'The model declined to translate this passage.';
    case 'network':
      return 'The network connection failed.';
    case 'server':
      return 'The translation service is temporarily unavailable.';
    case 'aborted':
      return 'Translation canceled.';
    case 'invalid_output':
      return 'The model returned an invalid response.';
  }
}
