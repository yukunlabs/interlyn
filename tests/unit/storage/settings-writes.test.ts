import { beforeEach, expect, it, vi } from 'vitest';
import { browser } from 'wxt/browser';

import { updateFromOptions, updateSettings } from '../../../src/background/settings-writer';
import { withSiteRule } from '../../../src/storage/settings';
import { loadSettings } from '../../../src/storage/settings-store';

beforeEach(() => browser.storage.local.clear());

it('applies overlapping changes to the last committed settings, including legacy partial settings', async () => {
  await browser.storage.local.set({
    settings: { openai: { apiKey: 'local-key' }, sites: { always: ['old.example'] } },
  });
  await Promise.all([
    updateSettings((s) => ({ ...s, learningMode: !s.learningMode })),
    updateSettings((s) => withSiteRule(s, 'a.example', 'always')),
    updateSettings((s) => withSiteRule(s, 'b.example', 'always')),
    updateFromOptions({ kind: 'remove-site', list: 'always', host: 'old.example' }),
    updateFromOptions({ kind: 'edit', patch: { openai: { model: 'new-model' } } }),
  ]);
  expect(await loadSettings()).toMatchObject({
    learningMode: true,
    sites: { always: ['a.example', 'b.example'] },
    openai: { apiKey: 'local-key', model: 'new-model' },
  });
});

it('continues with queued edits after a storage write fails', async () => {
  vi.spyOn(browser.storage.local, 'set').mockRejectedValueOnce(new Error('write failed'));
  const failed = updateSettings((s) => ({ ...s, dailyTokenLimit: 10 }));
  const following = updateSettings((s) => ({ ...s, learningMode: true }));
  await expect(failed).rejects.toThrow('write failed');
  await following;
  expect(await loadSettings()).toMatchObject({ dailyTokenLimit: 0, learningMode: true });
});
