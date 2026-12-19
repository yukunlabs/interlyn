// @vitest-environment node
import { describe, expect, it } from 'vitest';

import { engineFromSettings, transportFromSettings } from '../../../src/background/engines';
import {
  configurationProblem,
  engineIdentity,
  engineOrigin,
  normalizeSettings,
} from '../../../src/storage/settings';

const engines = ['openai-compatible', 'anthropic'] as const;

describe.each(engines)('%s identity', (engine) => {
  const identityFor = (baseUrl: string) => {
    const provider = { baseUrl, model: 'small', apiKey: 'test-key', briefModel: 'large' };
    return engineIdentity(normalizeSettings({ engine, openai: provider, anthropic: provider }));
  };

  it('tells services apart without keeping credentials from their address', () => {
    const one = identityFor('https://user:pass@one.example.test/v1?key=secret');
    expect(one).toMatchObject({ engine, model: 'small', briefModel: 'large' });
    expect(one.cacheId).toContain('https://one.example.test/v1');
    expect(one.cacheId).not.toMatch(/user|pass|secret/);
    expect(identityFor('https://two.example.test/v1').cacheId).not.toBe(one.cacheId);
  });
});

describe.each(engines)('%s provider addresses', (engine) => {
  const settingsFor = (baseUrl: string, model = 'translator') => {
    const provider = { baseUrl, model, apiKey: 'test-key', briefModel: '' };
    return normalizeSettings({ engine, openai: provider, anthropic: provider });
  };

  it.each(['http://models.example.test/v1', 'http://127.example.test', 'http://192.168.1.1'])(
    'requires HTTPS for a saved remote address %s',
    (baseUrl) => {
      const stored = settingsFor(baseUrl);
      expect(configurationProblem(stored)).toMatch(/HTTPS/);
      expect(engineOrigin(stored)).toBeNull();
      expect(() => engineFromSettings(stored)).toThrow(/HTTPS/);
      expect(() => transportFromSettings(settingsFor(baseUrl, ''))).toThrow(/HTTPS/);
    },
  );

  it.each([
    'https://models.example.test:8443/v1',
    'http://localhost:11434/v1',
    'http://127.0.0.1:8080/v1',
    'http://[::1]:8080/v1',
  ])('allows %s for translation and for model discovery before a model is selected', (baseUrl) => {
    expect(configurationProblem(settingsFor(baseUrl))).toBeNull();
    expect(engineOrigin(settingsFor(baseUrl))).toBe(new URL(baseUrl).origin);
    expect(transportFromSettings(settingsFor(baseUrl, ''))?.id).toBe(engine);
  });
});
