// @vitest-environment node
import { describe, expect, it } from 'vitest';

import { checkForUpdate } from '../../../src/background/update-check';
import { isNewer, parseVersion } from '../../../src/core/version';

describe('update reminder', () => {
  it('compares release versions', () => {
    expect(parseVersion('v1.2.3')).toEqual([1, 2, 3]);
    expect(parseVersion('0.2')).toEqual([0, 2, 0]);
    expect(parseVersion('1.2.3-beta')).toBeNull();
    expect(isNewer('v0.2.0', '0.1.9')).toBe(true);
    expect(isNewer('v0.1.0', '0.1.0')).toBe(false);
    expect(isNewer('v0.10.0', '0.9.9')).toBe(true);
    expect(isNewer('nightly', '0.1.0')).toBe(false);
  });

  it('reports a newer GitHub release, or that there is none', async () => {
    const answer =
      (body: unknown, status = 200) =>
      () =>
        Promise.resolve(new Response(JSON.stringify(body), { status }));
    const release = {
      tag_name: 'v0.2.0',
      html_url: 'https://github.com/yukunlabs/interlyn/releases/tag/v0.2.0',
    };
    expect(await checkForUpdate('0.1.0', answer(release), 5)).toEqual({
      latest: '0.2.0',
      url: release.html_url,
      checkedAt: 5,
    });
    expect(await checkForUpdate('0.2.0', answer(release))).toBeNull();
    expect(await checkForUpdate('0.1.0', answer({}, 404))).toBeNull(); // nothing released yet
  });

  it('fails, rather than reporting no update, on errors and odd answers', async () => {
    const answer =
      (body: unknown, status = 200) =>
      () =>
        Promise.resolve(new Response(JSON.stringify(body), { status }));
    const release = (html_url: string) => ({ tag_name: 'v0.2.0', html_url });
    for (const broken of [
      answer({}, 500),
      answer({}),
      answer(release('https://evil.dev/')),
      answer(release('https://github.com/someone/else/releases/tag/v0.2.0')),
      () => Promise.reject(new TypeError('offline')),
    ])
      await expect(checkForUpdate('0.1.0', broken)).rejects.toThrow();
  });

  it('does not wait forever for an answer', async () => {
    let signal: AbortSignal | null | undefined;
    await checkForUpdate('0.1.0', (_url, init) => {
      signal = init?.signal;
      return Promise.resolve(new Response('{}', { status: 404 }));
    });
    expect(signal).toBeInstanceOf(AbortSignal);
  });
});
