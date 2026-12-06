/** Server-sent events: shared by the fetch-based transports. */

import { EngineError } from './errors';

/**
 * A stream that sends nothing for this long is stalled (a proxy holding it, a local model that
 * never answers): give the concurrency slot back and let the pipeline retry. Generous, because a
 * reasoning model may think quietly before its first token.
 */
export const STREAM_IDLE_MS = 120_000;

/** Splits an SSE byte stream into `data:` payloads. */
export async function* sseData(
  body: ReadableStream<Uint8Array>,
  idleMs = STREAM_IDLE_MS,
): AsyncGenerator<string> {
  const reader = body.getReader();
  const decoder = new TextDecoder(); // streaming mode keeps multi-byte characters intact
  let buffer = '';
  const read = () => {
    let timer: ReturnType<typeof setTimeout> | undefined;
    const stalled = new Promise<never>((_, reject) => {
      timer = setTimeout(() => reject(new EngineError('network', 'stream stalled')), idleMs);
    });
    return Promise.race([reader.read(), stalled]).finally(() => clearTimeout(timer));
  };
  try {
    for (;;) {
      const { value, done } = await read().catch(async (error: unknown) => {
        await reader.cancel().catch(() => {});
        throw error;
      });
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
    reader.releaseLock();
  }
}
