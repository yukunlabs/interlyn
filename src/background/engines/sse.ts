/** Server-sent events: shared by the fetch-based transports. */

import { EngineError } from './errors';

/**
 * A stream that sends nothing for this long is stalled (a proxy holding it, a local model that
 * never answers): give the concurrency slot back and let the pipeline retry. Generous, because a
 * reasoning model may think quietly before its first token.
 */
export const STREAM_IDLE_MS = 120_000;

/** Rejects when `next` takes longer than `idleMs`. */
function withinLimit<T>(next: Promise<T>, idleMs: number): Promise<T> {
  let timer: ReturnType<typeof setTimeout> | undefined;
  const stalled = new Promise<never>((_, reject) => {
    timer = setTimeout(() => reject(new EngineError('network', 'stream stalled')), idleMs);
  });
  return Promise.race([next, stalled]).finally(() => clearTimeout(timer));
}

/** The items of `source`, unless it stalls; `source` is closed when the reading ends early. */
export async function* withIdleLimit<T>(
  source: AsyncIterable<T>,
  idleMs = STREAM_IDLE_MS,
): AsyncGenerator<T> {
  const items = source[Symbol.asyncIterator]();
  try {
    for (;;) {
      const item = await withinLimit(items.next(), idleMs);
      if (item.done) return;
      yield item.value;
    }
  } finally {
    void items.return?.();
  }
}

/** Splits an SSE byte stream into `data:` payloads, one per line as every chat API sends them. */
export async function* sseData(
  body: ReadableStream<Uint8Array>,
  idleMs = STREAM_IDLE_MS,
): AsyncGenerator<string> {
  const reader = body.getReader();
  const decoder = new TextDecoder(); // streaming mode keeps multi-byte characters intact
  let buffer = '';
  try {
    for (;;) {
      const { value, done } = await withinLimit(reader.read(), idleMs);
      if (done) break;
      buffer += decoder.decode(value, { stream: true });
      const lines = buffer.split(/\r?\n/);
      buffer = lines.pop() ?? '';
      for (const line of lines) {
        if (line.startsWith('data:')) yield line.slice(5).trim();
      }
    }
    if (buffer.startsWith('data:')) yield buffer.slice(5).trim();
  } finally {
    // Also when the caller stops early (end marker, stall, error): close the connection.
    void reader.cancel().catch(() => {});
    reader.releaseLock();
  }
}
