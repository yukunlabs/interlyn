import { isLoopbackHost, providerUrlProblem, withoutCredentials } from '../shared/provider-url';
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
  briefModel: string;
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
        ? {
            model: settings.anthropic.model,
            brief: settings.anthropic.briefModel,
            base: settings.anthropic.baseUrl,
          }
        : settings.engine === 'chatgpt-subscription'
          ? { model: settings.chatgpt.model, brief: settings.chatgpt.briefModel, base: '' }
          : { model: 'mock', brief: '', base: '' };
  const briefModel = choice.brief || choice.model;
  return {
    engine: settings.engine,
    model: choice.model,
    briefModel,
    // Ends up in the database's keys: never the parts of an address that can hold credentials.
    cacheId: [settings.engine, withoutCredentials(choice.base), choice.model, briefModel].join('|'),
  };
}

/** A configuration problem the reader can correct in settings. */
export function configurationProblem(settings: Settings): string | null {
  switch (settings.engine) {
    case 'mock':
      return null;
    case 'openai-compatible': {
      const { baseUrl, apiKey, model } = settings.openai;
      const problem = providerUrlProblem(baseUrl);
      if (problem) return problem;
      if (!apiKey && !isLoopbackHost(new URL(baseUrl).hostname)) return 'Enter an API key.';
      if (!model) return 'Enter a model name.';
      return null;
    }
    case 'anthropic': {
      const { baseUrl, apiKey, model } = settings.anthropic;
      const problem = providerUrlProblem(baseUrl || ANTHROPIC_DEFAULT_BASE_URL);
      if (problem) return problem;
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
  return url && !providerUrlProblem(url) ? new URL(url).origin : null;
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
