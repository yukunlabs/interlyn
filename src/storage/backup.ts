/** Portable settings, glossary and vocabulary. Provider credentials stay in browser storage. */

import { lookupEntrySchema } from '../core/prompt/lookup';
import { withoutCredentials } from '../shared/provider-url';
import type { InterlynDb } from './db';
import { normalizeSettings, type Settings } from './settings';
import { withLocalKeys } from './settings-patch';
import { exportGlossary, importGlossary, restoreWord } from './stores';

const BACKUP_FORMAT = 'interlyn-backup';

export async function exportBackup(db: InterlynDb, settings: Settings): Promise<string> {
  const safe: Settings = {
    ...settings,
    openai: {
      ...settings.openai,
      apiKey: '',
      baseUrl: withoutCredentials(settings.openai.baseUrl),
    },
    anthropic: {
      ...settings.anthropic,
      apiKey: '',
      baseUrl: withoutCredentials(settings.anthropic.baseUrl),
    },
  };
  const glossary = (JSON.parse(await exportGlossary(db)) as { terms: unknown[] }).terms;
  const vocabulary = (await db.vocabulary.toArray()).map(
    ({ entry, sentence, url, title, addedAt, hits }) => ({
      entry,
      sentence,
      url,
      title,
      addedAt,
      hits,
    }),
  );
  return JSON.stringify(
    {
      format: BACKUP_FORMAT,
      version: 1,
      exportedAt: new Date().toISOString(),
      settings: safe,
      glossary,
      vocabulary,
    },
    null,
    2,
  );
}

/** Restores a backup; returns the merged settings (keys of `current` kept) and counts. */
export async function importBackup(
  db: InterlynDb,
  json: string,
  current: Settings,
): Promise<{ settings: Settings; terms: number; words: number }> {
  const data = JSON.parse(json) as Record<string, unknown> | null;
  if (data?.format !== BACKUP_FORMAT) throw new Error('not an Interlyn backup');
  const settings = withLocalKeys(normalizeSettings(data.settings), current);
  const glossary: unknown[] = Array.isArray(data.glossary) ? data.glossary : [];
  const vocabulary: unknown[] = Array.isArray(data.vocabulary) ? data.vocabulary : [];
  return db.transaction('rw', db.glossary, db.vocabulary, async () => {
    const terms = await importGlossary(db, JSON.stringify(glossary));
    let words = 0;
    for (const row of vocabulary) {
      if (typeof row !== 'object' || row === null) continue;
      const { entry, sentence, url, title, addedAt, hits } = row as Record<string, unknown>;
      const parsed = lookupEntrySchema.safeParse(entry);
      if (!parsed.success) continue;
      await restoreWord(db, {
        entry: parsed.data,
        sentence: typeof sentence === 'string' ? sentence.slice(0, 500) : '',
        // Only web pages: the book renders it as a link.
        url: typeof url === 'string' && /^https?:\/\//.test(url) ? url.slice(0, 2_000) : '',
        title: typeof title === 'string' ? title.slice(0, 300) : '',
        hits: Number.isInteger(hits) && (hits as number) > 0 ? (hits as number) : 1,
        addedAt: typeof addedAt === 'number' && Number.isFinite(addedAt) ? addedAt : Date.now(),
      });
      words += 1;
    }
    return { settings, terms, words };
  });
}
