/**
 * Segment eligibility and layout classification.
 * Pure functions over visible text (placeholders already removed).
 */

import { DEFAULT_TARGET, isInTargetScript, sharesScript } from './languages';
import type { SegmentKind } from '../shared/types';

/** Texts shorter than this (after trimming) are not translated. */
const MIN_TEXT_LENGTH = 2;
/** Shorter single-line texts are "short" (nav, buttons, labels, short headings). */
const SHORT_TEXT_MAX_LENGTH = 40;
/** Above this share of the target language's script, the text counts as already translated. */
const CJK_SKIP_RATIO = 0.5;

/** Includes format characters (`\p{Cf}`): zero-width spaces and joiners, direction marks. */
const ONLY_NUMBERS_SYMBOLS = /^[\p{N}\p{P}\p{S}\p{Z}\p{Cf}\s]+$/u;
const URL_LIKE = /^(?:https?:\/\/|www\.)\S+$/i;
const EMAIL_LIKE = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;

export type SkipReason =
  'too_short' | 'no_letters' | 'url' | 'email' | 'identifier' | 'already_target_language';

/**
 * A single token that reads as code rather than prose: file names and paths (`.github`,
 * `src/index.ts`), versions (`v19.3`), hashes (`e069bef`), kebab-case tags (`build-tool`).
 * Plain words ("docs", "Pricing") and capitalized compounds ("Wi-Fi") are kept.
 */
const CODE_PUNCTUATION = /[./\\_#@:=<>{}()[\]|$~`^]/;
const KEBAB_LOWER = /^[a-z0-9]+(?:-[a-z0-9]+)+$/;
const camelCase = /^[a-z]+[A-Z][A-Za-z0-9]*$/;

function looksLikeIdentifier(text: string): boolean {
  if (/\s/.test(text)) return false;
  // Sentence punctuation at the end is prose ("Done.", "Contents:"), not part of a name.
  const token = text.replace(/[.,:;!?…]+$/u, '');
  if (CODE_PUNCTUATION.test(token)) return true;
  if (/\d/.test(token) && /\p{L}/u.test(token)) return true;
  return KEBAB_LOWER.test(token) || camelCase.test(token);
}

/** Returns why a text should not be translated, or null if it should be. */
export function skipReason(
  visibleText: string,
  targetLang = DEFAULT_TARGET,
  /** The page's language ('' = unknown). */
  sourceLang = '',
): SkipReason | null {
  const text = visibleText.trim();
  if (text.length < MIN_TEXT_LENGTH) return 'too_short';
  if (ONLY_NUMBERS_SYMBOLS.test(text)) return 'no_letters';
  if (URL_LIKE.test(text)) return 'url';
  if (EMAIL_LIKE.test(text)) return 'email';
  if (looksLikeIdentifier(text)) return 'identifier';
  if (!sharesScript(sourceLang, targetLang) && isInTargetScript(text, targetLang, CJK_SKIP_RATIO))
    return 'already_target_language';
  return null;
}

export function classifyKind(visibleText: string, hasLineBreak: boolean): SegmentKind {
  return !hasLineBreak && visibleText.trim().length < SHORT_TEXT_MAX_LENGTH ? 'short' : 'block';
}
