/**
 * Typed access to the local database (src/storage/db.ts): translation / brief cache with LRU,
 * user glossary, usage totals. Small functions over Dexie, unit-tested with fake-indexeddb.
 */

import { normalizeTerm, type GlossaryTerm } from '../core/glossary';
import type { DocBrief } from '../core/prompt/brief';
import type { LookupEntry } from '../core/prompt/lookup';
import {
  dayOf,
  GLOBAL_SCOPE,
  type GlossaryEntry,
  type InterlynDb,
  type UsageRecord,
  type VocabularyEntry,
} from './db';

/** cache size cap; the least recently used fifth is dropped beyond it. */
const CACHE_LIMIT_BYTES = 100 * 1024 * 1024;

// ─── Translation / brief cache ──────────────────────────────────────────────

export interface TranslationCache {
  get(keys: string[]): Promise<Map<string, string>>;
  put(entries: Array<{ key: string; translated: string }>): Promise<void>;
  getBrief(key: string): Promise<DocBrief | undefined>;
  putBrief(key: string, brief: DocBrief): Promise<void>;
}

export function createTranslationCache(
  db: InterlynDb,
  options: { now?: () => number; estimateBytes?: () => Promise<number>; limitBytes?: number } = {},
): TranslationCache & {
  evictIfNeeded(): Promise<number>;
  clear(): Promise<void>;
  count(): Promise<number>;
} {
  const now = options.now ?? (() => Date.now());
  const limit = options.limitBytes ?? CACHE_LIMIT_BYTES;
  const estimate =
    options.estimateBytes ?? (async () => (await navigator.storage?.estimate?.())?.usage ?? 0);
  let puts = 0;

  const evictIfNeeded = async (): Promise<number> => {
    if ((await estimate()) <= limit) return 0;
    const total = await db.translations.count();
    const drop = Math.max(1, Math.ceil(total / 5));
    const oldest = await db.translations.orderBy('usedAt').limit(drop).primaryKeys();
    await db.translations.bulkDelete(oldest);
    // Briefs age out the same way (one per document, but they never stop growing otherwise).
    const briefs = await db.briefs.count();
    const oldBriefs = await db.briefs
      .orderBy('usedAt')
      .limit(Math.ceil(briefs / 5))
      .primaryKeys();
    await db.briefs.bulkDelete(oldBriefs);
    return oldest.length;
  };

  return {
    async get(keys) {
      const rows = await db.translations.bulkGet(keys);
      const found = new Map<string, string>();
      const touched: string[] = [];
      rows.forEach((row, i) => {
        if (!row) return;
        found.set(keys[i]!, row.translated);
        touched.push(keys[i]!);
      });
      if (touched.length > 0) {
        const at = now();
        await db.translations.bulkUpdate(touched.map((key) => ({ key, changes: { usedAt: at } })));
      }
      return found;
    },
    async put(entries) {
      if (entries.length === 0) return;
      const at = now();
      await db.translations.bulkPut(entries.map((e) => ({ ...e, usedAt: at })));
      puts += entries.length;
      if (puts >= 200) {
        puts = 0;
        await evictIfNeeded();
      }
    },
    async getBrief(key) {
      const row = await db.briefs.get(key);
      if (row) await db.briefs.update(key, { usedAt: now() });
      return row?.brief;
    },
    async putBrief(key, brief) {
      await db.briefs.put({ key, brief, usedAt: now() });
    },
    evictIfNeeded,
    async clear() {
      await Promise.all([db.translations.clear(), db.briefs.clear()]);
    },
    count: () => db.translations.count(),
  };
}

// ─── User glossary ──────────────────────────────────────────────────────────

export interface UserGlossary {
  site: GlossaryTerm[];
  global: GlossaryTerm[];
}

const toTerm = (entry: GlossaryEntry): GlossaryTerm => ({
  source: entry.source,
  target: entry.target,
  ...(entry.note ? { note: entry.note } : {}),
});

/** Hostname of a web page ('' for extension pages, chrome://, file:, invalid URLs). */
export function hostOf(url: string): string {
  try {
    const parsed = new URL(url);
    return parsed.protocol === 'https:' || parsed.protocol === 'http:' ? parsed.hostname : '';
  } catch {
    return '';
  }
}

