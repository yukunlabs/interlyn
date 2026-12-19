/**
 * Content-script side of the content ⇄ background Port.
 *
 * An idle service worker can be recycled even with an open port. When disconnected, the
 * next `send` opens a new Port (which wakes the worker), and `onReconnect` lets the session
 * re-announce its job before anything else is sent.
 *
 */

import type { Logger } from '../shared/log';
import type { B2C, C2B, TypedPort } from '../shared/messages';
import { randomId } from '../shared/random-id';

export interface BackgroundLink {
  /** Opens the Port if needed, then pings (used once at startup to prove the channel). */
  ensureConnected(): void;
  /** Sends a message, reconnecting first if the Port was closed. False if that failed. */
  send(message: C2B): boolean;
  /** Subscribes to background messages (kept across reconnects). */
  onMessage(handler: (message: B2C) => void): () => void;
  /** Runs right after a RE-connection (not the first connection), before the pending send. */
  setOnReconnect(handler: () => void): void;
  /** Closes the Port for good. */
  dispose(): void;
  readonly connected: boolean;
}

export function createBackgroundLink(deps: {
  connect: () => TypedPort<B2C, C2B>;
  log: Logger;
  /**
   * False once the extension was reloaded or updated: this (orphaned) script can no longer reach
   * the extension. Checking it lets the caller retire the script quietly (WXT's `ctx.isValid`)
   * instead of failing a connect on every scroll.
   */
  isContextValid?: () => boolean;
  newNonce?: () => string;
  now?: () => number;
}): BackgroundLink {
  const newNonce = deps.newNonce ?? randomId;
  const now = deps.now ?? (() => performance.now());

  let port: TypedPort<B2C, C2B> | null = null;
  let everConnected = false;
  let disposed = false;
  let openedAt = 0;
  let onReconnect: (() => void) | null = null;
  const handlers = new Set<(message: B2C) => void>();
  const pendingPings = new Map<string, number>();

  let retired = false;
  /** Checks the extension is still there; once it is not, this script retires for good. */
  const retiredByReload = (): boolean => {
    if (retired) return true;
    if (!deps.isContextValid || deps.isContextValid()) return false;
    retired = disposed = true;
    deps.log.info('extension was reloaded or updated; this page script has retired');
    return true;
  };

  const open = (): TypedPort<B2C, C2B> | null => {
    let current: TypedPort<B2C, C2B>;
    try {
      current = deps.connect();
    } catch (error) {
      // "Extension context invalidated" after an extension reload/update.
      deps.log.warn('cannot connect to background', { error: String(error) });
      return null;
    }
    openedAt = now();
    current.onMessage((message) => {
      if (message.type === 'pong') {
        const sentAt = pendingPings.get(message.nonce);
        if (sentAt === undefined) return;
        pendingPings.delete(message.nonce);
        deps.log.info('pong received', {
          roundTripMs: Math.round(now() - sentAt),
          workerInstanceId: message.worker.instanceId,
        });
        return;
      }
      for (const handler of handlers) handler(message);
    });
    current.onDisconnect((error) => {
      if (port === current) port = null;
      pendingPings.clear();
      deps.log.info('port disconnected', {
        openForSeconds: Math.round((now() - openedAt) / 1000),
        ...(error ? { error } : {}),
      });
      // A reload or update closes the Port too. Retire now, which restores the page (reading
      // `ctx.isValid` runs the script's cleanup), not at the next send: that may never come, and
      // the extension may meanwhile inject a new instance next to this one.
      retiredByReload();
    });
    deps.log.info('port connected');
    return current;
  };

  /** Returns an open port, (re)connecting if needed. */
  const ensurePort = (): TypedPort<B2C, C2B> | null => {
    if (disposed) return null;
    if (port?.connected) return port;
    if (retiredByReload()) return null;
    port = open();
    if (!port) return null;
    const reconnected = everConnected;
    everConnected = true;
    if (reconnected) onReconnect?.();
    return port?.connected ? port : null;
  };

  return {
    get connected() {
      return port?.connected === true;
    },
    ensureConnected() {
      const current = ensurePort();
      if (!current) return;
      const nonce = newNonce();
      pendingPings.set(nonce, now());
      if (!current.post({ type: 'ping', nonce })) {
        pendingPings.delete(nonce);
        deps.log.warn('ping failed: port closed');
      }
    },
    send(message) {
      const current = ensurePort();
      return current ? current.post(message) : false;
    },
    onMessage(handler) {
      handlers.add(handler);
      return () => handlers.delete(handler);
    },
    setOnReconnect(handler) {
      onReconnect = handler;
    },
    dispose() {
      disposed = true;
      port?.disconnect();
      port = null;
      pendingPings.clear();
      handlers.clear();
    },
  };
}
