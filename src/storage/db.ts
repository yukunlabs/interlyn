/** Local IndexedDB tables for translations, briefs, usage, glossary terms and vocabulary. */

import Dexie, { type EntityTable } from 'dexie';

import type { DocBrief } from '../core/prompt/brief';
import type { LookupEntry } from '../core/prompt/lookup';

export interface CachedTranslation {
  key: string;
  translated: string;
  usedAt: number;
}

export interface CachedBrief {
  key: string;
  brief: DocBrief;
  usedAt: number;
}

export const GLOBAL_SCOPE = 'global';

export interface GlossaryEntry {
  id?: number;
  source: string;
  target: string;
  note?: string;
  /** "global", or the hostname the term applies to (site terms win over global ones). */
  scope: string;
  updatedAt: number;
}

export interface UsageRecord {
  id?: number;
  at: number;
  /** Local calendar day, YYYY-MM-DD (daily totals and the daily limit). */
  day: string;
  engine: string;
  model: string;
  pass: 'brief' | 'translate' | 'lookup';
  input: number;
  output: number;
  cached: number;
  url: string;
}

export interface VocabularyEntry {
  id?: number;
  /** Lower-cased headword: one row per word. */
  key: string;
  entry: LookupEntry;
  /** The sentence the word was met in, and where. */
  sentence: string;
  url: string;
  title: string;
  addedAt: number;
  /** Times the reader added it again (a hint for review). */
  hits: number;
}

export class InterlynDb extends Dexie {
  translations!: EntityTable<CachedTranslation, 'key'>;
  briefs!: EntityTable<CachedBrief, 'key'>;
  glossary!: EntityTable<GlossaryEntry, 'id'>;
  usage!: EntityTable<UsageRecord, 'id'>;
  vocabulary!: EntityTable<VocabularyEntry, 'id'>;

  constructor(name = 'interlyn') {
    super(name);
    this.version(1).stores({
      translations: 'key, usedAt',
      briefs: 'key, usedAt',
      glossary: '++id, scope, &[scope+source]',
      usage: '++id, day, url, [day+engine]',
    });
    this.version(2).stores({ vocabulary: '++id, &key, addedAt' });
  }
}

let shared: InterlynDb | null = null;

/** The extension's database (one connection per context). */
export function database(): InterlynDb {
  return (shared ??= new InterlynDb());
}

/** YYYY-MM-DD in local time. */
export function dayOf(time: number): string {
  const date = new Date(time);
  const pad = (n: number) => String(n).padStart(2, '0');
  return `${date.getFullYear()}-${pad(date.getMonth() + 1)}-${pad(date.getDate())}`;
}
