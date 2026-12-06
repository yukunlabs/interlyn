/**
 * The document brief contains the page title, visible headings and readable article text.
 */

import { Readability } from '@mozilla/readability';

import { LIMITS, type DocPayload } from '../shared/messages';
import { readableDocument } from './reading-context';

const squash = (text: string) =>
  text
    .replace(/[ \t\f\r]+/g, ' ')
    .replace(/\s*\n\s*/g, '\n')
    .trim();

function outlineOf(doc: Document): string[] {
  return [...doc.querySelectorAll('h1, h2, h3')]
    .flatMap((h) => {
      const text = squash(h.textContent ?? '');
      return text ? [`${'#'.repeat(Number(h.localName[1]))} ${text}`] : [];
    })
    .slice(0, LIMITS.outlineItems)
    .map((line) => line.slice(0, LIMITS.outlineItemLength));
}

function readabilityText(doc: Document): string | null {
  try {
    const article = new Readability(doc, {
      charThreshold: 200,
    }).parse();
    const text = article?.textContent ? squash(article.textContent) : '';
    return text.length > 0 ? text : null;
  } catch {
    return null;
  }
}

export function collectDocInfo(
  doc: Document,
  fallbackTexts: () => string[],
): Omit<DocPayload, 'lang'> {
  const clean = readableDocument(doc);
  const outline = outlineOf(clean);
  const mainText = readabilityText(clean) ?? fallbackTexts().join('\n');
  return {
    url: (doc.location?.href ?? '').slice(0, LIMITS.urlLength),
    title: doc.title.slice(0, LIMITS.titleLength),
    outline,
    mainText: mainText.slice(0, LIMITS.mainTextLength),
  };
}
