/**
 * Glossary precedence and term matching.
 *
 * Priority, highest first: user · site > user · global > document (Pass 1) > seed.
 */

export interface GlossaryTerm {
  source: string;
  target: string;
  note?: string;
}

export type GlossaryLayer = 'user-site' | 'user-global' | 'document' | 'seed';

const PRIORITY: GlossaryLayer[] = ['user-site', 'user-global', 'document', 'seed'];

/** Default terminology for technical translations into Simplified Chinese. */
export const SEED_GLOSSARY: readonly GlossaryTerm[] = [
  { source: 'agent', target: '\u667a\u80fd\u4f53' },
  { source: 'context engineering', target: '\u4e0a\u4e0b\u6587\u5de5\u7a0b' },
  { source: 'prompt', target: '\u63d0\u793a\u8bcd' },
  { source: 'fine-tuning', target: '\u5fae\u8c03' },
];

/** What makes two source terms the same one: capitals and spacing don't matter. */
export const normalizeTerm = (term: string) => term.trim().toLowerCase().replace(/\s+/g, ' ');

/** Merges layers; for the same (case-insensitive) source the higher layer wins. */
export function mergeGlossary(
  layers: Partial<Record<GlossaryLayer, readonly GlossaryTerm[]>>,
): GlossaryTerm[] {
  const merged = new Map<string, GlossaryTerm>();
  for (const layer of PRIORITY) {
    for (const term of layers[layer] ?? []) {
      const key = normalizeTerm(term.source);
      if (!key || !term.target.trim() || merged.has(key)) continue;
      merged.set(key, { ...term, source: term.source.trim(), target: term.target.trim() });
    }
  }
  return [...merged.values()];
}

function escapeRegExp(text: string): string {
  return text.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}

/** Scripts written without spaces between words: no word boundary to look for. */
const UNSPACED = /[\p{Script=Han}\p{Script=Hiragana}\p{Script=Katakana}\p{Script=Hangul}]/u;
/** A letter or digit that would make the term part of a longer word. */
const WORD_CHAR = `(?!${UNSPACED.source})[\\p{L}\\p{N}]`;

/** Case-insensitive, word-bounded, tolerant of simple plurals (agent → agents, process → processes). */
function termPattern(source: string): RegExp {
  const term = source.trim();
  const chars = [...term];
  const words = term.split(/\s+/).map(escapeRegExp).join('\\s+');
  const before = UNSPACED.test(chars[0] ?? '') ? '' : `(?<!${WORD_CHAR})`;
  const after = UNSPACED.test(chars.at(-1) ?? '') ? '' : `(?:s|es)?(?!${WORD_CHAR})`;
  return new RegExp(`${before}${words}${after}`, 'iu');
}

export function containsTerm(text: string, source: string): boolean {
  return termPattern(source).test(text);
}

/** The terms whose source occurs in `text`. */
export function termsIn(text: string, glossary: readonly GlossaryTerm[]): GlossaryTerm[] {
  return glossary.filter((term) => containsTerm(text, term.source));
}

/**
 * Source terms whose expected translations are absent produce a glossary_miss warning.
 */
export function glossaryMisses(
  source: string,
  translation: string,
  glossary: readonly GlossaryTerm[],
): GlossaryTerm[] {
  const text = translation.toLowerCase();
  return termsIn(source, glossary).filter((term) => !text.includes(term.target.toLowerCase()));
}

/**
 * Track terms annotated with their original spelling so later batches can omit the annotation.
 */
export function annotatedTerms(translation: string, glossary: readonly GlossaryTerm[]): string[] {
  return glossary
    .filter((term) => {
      const inParens = new RegExp(`[\uff08(]\\s*${escapeRegExp(term.source)}\\s*[\uff09)]`, 'iu');
      return inParens.test(translation);
    })
    .map((term) => term.source);
}
