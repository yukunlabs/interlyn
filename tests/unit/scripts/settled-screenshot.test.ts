import { describe, expect, it } from 'vitest';

import { settledScreenshot } from '../../../scripts/settled-screenshot';

/** A page whose pictures are these, one after the other; the last one stays. */
function pageShowing(...pictures: string[]) {
  let taken = 0;
  return {
    screenshot: () =>
      Promise.resolve(Buffer.from(pictures[Math.min(taken++, pictures.length - 1)]!)),
  };
}

describe('settledScreenshot', () => {
  it('leaves out a first picture that Chrome had not finished', async () => {
    const picture = await settledScreenshot(pageShowing('half drawn', 'drawn', 'drawn'));
    expect(picture.toString()).toBe('drawn');
  });

  it('fails when the page never stops changing', async () => {
    let taken = 0;
    const restless = { screenshot: () => Promise.resolve(Buffer.from(String(taken++))) };
    await expect(settledScreenshot(restless)).rejects.toThrow('keeps changing');
  });
});
