import { MOCK_PREFIX } from '../../src/background/engines/mock';
import { expect, test } from './extension';
import { openFixture, translate } from './page-helpers';

test('hover highlights both readings inside a shadow tree in a same-origin frame', async ({
  context,
  extensionId,
}) => {
  const page = await openFixture(context, 'discussion.html');
  await page.evaluate(() => {
    const frame = document.createElement('iframe');
    frame.id = 'discussion';
    frame.src = '/discussion.html?embedded';
    document.body.prepend(frame);
  });
  const frame = page.frameLocator('#discussion');
  await frame.locator('#feed').evaluate((feed) => {
    const host = document.createElement('article');
    const paragraph = document.createElement('p');
    paragraph.id = 'reply';
    paragraph.textContent = 'This reply explains how birds navigate.';
    host.attachShadow({ mode: 'open' }).append(paragraph);
    feed.prepend(host);
  });
  await translate(context, extensionId, page);
  const reply = frame.locator('#reply');
  await expect(reply.locator('interlyn-tr')).toBeVisible();
  await reply.hover({ position: { x: 12, y: 8 } });
  await expect
    .poll(() =>
      reply.evaluate(() =>
        [...(CSS.highlights.get('interlyn-hover') ?? [])].map((range) =>
          (range as Range).toString(),
        ),
      ),
    )
    .toEqual([
      'This reply explains how birds navigate.',
      MOCK_PREFIX + 'This reply explains how birds navigate.',
    ]);
});