export async function userGlossaryFor(db: InterlynDb, url: string): Promise<UserGlossary> {
  const host = hostOf(url);
  const [global, site] = await Promise.all([
    db.glossary.where('scope').equals(GLOBAL_SCOPE).toArray(),
    host ? db.glossary.where('scope').equals(host).toArray() : Promise.resolve([]),
  ]);
  return { site: site.map(toTerm), global: global.map(toTerm) };
}

/**
 * The scope a reader or a file names: a host ("docs.python.org", or any address on it), or every
 * site when left empty. Null: not a site.
 */
export function scopeOf(input: string): string | null {
  const text = input.trim().toLowerCase();
  if (!text || text === GLOBAL_SCOPE) return GLOBAL_SCOPE;
  return hostOf(/^[a-z][a-z\d+.-]*:\/\//.test(text) ? text : `https://${text}`) || null;
}

export interface NewTerm {
  source: string;
  target: string;
  note?: string;
  scope: string;
}

/** Adds terms; each replaces the one already there for its scope and source. */
async function saveTerms(db: InterlynDb, terms: readonly NewTerm[], now: number): Promise<void> {
  const keyOf = (term: { scope: string; source: string }) =>
    `${term.scope}\n${normalizeTerm(term.source)}`;
  const rows = new Map<string, GlossaryEntry>();
  for (const term of terms) {
    const note = term.note?.trim();
    rows.set(keyOf(term), {
      source: term.source.trim(),
      target: term.target.trim(),
      scope: term.scope,
      updatedAt: now,
      ...(note ? { note } : {}),
    });
  }
  await db.transaction('rw', db.glossary, async () => {
    const scopes = [...new Set(terms.map((term) => term.scope))];
    const replaced: number[] = [];
    for (const { id, ...here } of await db.glossary.where('scope').anyOf(scopes).toArray())
      if (id !== undefined && rows.has(keyOf(here))) replaced.push(id);
    await db.glossary.bulkDelete(replaced);
    await db.glossary.bulkAdd([...rows.values()]);
  });
}

/** Adds or replaces the term for (scope, source). */
export async function saveTerm(db: InterlynDb, term: NewTerm, now = Date.now()): Promise<void> {
  if (!term.source.trim() || !term.target.trim()) throw new Error('empty term');
  await saveTerms(db, [term], now);
}

/** JSON export: the user's terms only (never settings or keys). */
export async function exportGlossary(db: InterlynDb): Promise<string> {
  const rows = await db.glossary.orderBy('scope').toArray();
  const terms = rows.map(({ source, target, note, scope }) => ({
    source,
    target,
    scope,
    ...(note ? { note } : {}),
  }));
  return JSON.stringify({ format: 'interlyn-glossary', version: 1, terms }, null, 2);
}

/** The rows of a glossary file: an export, or a plain list of terms. */
function termRows(data: unknown): unknown[] {
  if (Array.isArray(data)) return data;
  const terms: unknown = (data as { terms?: unknown } | null)?.terms;
  if (Array.isArray(terms)) return terms;
  throw new Error('not an Interlyn glossary');
}

/** JSON import; returns how many terms were added or updated. Invalid rows are skipped. */
export async function importGlossary(db: InterlynDb, json: string): Promise<number> {
  const terms = termRows(JSON.parse(json)).flatMap((row): NewTerm[] => {
    if (typeof row !== 'object' || row === null) return [];
    const { source, target, scope, note } = row as Record<string, unknown>;
    if (typeof source !== 'string' || typeof target !== 'string') return [];
    if (!source.trim() || !target.trim() || source.length > 200 || target.length > 200) return [];
    const where = scopeOf(typeof scope === 'string' ? scope : '');
    if (where === null) return [];
    return [
      {
        source,
        target,
        scope: where,
        ...(typeof note === 'string' ? { note: note.slice(0, 500) } : {}),
      },
    ];
  });
  await saveTerms(db, terms, Date.now());
  return terms.length;
}

// ─── Usage ──────────────────────────────────────────────────────────────────

export async function recordUsage(db: InterlynDb, record: Omit<UsageRecord, 'id' | 'day'>) {
  await db.usage.add({ ...record, day: dayOf(record.at) });
}

const tokens = (rows: UsageRecord[]) => rows.reduce((sum, r) => sum + r.input + r.output, 0);

/** Tokens (input + output) used today with `engine`, all engines if omitted. */
export async function tokensToday(db: InterlynDb, now: number, engine?: string): Promise<number> {
  const day = dayOf(now);
  const rows = engine
    ? await db.usage.where({ day, engine }).toArray()
    : await db.usage.where('day').equals(day).toArray();
  return tokens(rows);
}

/** Tokens used for one page (all time). */
export async function tokensForPage(db: InterlynDb, url: string): Promise<number> {
  return tokens(await db.usage.where('url').equals(url).toArray());
}

/** Keeps the last `days` days of usage rows. */
export async function pruneUsage(db: InterlynDb, now: number, days = 90): Promise<void> {
  await db.usage
    .where('day')
    .below(dayOf(now - days * 86_400_000))
    .delete();
}

// ─── Vocabulary book ────────────────────────────────────────────────────────

export interface SavedWord {
  entry: LookupEntry;
  sentence: string;
  url: string;
  title: string;
}

/** Adds a word (or refreshes it: latest entry and sentence win, `hits` counts re-adds). */
export async function addWord(
  db: InterlynDb,
  word: SavedWord,
  now = Date.now(),
): Promise<'added' | 'updated'> {
  const key = word.entry.headword.trim().toLowerCase();
  const existing = await db.vocabulary.where('key').equals(key).first();
  if (existing?.id !== undefined) {
    await db.vocabulary.update(existing.id, { ...word, key, hits: existing.hits + 1 });
    return 'updated';
  }
  await db.vocabulary.add({ ...word, key, addedAt: now, hits: 1 });
  return 'added';
}

/** Restores a word from a backup. One that is already here keeps its entry and sentence. */
export async function restoreWord(
  db: InterlynDb,
  word: SavedWord & { hits: number; addedAt: number },
): Promise<void> {
  const key = word.entry.headword.trim().toLowerCase();
  const here = await db.vocabulary.where('key').equals(key).first();
  if (here?.id === undefined) await db.vocabulary.add({ ...word, key });
  else
    await db.vocabulary.update(here.id, {
      hits: Math.max(here.hits, word.hits),
      addedAt: Math.min(here.addedAt, word.addedAt),
    });
}

/** Whether the word book already has this headword. */
export async function hasWord(db: InterlynDb, headword: string): Promise<boolean> {
  return (await db.vocabulary.where('key').equals(headword.trim().toLowerCase()).count()) > 0;
}

/** Newest first. */
export async function listWords(db: InterlynDb): Promise<VocabularyEntry[]> {
  return db.vocabulary.orderBy('addedAt').reverse().toArray();
}

/**
 * A quoted cell. Text from web pages that starts like a formula (=, +, -, @, also full-width or
 * after spaces) gets a leading ', so spreadsheet apps show it instead of evaluating it.
 */
const csvCell = (value: string) => {
  const safe = /^\s*[=+\-@\uff1d\uff0b\uff0d\uff20]|^[\t\r\n]/.test(value) ? `'${value}` : value;
  return `"${safe.replace(/"/g, '""')}"`;
};

/**
 * CSV for Anki and spreadsheets, a card per word: front = the word (and its phonetics), back =
 * the dictionary meanings; then examples, the sentence it was met in, the source, and what it
 * meant there.
 */
export function wordsToCsv(words: readonly VocabularyEntry[]): string {
  const rows = words.map(({ entry, sentence, url }) => [
    entry.headword,
    [
      entry.phonetic.uk && `UK /${entry.phonetic.uk}/`,
      entry.phonetic.us && `US /${entry.phonetic.us}/`,
    ]
      .filter(Boolean)
      .join(' '),
    entry.senses.map((s) => `${s.pos} ${s.meanings.join('; ')}`.trim()).join('\n'),
    entry.examples.map((e) => `${e.en}\n${e.zh}`).join('\n\n'),
    sentence,
    url,
    entry.inContext,
  ]);
  return [
    [
      'Word',
      'Pronunciation',
      'Definitions',
      'Examples',
      'Source sentence',
      'Source URL',
      'Meaning in context',
    ],
    ...rows,
  ]
    .map((row) => row.map(csvCell).join(','))
    .join('\r\n');
}
