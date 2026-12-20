const ATTEMPTS = 10;

/**
 * A picture of the page once two in a row are the same. Chrome now and then returns a new page's
 * first picture before it is drawn: one quarter of it, four times over.
 */
export async function settledScreenshot(page: {
  screenshot: () => Promise<Buffer>;
}): Promise<Buffer> {
  let last = await page.screenshot();
  for (let i = 1; i < ATTEMPTS; i++) {
    const next = await page.screenshot();
    if (next.equals(last)) return next;
    last = next;
  }
  throw new Error(`The page keeps changing: ${ATTEMPTS} pictures, no two in a row the same`);
}
