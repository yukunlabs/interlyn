import { MOCK_PREFIX } from '../../src/background/engines/mock';
import { expect, test } from './extension';
import { openFixture, toggle, translate } from './page-helpers';

test('shows one complete formatted translation of a long paragraph and restores it', async ({
  context,
  extensionId,
}) => {
  const page = await openFixture(context, 'article.html');
  const original = await page.evaluate(() => {
    const paragraph = document.createElement('p');
    paragraph.id = 'long-article';
    const link = document.createElement('a');
    link.href = '#references';
    link.textContent = 'The glossary explains how literal <g1> and & appear in the article. '
      .repeat(360)
      .trimEnd();
    const code = document.createElement('code');
    code.textContent = 'original()';
    paragraph.append(
      'Opening paragraph. ',
      link,
      ' The example uses ',
      code,
      ' in the final sentence.',
    );
    document.body.replaceChildren(paragraph);
    return paragraph.textContent;
  });
  const { ext, tabId } = await translate(context, extensionId, page);
  const paragraph = page.locator('#long-article');
  const translated = paragraph.locator('interlyn-tr');
  await expect(translated).toHaveCount(1);
  await expect(translated.locator('a')).toHaveAttribute('href', '#references');
  await expect(translated.locator('code')).toHaveText('original()');
  const text = await translated.textContent();
  expect(text).toContain(MOCK_PREFIX);
  expect(text!.replaceAll(MOCK_PREFIX, '').trim()).toBe(original);
  await toggle(ext, tabId);
  await expect(translated).toHaveCount(0);
  expect(await paragraph.textContent()).toBe(original);
});
