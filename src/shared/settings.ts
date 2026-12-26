/** Settings data, defaults and validation shared by the options UI, RPC and persistence. */

import { z } from 'zod';

import { DEFAULT_TARGET, isTargetLanguage } from '../core/languages';
import { DEFAULT_THEME, SCALE_RANGE, THEME_COLOR_NAMES, type PageTheme } from './inline-style';
import { SUBTITLE_FONT_NAMES, type SubtitleFont } from './subtitle-fonts';
import { ENGINES, STYLES, type EngineChoice, type Style } from './types';

export type { EngineChoice } from './types';

export interface Settings {
  engine: EngineChoice;
  openai: { baseUrl: string; apiKey: string; model: string; briefModel: string };
  anthropic: { baseUrl: string; apiKey: string; model: string; briefModel: string };
  /** Sign in with ChatGPT: tokens live in src/background/auth, not here. */
  chatgpt: { model: string; briefModel: string };
  /** annotate a term's English original at its first mention (inline default on). */
  firstMention: boolean;
  /** the translation's language (the page's is detected). */
  targetLang: string;
  /** inline translation style (the split view always uses fluent). */
  inlineStyle: Style;
  /** tokens per day for the selected engine; 0 = no limit. */
  dailyTokenLimit: number;
  /** hostnames translated automatically / never translated. */
  sites: { always: string[]; never: string[] };
  /** learning mode (Alt+L) and its effect. */
  learningMode: boolean;
  learningEffect: 'blur' | 'hide';
  /** Style settings for translations. */
  translationColor: PageTheme['color'];
  translationScale: number;
  /** look for new releases on GitHub (off by default). */
  checkUpdates: boolean;
  /** the selection translation button on every page (on by default; needs access to all sites). */
  selectionOnAllPages: boolean;
  /** subtitles in two languages on YouTube; the button in the player turns them on and off. */
  videoSubtitles: boolean;
  /** that button, on YouTube; without it there are no subtitles. */
  videoButton: boolean;
  subtitleFont: SubtitleFont;
}

/** A patch may change individual fields within a provider or the site lists. */
export type SettingsPatch = {
  [K in keyof Settings]?: Settings[K] extends object ? Partial<Settings[K]> : Settings[K];
};

export type BackupSettingsPatch = Omit<SettingsPatch, 'openai' | 'anthropic'> & {
  [K in 'openai' | 'anthropic']?: Omit<Partial<Settings[K]>, 'apiKey'>;
};

export const OPENAI_DEFAULT_BASE_URL = 'https://api.openai.com/v1';
export const ANTHROPIC_DEFAULT_BASE_URL = 'https://api.anthropic.com';

/** Defaults for a new installation. */
const DEFAULT_SETTINGS: Settings = {
  engine: 'openai-compatible',
  openai: { baseUrl: OPENAI_DEFAULT_BASE_URL, apiKey: '', model: 'gpt-5-mini', briefModel: '' },
  anthropic: { baseUrl: '', apiKey: '', model: 'claude-haiku-5-5', briefModel: 'claude-opus-5-5' },
  // The models a ChatGPT plan may use come from GET /v1/models after sign-in; the options page
  // fills this in then (no hard-coded guess that might not exist for the account).
  chatgpt: { model: '', briefModel: '' },
  firstMention: true,
  targetLang: DEFAULT_TARGET,
  inlineStyle: 'faithful',
  dailyTokenLimit: 0,
  sites: { always: [], never: [] },
  learningMode: false,
  learningEffect: 'blur',
  translationColor: DEFAULT_THEME.color,
  translationScale: DEFAULT_THEME.scale,
  checkUpdates: false,
  selectionOnAllPages: true,
  videoSubtitles: false,
  videoButton: true,
  subtitleFont: 'standard',
};

