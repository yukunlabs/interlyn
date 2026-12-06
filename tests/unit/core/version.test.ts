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

  it('reports a newer GitHub release, and nothing on errors or odd answers', async () => {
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
    expect(await checkForUpdate('0.1.0', answer({}, 404))).toBeNull();
    expect(
      await checkForUpdate('0.1.0', answer({ ...release, html_url: 'https://evil.dev/' })),
    ).toBeNull();
    expect(
      await checkForUpdate('0.1.0', () => Promise.reject(new TypeError('offline'))),
    ).toBeNull();
  });
});
