import { ANTHROPIC_DEFAULT_BASE_URL, type Settings } from '../shared/settings';
import type { EngineChoice } from '../shared/types';

// Existing callers can continue to import the settings model alongside these storage helpers.
export {
  ANTHROPIC_DEFAULT_BASE_URL,
  OPENAI_DEFAULT_BASE_URL,
  isSettingsPatch,
  normalizeSettings,
  themeOf,
  type BackupSettingsPatch,
  type EngineChoice,
  type Settings,
  type SettingsPatch,
} from '../shared/settings';

/** Engine + model identity for cache keys and usage rows (e.g. "anthropic:claude-haiku-5-5"). */
export function engineIdentity(settings: Settings): {
  engine: string;
  model: string;
  cacheId: string;
} {
  const choice =
    settings.engine === 'openai-compatible'
      ? {
          model: settings.openai.model,
          brief: settings.openai.briefModel,
          base: settings.openai.baseUrl,
        }
      : settings.engine === 'anthropic'
        ? { model: settings.anthropic.model, brief: settings.anthropic.briefModel, base: '' }
        : settings.engine === 'chatgpt-subscription'
          ? { model: settings.chatgpt.model, brief: settings.chatgpt.briefModel, base: '' }
          : { model: 'mock', brief: '', base: '' };
  return {
    engine: settings.engine,
    model: choice.model,
    cacheId: [settings.engine, choice.base, choice.model, choice.brief || choice.model].join('|'),
  };
}

function isLocalUrl(url: string): boolean {
  try {
    const host = new URL(url).hostname;
    return host === 'localhost' || host === '127.0.0.1' || host === '[::1]';
  } catch {
    return false;
  }
}

function isHttpUrl(url: string): boolean {
  try {
    const protocol = new URL(url).protocol;
    return protocol === 'https:' || protocol === 'http:';
  } catch {
    return false;
  }
}

/** Why the selected engine cannot run yet (Chinese, for the UI), or null if it can. */
export function configurationProblem(settings: Settings): string | null {
  switch (settings.engine) {
    case 'mock':
      return null;
    case 'openai-compatible': {
      const { baseUrl, apiKey, model } = settings.openai;
      if (!isHttpUrl(baseUrl)) return 'Invalid base URL.';
      if (!apiKey && !isLocalUrl(baseUrl)) return 'Enter an API key.';
      if (!model) return 'Enter a model name.';
      return null;
    }
    case 'anthropic': {
      const { baseUrl, apiKey, model } = settings.anthropic;
      if (baseUrl && !isHttpUrl(baseUrl)) return 'Invalid base URL.';
      if (!apiKey) return 'Enter an API key.';
      if (!model) return 'Enter a model name.';
      return null;
    }
    case 'chatgpt-subscription':
      // Sign-in state is checked by the background (async); here only what settings hold.
      return settings.chatgpt.model ? null : 'Sign in with ChatGPT and select a translation model.';
  }
}

/** Origin the engine talks to (for the host-permission request), or null for Mock. */
export function engineOrigin(settings: Settings): string | null {
  const url =
    settings.engine === 'openai-compatible'
      ? settings.openai.baseUrl
      : settings.engine === 'anthropic'
        ? settings.anthropic.baseUrl || ANTHROPIC_DEFAULT_BASE_URL
        : null;
  if (!url) return null;
  try {
    return new URL(url).origin;
  } catch {
    return null;
  }
}

/** Settings without secrets, safe to send to the popup. */
/** What the popup may know about the engine (no keys). */
export interface PublicSettings {
  engine: EngineChoice;
  model: string;
  configured: boolean;
  problem: string | null;
}

/** `extraProblem`: a problem only the background can know (e.g. not signed in to ChatGPT). */
export function publicSettings(
  settings: Settings,
  extraProblem: string | null = null,
): PublicSettings {
  const problem = extraProblem ?? configurationProblem(settings);
  const model =
    settings.engine === 'openai-compatible'
      ? settings.openai.model
      : settings.engine === 'anthropic'
        ? settings.anthropic.model
        : settings.engine === 'chatgpt-subscription'
          ? settings.chatgpt.model
          : 'mock';
  return { engine: settings.engine, model, configured: problem === null, problem };
}

export const SETTINGS_KEY = 'settings';

/** the reader's rule for a site ("" host: pages without one). */
export function siteRuleOf(settings: Settings, host: string): 'always' | 'never' | 'none' {
  if (!host) return 'none';
  if (settings.sites.always.includes(host)) return 'always';
  return settings.sites.never.includes(host) ? 'never' : 'none';
}

/** The settings with `host` moved to the given rule. */
export function withSiteRule(
  settings: Settings,
  host: string,
  rule: 'always' | 'never' | 'none',
): Settings {
  const always = settings.sites.always.filter((h) => h !== host);
  const never = settings.sites.never.filter((h) => h !== host);
  if (rule === 'always') always.push(host);
  if (rule === 'never') never.push(host);
  return { ...settings, sites: { always, never } };
}
