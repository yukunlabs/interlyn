import pdfCss from './renderer-pdf.css?inline';
import { pdfParagraphId } from '../core/pdf-paragraphs';
import type { HoverPoint } from '../shared/types';

/** The range can span several lines. Move the receiving pane only if the sentence is offscreen. */
export function revealPdfRange(range: Range) {
  const element = range.startContainer.parentElement;
  if (!element) return;
  const { top, bottom } = range.getBoundingClientRect();
  const doc = element.ownerDocument;
  const height = doc.documentElement.clientHeight;
  if (bottom > 0 && top < height) return;
  const scroller = element.closest('[data-interlyn-pdf-reader]') ?? doc.scrollingElement;
  scroller?.scrollBy({ top: top - height / 3, behavior: 'instant' });
}

/** A reversible reading surface over Chrome's native PDF viewer. Both keep the original URL. */
export function mountPdfReader(doc: Document, onOriginalPage?: (page: number) => void) {
  const main = doc.createElement('main');
  main.dataset.interlynPdfReader = '';
  main.tabIndex = 0;
  main.setAttribute('aria-label', 'PDF translation');
  const style = doc.createElement('style');
  style.textContent = pdfCss;
  const status = doc.createElement('div');
  status.lang = 'en';
  status.setAttribute('role', 'status');
  status.translate = false;
  status.textContent = 'Reading PDF…';
  main.append(status);
  doc.head.append(style);
  doc.body.append(main);
  main.focus({ preventScroll: true });
  let hasText = false;
  let following: MutationObserver | undefined;
  let pending: { point: HoverPoint; paint: () => void } | undefined;
  const initialPage = Number(new URLSearchParams(doc.location.hash.slice(1)).get('page'));
  const follow = (point: HoverPoint | null, paint: () => void) => {
    following?.disconnect();
    following = undefined;
    pending = undefined;
    const p = point && doc.getElementById(point.segmentId);
    if (p && main.contains(p)) {
      const rect = p.getBoundingClientRect();
      if (rect.bottom <= 0 || rect.top >= main.clientHeight)
        p.scrollIntoView({ block: 'center', behavior: 'instant' });
      following = new MutationObserver(paint);
      following.observe(p, { characterData: true, childList: true, subtree: true });
    } else if (point) pending = { point, paint };
    paint();
  };
  const addPage = (number: number, paragraphs: string[]) => {
    const section = doc.createElement('section');
    const header = doc.createElement('header');
    header.lang = 'en';
    header.translate = false;
    header.textContent = `Page ${number}`;
    if (onOriginalPage) {
      const button = doc.createElement('button');
      button.type = 'button';
      button.textContent = 'View original page';
      button.setAttribute('aria-label', `View original page ${number}`);
      button.addEventListener('click', (event) => {
        if (event.isTrusted) onOriginalPage(number);
      });
      header.append(button);
    }
    section.append(header);
    if (paragraphs.length) {
      hasText = true;
      status.remove();
      for (const [index, text] of paragraphs.entries()) {
        const p = doc.createElement('p');
        p.id = pdfParagraphId(number, index);
        p.textContent = text;
        section.append(p);
      }
    } else {
      const note = doc.createElement('p');
      note.lang = 'en';
      note.translate = false;
      note.textContent = 'This page has no extractable text.';
      section.append(note);
    }
    main.append(section);
    if (number === initialPage) section.scrollIntoView({ block: 'start' });
    if (pending && doc.getElementById(pending.point.segmentId))
      follow(pending.point, pending.paint);
  };
  return {
    root: main,
    addPage,
    follow,
    finish() {
      if (!hasText) {
        main.replaceChildren(status);
        status.textContent = 'This PDF has no extractable text. Scanned pages require OCR.';
      }
    },
    error(message: string) {
      if (hasText) main.append(status);
      else main.replaceChildren(status);
      status.textContent = message;
    },
    remove() {
      following?.disconnect();
      pending = undefined;
      main.remove();
      style.remove();
    },
  };
}
