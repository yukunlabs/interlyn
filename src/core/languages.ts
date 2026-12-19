/** Supported translation targets, language names and script detection. */

export interface TargetLanguage {
  /** BCP 47 code, also used as the `lang` of inserted translations. */
  code: string;
  /** English name used in settings and model instructions. */
  label: string;
}

export const TARGET_LANGUAGES: readonly TargetLanguage[] = [
  { code: 'zh-CN', label: 'Simplified Chinese' },
  { code: 'zh-TW', label: 'Traditional Chinese (Taiwan)' },
  { code: 'en', label: 'English' },
  { code: 'ja', label: 'Japanese' },
  { code: 'ko', label: 'Korean' },
  { code: 'fr', label: 'French' },
  { code: 'de', label: 'German' },
  { code: 'es', label: 'Spanish' },
  { code: 'pt', label: 'Portuguese' },
  { code: 'ru', label: 'Russian' },
  { code: 'it', label: 'Italian' },
  { code: 'vi', label: 'Vietnamese' },
];

export const DEFAULT_TARGET = 'zh-CN';

const SOURCE_NAMES: Record<string, string> = {
  ...Object.fromEntries(TARGET_LANGUAGES.map(({ code, label }) => [code, label])),
  zh: 'Chinese',
  'zh-Hant': 'Traditional Chinese',
  'zh-Hans': 'Simplified Chinese',
  nl: 'Dutch',
  pl: 'Polish',
  tr: 'Turkish',
  ar: 'Arabic',
  hi: 'Hindi',
  id: 'Indonesian',
  th: 'Thai',
  uk: 'Ukrainian',
  sv: 'Swedish',
};

export const isTargetLanguage = (code: unknown): code is string =>
  typeof code === 'string' && TARGET_LANGUAGES.some((l) => l.code === code);

/**
 * A language tag in its standard form ("en_us" → "en-US"), '' if it is not one. Pages declare all
 * sorts of things as their language; nothing else may reach `Intl` or a model's instructions.
 */
export function canonicalLanguage(declared: string): string {
  try {
    return Intl.getCanonicalLocales(declared.trim().replaceAll('_', '-'))[0] ?? '';
  } catch {
    return '';
  }
}

/** Retain the language code when its name is unavailable; '' for anything but a language tag. */
export function promptNameOf(code: string): string {
  const tag = canonicalLanguage(code);
  return SOURCE_NAMES[tag] ?? SOURCE_NAMES[tag.split('-')[0]!] ?? tag;
}

/** Simplified vs traditional Chinese are different targets; region doesn't matter otherwise. */
function normalize(code: string): string {
  const [primary = '', ...rest] = code.toLowerCase().split(/[-_]/);
  if (primary !== 'zh') return primary;
  const tag = rest.join('-');
  return /hant|tw|hk|mo/.test(tag) ? 'zh-hant' : 'zh-hans';
}

/** True when a page in `source` needs no translation into `target`. */
export function sameLanguage(source: string, target: string): boolean {
  if (!source || source === 'und') return false;
  return normalize(source) === normalize(target);
}

/** Chinese-family targets get the Chinese-specific style advice and the seed glossary. */
export const isChinese = (code: string) => normalize(code).startsWith('zh');

/** Chinese (both forms) and Japanese share Han characters; Korean has Hangul. */
const scriptFamily = (code: string) => {
  const n = normalize(code);
  if (n.startsWith('zh') || n === 'ja') return 'han';
  return n === 'ko' ? 'hangul' : n;
};

/**
 * True when the page's own language is written in the target's script (Traditional → Simplified
 * Chinese, Chinese → Japanese): then "written in the target's script" says nothing about whether
 * a piece of text still needs translating.
 */
export function sharesScript(source: string, target: string): boolean {
  if (!source || source === 'und') return false;
  return scriptFamily(source) === scriptFamily(target);
}

const SCRIPT: Record<string, RegExp> = {
  zh: /\p{Script=Han}/gu,
  ja: /[\p{Script=Hiragana}\p{Script=Katakana}\p{Script=Han}]/gu,
  ko: /\p{Script=Hangul}/gu,
};
const LETTERS = /\p{L}/gu;

/**
 * Segment-level skip: a piece of text already written in the target's script (Chinese, Japanese,
 * Korean targets) — e.g. a Chinese quote in an English page. Latin-script targets can't be told
 * apart by script; their pages are skipped as a whole by the detected page language instead.
 * Callers don't use it when the page's language shares the target's script ({@link sharesScript}).
 */
export function isInTargetScript(text: string, target: string, threshold = 0.5): boolean {
  const pattern = SCRIPT[normalize(target).split('-')[0]!];
  if (!pattern) return false;
  const letters = text.match(LETTERS)?.length ?? 0;
  if (letters === 0) return false;
  return (text.match(pattern)?.length ?? 0) / letters > threshold;
}

/**
 * Common characters written differently in Traditional and Simplified Chinese (pairs at the same
 * position). Chrome's detector reports both forms as plain "zh".
 */
const TRADITIONAL =
  '\u5011\u500b\u9019\u8aaa\u5c0d\u6642\u6703\u4f86\u70ba\u5b78\u570b\u7d93\u767c\u73fe\u958b\u95dc\u9577\u554f\u984c\u9ad4\u9ede\u5f9e\u9084\u9032\u904e\u8b93\u61c9\u5be6\u8cc7\u8a0a\u5beb\u8eca\u99ac\u9580\u898b\u9593\u8b80\u8a18\u8a9e\u932f\u5104';
const SIMPLIFIED =
  '\u4eec\u4e2a\u8fd9\u8bf4\u5bf9\u65f6\u4f1a\u6765\u4e3a\u5b66\u56fd\u7ecf\u53d1\u73b0\u5f00\u5173\u957f\u95ee\u9898\u4f53\u70b9\u4ece\u8fd8\u8fdb\u8fc7\u8ba9\u5e94\u5b9e\u8d44\u8baf\u5199\u8f66\u9a6c\u95e8\u89c1\u95f4\u8bfb\u8bb0\u8bed\u9519\u4ebf';
const HANT = new Set(TRADITIONAL);
const HANS = new Set(SIMPLIFIED);

/** Which written form of Chinese a text uses, by characters only one form has; null if unclear. */
export function chineseForm(text: string): 'zh-Hant' | 'zh-Hans' | null {
  let hant = 0;
  let hans = 0;
  for (const char of text) {
    if (HANT.has(char)) hant += 1;
    else if (HANS.has(char)) hans += 1;
  }
  if (hant === hans) return null;
  return hant > hans ? 'zh-Hant' : 'zh-Hans';
}