/** How translations look in a page (sent with page/start and page/theme). */
export function themeOf(settings: Settings): PageTheme {
  return {
    learning: settings.learningMode ? settings.learningEffect : 'off',
    color: settings.translationColor,
    scale: settings.translationScale,
  };
}

const text = (fallback: string, max = 4096) => z.string().trim().max(max).catch(fallback);

// Content scripts share message guards but never need the settings schema.
const settingsSchema = /* @__PURE__ */ createSettingsSchema();

function createSettingsSchema() {
  return z.object({
    engine: z.enum(ENGINES).catch(DEFAULT_SETTINGS.engine),
    openai: z
      .object({
        baseUrl: text(DEFAULT_SETTINGS.openai.baseUrl),
        apiKey: text(''),
        model: text(DEFAULT_SETTINGS.openai.model, 200),
        briefModel: text('', 200),
      })
      .catch(DEFAULT_SETTINGS.openai),
    anthropic: z
      .object({
        baseUrl: text(''),
        apiKey: text(''),
        model: text(DEFAULT_SETTINGS.anthropic.model, 200),
        briefModel: text(DEFAULT_SETTINGS.anthropic.briefModel, 200),
      })
      .catch(DEFAULT_SETTINGS.anthropic),
    chatgpt: z
      .object({ model: text('', 200), briefModel: text('', 200) })
      .catch(DEFAULT_SETTINGS.chatgpt),
    firstMention: z.boolean().catch(DEFAULT_SETTINGS.firstMention),
    targetLang: z
      .string()
      .refine((code) => isTargetLanguage(code))
      .catch(DEFAULT_TARGET),
    inlineStyle: z.enum(STYLES).catch(DEFAULT_SETTINGS.inlineStyle),
    dailyTokenLimit: z.number().int().min(0).max(1_000_000_000).catch(0),
    sites: z
      .object({
        always: z.array(z.string().max(253)).max(500).catch([]),
        never: z.array(z.string().max(253)).max(500).catch([]),
      })
      .catch(DEFAULT_SETTINGS.sites),
    learningMode: z.boolean().catch(false),
    learningEffect: z.enum(['blur', 'hide']).catch('blur'),
    translationColor: z.enum(THEME_COLOR_NAMES).catch('inherit'),
    translationScale: z.number().min(SCALE_RANGE.min).max(SCALE_RANGE.max).catch(1),
    checkUpdates: z.boolean().catch(false),
    // Renamed from `selectionEverywhere` (off by default) when it became on by default.
    selectionOnAllPages: z.boolean().catch(true),
    videoSubtitles: z.boolean().catch(false),
    videoButton: z.boolean().catch(true),
    subtitleFont: z.enum(SUBTITLE_FONT_NAMES).catch('standard'),
  });
}

function isPlainRecord(value: unknown): value is Record<string, unknown> {
  if (typeof value !== 'object' || value === null) return false;
  const prototype: unknown = Object.getPrototypeOf(value);
  return prototype === Object.prototype || prototype === null;
}

/** Patches may omit fields. Every supplied leaf must pass its storage schema without a fallback. */
export function isSettingsPatch(value: unknown): value is SettingsPatch {
  if (!isPlainRecord(value)) return false;
  return Object.entries(value).every(([key, item]) => {
    if (!Object.hasOwn(settingsSchema.shape, key)) return false;
    const field = settingsSchema.shape[key as keyof Settings].unwrap();
    if (!(field instanceof z.ZodObject)) return field.safeParse(item).success;
    if (!isPlainRecord(item)) return false;
    const children: Record<string, z.ZodCatch<z.ZodType>> = field.shape;
    return Object.entries(item).every(
      ([name, leaf]) =>
        Object.hasOwn(children, name) && children[name]!.unwrap().safeParse(leaf).success,
    );
  });
}

/** Parses whatever is stored; every missing or invalid field falls back to its default. */
export function normalizeSettings(raw: unknown): Settings {
  return settingsSchema.parse(typeof raw === 'object' && raw !== null ? raw : {});
}
