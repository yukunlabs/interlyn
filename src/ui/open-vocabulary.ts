import { browser } from 'wxt/browser';

/** Shows the vocabulary book: focuses its tab if it is already open, else opens one. */
export async function openVocabulary(): Promise<void> {
  const url = browser.runtime.getURL('/vocabulary.html');
  const [tab] = await browser.tabs.query({ url }).catch(() => []);
  if (tab?.id !== undefined) {
    await browser.tabs.update(tab.id, { active: true });
    if (tab.windowId !== undefined) await browser.windows.update(tab.windowId, { focused: true });
    return;
  }
  await browser.tabs.create({ url });
}
