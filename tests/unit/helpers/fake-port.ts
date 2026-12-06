import type { Browser } from 'wxt/browser';

import type { PortLike } from '../../../src/shared/messages';

type Listener = (...args: unknown[]) => void;

class FakeEvent {
  readonly listeners = new Set<Listener>();
  addListener(listener: Listener) {
    this.listeners.add(listener);
  }
  removeListener(listener: Listener) {
    this.listeners.delete(listener);
  }
  hasListener(listener: Listener) {
    return this.listeners.has(listener);
  }
  hasListeners() {
    return this.listeners.size > 0;
  }
  emit(...args: unknown[]) {
    for (const listener of [...this.listeners]) listener(...args);
  }
}

/**
 * In-memory stand-in for `chrome.runtime.Port`. Delivery is async (microtask), like the real
 * thing. Use {@link createPortPair} for two connected ends.
 */
export class FakePort {
  readonly onMessage = new FakeEvent();
  readonly onDisconnect = new FakeEvent();
  readonly sent: unknown[] = [];
  peer: FakePort | null = null;
  closed = false;
  throwOnPost = false;

  constructor(
    readonly name: string,
    readonly sender?: Browser.runtime.MessageSender,
  ) {}

  postMessage(message: unknown) {
    if (this.closed || this.throwOnPost) {
      throw new Error('Attempting to use a disconnected port object');
    }
    this.sent.push(message);
    const peer = this.peer;
    // Real ports serialize messages; structuredClone catches non-cloneable payloads.
    const copy = structuredClone(message);
    if (peer) queueMicrotask(() => !peer.closed && peer.onMessage.emit(copy, peer));
  }

  disconnect() {
    if (this.closed) return;
    this.closed = true;
    const peer = this.peer;
    // Like Chrome: onDisconnect fires on the *other* end only.
    if (peer && !peer.closed) {
      queueMicrotask(() => {
        peer.closed = true;
        peer.onDisconnect.emit(peer);
      });
    }
  }

  /** Simulates the remote side vanishing (e.g. the service worker being terminated). */
  simulateRemoteDisconnect() {
    this.closed = true;
    this.onDisconnect.emit(this);
  }

  /** Delivers a raw message as if the other end had sent it. */
  receive(message: unknown) {
    this.onMessage.emit(message, this);
  }

  asPortLike(): PortLike {
    return this as unknown as PortLike;
  }
}

export function createPortPair(name: string, sender?: Browser.runtime.MessageSender) {
  const content = new FakePort(name);
  const background = new FakePort(name, sender);
  content.peer = background;
  background.peer = content;
  return { content, background };
}

/** Lets queued microtasks (port deliveries) run. */
export async function flushPorts(rounds = 3) {
  for (let i = 0; i < rounds; i++) await Promise.resolve();
}
