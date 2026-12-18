/** A Port with typed, validated messages (both ends of every long-lived channel). */

import { browser, type Browser } from 'wxt/browser';

const isRecord = (value: unknown): value is Record<string, unknown> =>
  typeof value === 'object' && value !== null;

/** The subset of `Browser.runtime.Port` the helpers rely on (lets tests pass a fake). */
export type PortLike = Pick<
  Browser.runtime.Port,
  'name' | 'sender' | 'postMessage' | 'disconnect' | 'onMessage' | 'onDisconnect'
>;

export interface TypedPort<In, Out> {
  readonly name: string;
  readonly sender: Browser.runtime.MessageSender | undefined;
  /** Sends a message. Returns false (instead of throwing) if the port is already closed. */
  post(message: Out): boolean;
  /** Subscribes to validated incoming messages; invalid ones are dropped. Returns unsubscribe. */
  onMessage(handler: (message: In) => void): () => void;
  /** Fires once when the other end goes away. `error` is chrome.runtime.lastError's message. */
  onDisconnect(handler: (error: string | undefined) => void): () => void;
  disconnect(): void;
  readonly connected: boolean;
}

export interface WrapPortOptions<In> {
  isIncoming: (value: unknown) => value is In;
  /** Called with the rejected value's `type` (never the full payload: it may contain page text). */
  onInvalidMessage?: (type: string) => void;
  /** Reads chrome.runtime.lastError after a disconnect. Injected for tests. */
  readLastError?: () => string | undefined;
}

function defaultReadLastError(): string | undefined {
  // Reading lastError inside onDisconnect also silences "Unchecked runtime.lastError" warnings.
  // `runtime` is gone when the Port closed because the extension was reloaded or updated.
  try {
    return browser.runtime?.lastError?.message;
  } catch {
    return undefined;
  }
}

/**
 * Cleanup never throws: in a script orphaned by an extension reload or update, Port methods may
 * ("Extension context invalidated"), and whatever cleanup follows must still run.
 */
function quietly(cleanup: () => void): void {
  try {
    cleanup();
  } catch {
    // the Port is gone either way
  }
}

/** A log-safe label for a rejected message: `type` may be page-controlled, so only echo it when
 * it looks like one of our identifiers. */
export function describeType(value: unknown): string {
  if (!isRecord(value)) return typeof value;
  if (typeof value.type !== 'string') return 'object without type';
  return /^[a-z0-9/_-]{1,40}$/i.test(value.type) ? value.type : 'malformed type';
}

export function wrapPort<In, Out>(
  port: PortLike,
  options: WrapPortOptions<In>,
): TypedPort<In, Out> {
  const readLastError = options.readLastError ?? defaultReadLastError;
  let connected = true;

  const markClosed = () => {
    connected = false;
  };
  port.onDisconnect.addListener(markClosed);

  return {
    name: port.name,
    sender: port.sender,
    get connected() {
      return connected;
    },
    post(message) {
      if (!connected) return false;
      try {
        port.postMessage(message);
        return true;
      } catch {
        // "Attempting to use a disconnected port object": the other side is gone.
        connected = false;
        return false;
      }
    },
    onMessage(handler) {
      const listener = (raw: unknown) => {
        if (options.isIncoming(raw)) handler(raw);
        else options.onInvalidMessage?.(describeType(raw));
      };
      port.onMessage.addListener(listener);
      return () => quietly(() => port.onMessage.removeListener(listener));
    },
    onDisconnect(handler) {
      const listener = () => {
        connected = false;
        handler(readLastError());
      };
      port.onDisconnect.addListener(listener);
      return () => quietly(() => port.onDisconnect.removeListener(listener));
    },
    disconnect() {
      if (!connected) return;
      connected = false;
      quietly(() => port.disconnect());
    },
  };
}
