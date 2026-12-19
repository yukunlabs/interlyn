import { beforeEach, expect, it } from 'vitest';
import { fakeBrowser } from 'wxt/testing/fake-browser';

import { waitForComplete } from '../../../src/background/browser-stores';

beforeEach(() => fakeBrowser.reset());

const open = async (url: string, status: 'loading' | 'complete') => {
  const tab = await fakeBrowser.tabs.create({ url });
  Object.assign(tab, { status });
  fakeBrowser.tabs.get = () => Promise.resolve(tab);
  return tab;
};
const state = (wait: Promise<void>) =>
  Promise.race([
    wait.then(() => 'ready'),
    new Promise((done) => setTimeout(() => done('waiting'), 5)),
  ]);

it('goes ahead when the address led somewhere else', async () => {
  const tab = await open('https://x.dev/old', 'loading');
  const wait = waitForComplete(tab.id!, 'https://x.dev/old');
  expect(await state(wait)).toBe('waiting');
  Object.assign(tab, { url: 'https://x.dev/new', status: 'complete' });
  await fakeBrowser.tabs.onUpdated.trigger(tab.id!, { status: 'complete' }, tab);
  expect(await state(wait)).toBe('ready');
});

it('does not wait for a tab the reader closed', async () => {
  const tab = await open('https://x.dev/', 'loading');
  const wait = waitForComplete(tab.id!, 'https://x.dev/');
  expect(await state(wait)).toBe('waiting');
  await fakeBrowser.tabs.onRemoved.trigger(tab.id!, { windowId: 1, isWindowClosing: false });
  expect(await state(wait)).toBe('ready');
});
