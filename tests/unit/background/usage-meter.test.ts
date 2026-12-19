import 'fake-indexeddb/auto';

import { beforeEach, expect, it, vi } from 'vitest';
import { browser } from 'wxt/browser';

import { createUsageMeter } from '../../../src/background/usage-meter';
import { InterlynDb } from '../../../src/storage/db';

beforeEach(() => browser.storage.local.clear());

it('records each call under the model that answered it', async () => {
  await browser.storage.local.set({
    settings: { engine: 'anthropic', anthropic: { model: 'small', briefModel: 'large' } },
  });
  const db = new InterlynDb('usage-meter');
  const usage = createUsageMeter({ db, log: { info: () => {}, warn: () => {} } });
  for (const pass of ['brief', 'translate', 'lookup'] as const)
    usage.record(pass, { input: 1, output: 1, cached: 0 }, 'https://x.dev/');
  await vi.waitFor(async () => expect(await db.usage.count()).toBe(3));
  const rows = await db.usage.toArray();
  expect(Object.fromEntries(rows.map((row) => [row.pass, row.model]))).toEqual({
    brief: 'large',
    translate: 'small',
    lookup: 'small',
  });
});
