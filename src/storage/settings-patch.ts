/**
 * Field-level changes to the settings, so a page writes only what the reader edited there (on
 * top of the latest stored value) and takes in what changed elsewhere. Pure.
 */

import type { Settings, SettingsPatch } from '../shared/settings';

type Plain = Record<string, unknown>;
const isGroup = (value: unknown): value is Plain =>
  typeof value === 'object' && value !== null && !Array.isArray(value);
const same = (a: unknown, b: unknown) => JSON.stringify(a) === JSON.stringify(b);

/** "engine", "openai.apiKey", … — every leaf where `a` and `b` differ (one level of groups). */
export function changedFields(a: Settings, b: Settings): string[] {
  const fields: string[] = [];
  for (const key of new Set([...Object.keys(a), ...Object.keys(b)])) {
    const x = (a as unknown as Plain)[key];
    const y = (b as unknown as Plain)[key];
    if (isGroup(x) && isGroup(y)) {
      for (const sub of new Set([...Object.keys(x), ...Object.keys(y)]))
        if (!same(x[sub], y[sub])) fields.push(`${key}.${sub}`);
    } else if (!same(x, y)) fields.push(key);
  }
  return fields;
}

/** Copies just the named leaves out of a settings page's snapshot. */
export function pickFields(source: Settings, fields: readonly string[]): SettingsPatch {
  const result: Plain = {};
  const from = source as unknown as Plain;
  for (const field of fields) {
    const [key, sub] = field.split('.') as [string, string | undefined];
    if (sub === undefined) result[key] = from[key];
    else {
      const group = (result[key] ??= {}) as Plain;
      group[sub] = (from[key] as Plain)[sub];
    }
  }
  return result;
}

export function applySettingsPatch(current: Settings, patch: SettingsPatch): Settings {
  return {
    ...current,
    ...patch,
    openai: { ...current.openai, ...patch.openai },
    anthropic: { ...current.anthropic, ...patch.anthropic },
    chatgpt: { ...current.chatgpt, ...patch.chatgpt },
    sites: { ...current.sites, ...patch.sites },
  };
}

/** A restored endpoint can keep the currently stored key only when it still belongs there. */
export function withLocalKeys(imported: Settings, current: Settings): Settings {
  function keyFor(next: { baseUrl: string }, here: { baseUrl: string; apiKey: string }) {
    if (next.baseUrl.trim() === here.baseUrl.trim()) return here.apiKey;
    try {
      return new URL(next.baseUrl).origin === new URL(here.baseUrl).origin ? here.apiKey : '';
    } catch {
      return '';
    }
  }
  return {
    ...imported,
    openai: { ...imported.openai, apiKey: keyFor(imported.openai, current.openai) },
    anthropic: { ...imported.anthropic, apiKey: keyFor(imported.anthropic, current.anthropic) },
  };
}
