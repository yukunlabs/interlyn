/**
 * Tracks the Port each tab's content script holds open to the background, answers pings, and
 * lets callers wait for a tab's first ping (used to confirm a fresh injection end-to-end).
 *
 * Kept free of `browser.*` so it can be unit-tested with fake ports.
 */

import type { Logger } from '../shared/log';
import type { B2C, C2B, TabConnectResult, TypedPort, WorkerInfo } from '../shared/messages';

type ContentPort = TypedPort<C2B, B2C>;

export interface PingWaiter {
  promise: Promise<void>;
  cancel(): void;
}

export interface ContentConnections {
  readonly size: number;
  /** Tabs whose content script holds an open Port. */
  tabIds(): number[];
  has(tabId: number): boolean;
  accept(port: ContentPort, tabId: number): void;
  /** Sends to the tab's content script; false if it has no open Port. */
  send(tabId: number, message: B2C): boolean;
  /** Resolves on the next ping from `tabId`; rejects after `timeoutMs`. */
  waitForPing(tabId: number, timeoutMs: number): PingWaiter;
}

type NonPing = Exclude<C2B, { type: 'ping' }>;

export function createContentConnections(deps: {
  worker: WorkerInfo;
  log: Logger;
  /** Everything except ping is handed to the job layer. */
  onMessage?: (tabId: number, message: NonPing, reply: (message: B2C) => void) => void;
  /** The tab's content script went away (navigation, tab closed, re-injection). */
  onDisconnect?: (tabId: number) => void;
}): ContentConnections {
  const ports = new Map<number, ContentPort>();
  const waiters = new Map<number, Set<() => void>>();

  const resolveWaiters = (tabId: number) => {
    const set = waiters.get(tabId);
    if (!set) return;
    waiters.delete(tabId);
    for (const resolve of set) resolve();
  };

  return {
    get size() {
      return ports.size;
    },
    tabIds() {
      return [...ports.keys()].filter((tabId) => ports.get(tabId)?.connected === true);
    },
    has(tabId) {
      return ports.get(tabId)?.connected === true;
    },
    send(tabId, message) {
      return ports.get(tabId)?.post(message) ?? false;
    },
    accept(port, tabId) {
      const previous = ports.get(tabId);
      if (previous && previous !== port) previous.disconnect();
      ports.set(tabId, port);
      deps.log.info('content port connected', { tabId, connectedTabs: ports.size });

      port.onMessage((message) => {
        if (message.type === 'ping') {
          port.post({ type: 'pong', nonce: message.nonce, worker: deps.worker });
          deps.log.info('ping → pong', { tabId });
          resolveWaiters(tabId);
          return;
        }
        deps.onMessage?.(tabId, message, (reply) => port.post(reply));
      });
      port.onDisconnect((error) => {
        if (ports.get(tabId) === port) {
          ports.delete(tabId);
          deps.onDisconnect?.(tabId);
        }
        deps.log.info('content port disconnected', {
          tabId,
          connectedTabs: ports.size,
          ...(error ? { error } : {}),
        });
      });
    },
    waitForPing(tabId, timeoutMs) {
      let cancel = () => {};
      const promise = new Promise<void>((resolve, reject) => {
        const set = waiters.get(tabId) ?? new Set<() => void>();
        waiters.set(tabId, set);
        const done = () => {
          clearTimeout(timer);
          resolve();
        };
        const timer = setTimeout(() => {
          set.delete(done);
          if (set.size === 0 && waiters.get(tabId) === set) waiters.delete(tabId);
          reject(new Error(`no ping from tab ${tabId} within ${timeoutMs}ms`));
        }, timeoutMs);
        set.add(done);
        cancel = () => {
          clearTimeout(timer);
          set.delete(done);
          if (set.size === 0 && waiters.get(tabId) === set) waiters.delete(tabId);
        };
      });
      return { promise, cancel: () => cancel() };
    },
  };
}

/**
 * Ensures the content script runs in `tabId` and has round-tripped a ping over its Port.
 * The waiter is registered *before* injecting so a fast ping cannot be missed.
 */
export async function connectTab(
  tabId: number,
  deps: {
    connections: ContentConnections;
    inject: (tabId: number) => Promise<void>;
    timeoutMs: number;
  },
): Promise<TabConnectResult> {
  if (deps.connections.has(tabId)) return { ok: true, alreadyConnected: true };

  const waiter = deps.connections.waitForPing(tabId, deps.timeoutMs);
  // Avoid an unhandled rejection if injection fails and we return before awaiting the waiter.
  waiter.promise.catch(() => {});
  try {
    await deps.inject(tabId);
  } catch (error) {
    waiter.cancel();
    return { ok: false, reason: 'inject_failed', message: errorMessage(error) };
  }
  try {
    await waiter.promise;
    return { ok: true, alreadyConnected: false };
  } catch (error) {
    return { ok: false, reason: 'timeout', message: errorMessage(error) };
  }
}

/** {@link connectTab} with concurrent calls for the same tab collapsed into one. */
export function createTabConnector(
  deps: Parameters<typeof connectTab>[1],
): (tabId: number) => Promise<TabConnectResult> {
  const inFlight = new Map<number, Promise<TabConnectResult>>();
  return (tabId) => {
    const existing = inFlight.get(tabId);
    if (existing) return existing;
    const attempt = connectTab(tabId, deps).finally(() => inFlight.delete(tabId));
    inFlight.set(tabId, attempt);
    return attempt;
  };
}

function errorMessage(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}
