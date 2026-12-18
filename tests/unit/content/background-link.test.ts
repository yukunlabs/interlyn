/** The content side of the content ⇄ background Port, against the real background connections. */
import { describe, expect, it, vi } from 'vitest';

import { createContentConnections } from '../../../src/background/content-connections';
import { createBackgroundLink } from '../../../src/content/background-link';
import type { Logger } from '../../../src/shared/log';
import { isB2C, isC2B, wrapPort, type B2C, type C2B } from '../../../src/shared/messages';
import { createPortPair, flushPorts, type FakePort } from '../helpers/fake-port';

const worker = { instanceId: 'worker-1', startedAt: 1000 };
const silentLog = () => ({ info: vi.fn<Logger['info']>(), warn: vi.fn<Logger['warn']>() });

function setup(options: { isContextValid?: () => boolean } = {}) {
  const connections = createContentConnections({ worker, log: silentLog() });
  const ports: FakePort[] = []; // content ends, one per connection
  const log = silentLog();
  const link = createBackgroundLink({
    log,
    ...options,
    connect: () => {
      const pair = createPortPair('interlyn/content');
      ports.push(pair.content);
      const background = wrapPort<C2B, B2C>(pair.background.asPortLike(), {
        isIncoming: isC2B,
        readLastError: () => undefined,
      });
      connections.accept(background, 1);
      return wrapPort<B2C, C2B>(pair.content.asPortLike(), {
        isIncoming: isB2C,
        readLastError: () => undefined,
      });
    },
  });
  return { connections, link, ports, log };
}

describe('background link', () => {
  it('reuses the open Port, then reconnects lazily after a disconnect, re-announcing first', async () => {
    const { link, ports, log } = setup();
    const onReconnect = vi.fn(() => link.send({ type: 'job/stop', jobId: 'resume-marker' }));
    link.setOnReconnect(onReconnect);

    link.ensureConnected();
    link.ensureConnected();
    await flushPorts();
    expect(ports).toHaveLength(1);
    expect(log.info.mock.calls.filter(([m]) => m === 'pong received')).toHaveLength(2);
    expect(onReconnect).not.toHaveBeenCalled(); // the first connection is not a reconnection

    ports[0]!.simulateRemoteDisconnect(); // service worker recycled after ~30 s idle
    expect(link.connected).toBe(false);
    link.send({ type: 'job/stop', jobId: 'second' });
    expect(onReconnect).toHaveBeenCalledOnce();
    await flushPorts();
    expect(ports).toHaveLength(2);
    // On the new Port: the re-announced job first, then the message that triggered it.
    expect(ports[1]!.sent).toEqual([
      { type: 'job/stop', jobId: 'resume-marker' },
      { type: 'job/stop', jobId: 'second' },
    ]);
  });

  it('retires quietly after an extension reload or update', async () => {
    let valid = true;
    const { link, ports, log } = setup({ isContextValid: () => valid });
    link.ensureConnected();
    await flushPorts();

    ports[0]!.simulateRemoteDisconnect();
    valid = false; // what an orphaned content script sees
    expect(link.send({ type: 'job/stop', jobId: 'j' })).toBe(false);
    expect(link.send({ type: 'job/stop', jobId: 'j' })).toBe(false);
    expect(ports).toHaveLength(1); // never tries to connect again
    expect(log.warn).not.toHaveBeenCalled();
    expect(log.info.mock.calls.filter(([m]) => m.includes('retired'))).toHaveLength(1);

    // Without the check, a connect that throws ("Extension context invalidated.") is survived too.
    const throwing = createBackgroundLink({
      log: silentLog(),
      connect: () => {
        throw new Error('Extension context invalidated.');
      },
    });
    expect(throwing.send({ type: 'job/stop', jobId: 'x' })).toBe(false);
  });

  it('retires as soon as a reload closes its Port, without waiting for a send', async () => {
    let valid = true;
    const isContextValid = vi.fn(() => valid);
    const { link, ports, log } = setup({ isContextValid });
    link.ensureConnected();
    await flushPorts();

    ports[0]!.simulateRemoteDisconnect(); // the service worker went idle: still valid
    expect(log.info.mock.calls.filter(([m]) => m.includes('retired'))).toHaveLength(0);
    link.ensureConnected();
    await flushPorts();
    expect(ports).toHaveLength(2);

    valid = false; // the extension was reloaded: Chrome closes the Port
    isContextValid.mockClear();
    ports[1]!.simulateRemoteDisconnect();
    expect(isContextValid).toHaveBeenCalled(); // reading WXT's ctx.isValid restores the page
    expect(log.info.mock.calls.filter(([m]) => m.includes('retired'))).toHaveLength(1);
    expect(link.send({ type: 'job/stop', jobId: 'j' })).toBe(false);
    expect(ports).toHaveLength(2);
  });
});
