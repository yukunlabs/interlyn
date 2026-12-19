import { TextLayer, type PDFDocumentProxy, type PDFPageProxy } from 'pdfjs-dist';
import { pdfPageCenter, pdfParagraphId, pdfParagraphs } from '../core/pdf-paragraphs';
import type { HoverPoint } from '../shared/types';
import { createHoverLink } from './hover-link';
import { revealPdfRange } from './renderer-pdf';

interface SourcePage {
  box: HTMLElement;
  width: number;
  /** Redraws the page for its present size, if it was drawn for a much smaller one. */
  sharpen?: () => void;
  drawing?: { abort: AbortController; done: Promise<void> };
}

/** Paint real PDF pages, with PDF.js's selectable text at the same coordinates. Only sheets
 * near the viewport own canvases; placeholders preserve the document's scroll positions. */
export async function mountPdfPages(
  doc: Document,
  pdf: PDFDocumentProxy,
  initial: number,
  targetLang: string,
  sendHover: (point: HoverPoint | null) => void,
  onRenderError: () => void,
) {
  const main = doc.querySelector('main')!;
  const first = (await pdf.getPage(1)).getViewport({ scale: 1 });
  let sourceLang = '';
  let generation = 0;
  const pages: SourcePage[] = Array.from({ length: pdf.numPages }, (_, i) => {
    const box = doc.createElement('section');
    box.dataset.page = String(i + 1);
    box.ariaLabel = `Page ${i + 1}`;
    box.style.aspectRatio = `${first.width} / ${first.height}`;
    main.append(box);
    return { box, width: first.width };
  });
  const hover = createHoverLink({
    doc,
    linkLocally: false,
    languages: () => ({ source: sourceLang, target: targetLang }),
    locate: (node) => {
      const p = node.parentElement?.closest('p');
      return p ? { segmentId: p.id, side: 'source' } : null;
    },
    textNodes: (id) => {
      const p = doc.getElementById(id);
      return p
        ? Array.from(p.children).flatMap((span) =>
            span.firstChild instanceof Text ? [span.firstChild] : [],
          )
        : [];
    },
    hitTest: (node, x, y) => doc.elementFromPoint(x, y) === node.parentElement,
    onLocalHover: (point) => {
      generation++;
      sendHover(point);
    },
    revealRemote: revealPdfRange,
  });

  const fit = (page: SourcePage) => {
    const sheet = page.box.firstElementChild as HTMLElement | null;
    if (sheet) sheet.style.transform = `scale(${page.box.clientWidth / page.width})`;
  };

  const paintText = async (pdfPage: PDFPageProxy, layer: HTMLElement, signal: AbortSignal) => {
    const content = await pdfPage.getTextContent();
    signal.throwIfAborted();
    sourceLang ||= content.lang ?? '';
    const viewport = pdfPage.getViewport({ scale: 1 });
    const text = new TextLayer({ container: layer, viewport, textContentSource: content });
    signal.addEventListener('abort', () => text.cancel(), { once: true });
    await text.render();
    signal.throwIfAborted();
    const groups = pdfParagraphs(content.items, pdfPageCenter(pdfPage.view));
    const fragment = doc.createDocumentFragment();
    for (const [i, group] of groups.entries()) {
      const paragraph = doc.createElement('p');
      paragraph.id = pdfParagraphId(pdfPage.pageNumber, i);
      for (const [j, run] of group.runs.entries()) {
        const span = text.textDivs[run.index];
        if (!span) continue;
        // Keep PDF.js's measured glyph placement; add logical spaces at line wraps for selection
        // and sentence segmentation. DOM order must follow the paragraph, including in columns.
        span.textContent = group.text.slice(run.start, group.runs[j + 1]?.start);
        paragraph.append(span);
      }
      fragment.append(paragraph);
    }
    layer.replaceChildren(fragment);
  };

  const draw = async (number: number, page: SourcePage, signal: AbortSignal) => {
    const pdfPage = await pdf.getPage(number);
    signal.throwIfAborted();
    const viewport = pdfPage.getViewport({ scale: 1 });
    page.width = viewport.width;
    page.box.style.aspectRatio = `${viewport.width} / ${viewport.height}`;
    const sheet = doc.createElement('div');
    sheet.className = 'sheet';
    sheet.style.width = `${viewport.width}px`;
    sheet.style.height = `${viewport.height}px`;
    sheet.style.setProperty('--total-scale-factor', String(pdfPage.userUnit));
    const scaleNow = () =>
      Math.min(
        (page.box.clientWidth / viewport.width) * (window.devicePixelRatio || 1),
        Math.sqrt(6_000_000 / (viewport.width * viewport.height)),
        8192 / Math.max(viewport.width, viewport.height),
      );
    let drawnAt = 0;
    const paint = () => {
      drawnAt = scaleNow();
      const canvas = doc.createElement('canvas');
      canvas.ariaHidden = 'true';
      const pixels = pdfPage.getViewport({ scale: drawnAt });
      canvas.width = Math.max(1, Math.ceil(pixels.width));
      canvas.height = Math.max(1, Math.ceil(pixels.height));
      const render = pdfPage.render({ canvas, viewport: pixels });
      signal.addEventListener('abort', () => render.cancel(), { once: true });
      return { canvas, done: render.promise };
    };
    const { canvas, done } = paint();
    page.sharpen = () => {
      if (scaleNow() < drawnAt * 1.1) return;
      const sharper = paint();
      void sharper.done.then(
        () => sheet.querySelector('canvas')?.replaceWith(sharper.canvas),
        () => {}, // scrolled away meanwhile; the page is drawn again when it returns
      );
    };
    // PDF.js keeps a page's decoded images until told otherwise.
    signal.addEventListener(
      'abort',
      () => void done.catch(() => {}).then(() => pdfPage.cleanup()),
      { once: true },
    );
    const layer = doc.createElement('div');
    layer.className = 'textLayer';
    sheet.append(canvas, layer);
    page.box.replaceChildren(sheet);
    fit(page);
    await Promise.all([done, paintText(pdfPage, layer, signal)]);
  };

  const paintPage = (number: number) => {
    const page = pages[number - 1]!;
    if (!page.drawing) {
      const abort = new AbortController();
      const done = draw(number, page, abort.signal);
      page.drawing = { abort, done };
    }
    return page.drawing.done;
  };
  const release = (page: SourcePage) => {
    page.drawing?.abort.abort();
    delete page.drawing;
    delete page.sharpen;
    const canvas = page.box.querySelector('canvas');
    if (canvas) canvas.width = canvas.height = 0;
    page.box.replaceChildren();
  };
  const nearby = new IntersectionObserver(
    (entries) => {
      for (const { target, isIntersecting } of entries) {
        const number = Number((target as HTMLElement).dataset.page);
        if (isIntersecting) {
          const done = paintPage(number);
          void done.catch(() => {
            if (pages[number - 1]?.drawing?.done === done) onRenderError();
          });
        } else if (pages[number - 1]!.drawing) release(pages[number - 1]!);
      }
    },
    { rootMargin: '600px 0px' },
  );
  let settling: ReturnType<typeof setTimeout> | undefined;
  const resized = new ResizeObserver(() => {
    for (const page of pages) if (page.drawing) fit(page);
    clearTimeout(settling);
    settling = setTimeout(() => {
      for (const page of pages) page.sharpen?.();
    }, 200);
  });
  const goTo = (number: number) =>
    pages[number - 1]?.box.scrollIntoView({ block: 'start', behavior: 'instant' });
  const start = Math.max(1, Math.min(Math.trunc(initial) || 1, pages.length));
  goTo(start);
  for (const page of pages) nearby.observe(page.box);
  resized.observe(main);
  try {
    await paintPage(start);
  } catch (error) {
    nearby.disconnect();
    resized.disconnect();
    throw error;
  }
  hover.start();
  return {
    goTo(number: number) {
      generation++;
      goTo(number);
    },
    follow(point: HoverPoint | null) {
      const mine = ++generation;
      if (!point) {
        hover.showRemote(null, 'source');
        return;
      }
      const pageNo = Number(/^pdf-(\d+)-\d+$/.exec(point.segmentId)?.[1]);
      const page = pages[pageNo - 1];
      if (!page) return;
      if (!page.drawing) goTo(pageNo);
      void paintPage(pageNo)
        .then(() => {
          if (mine === generation) hover.showRemote(point, 'source');
        })
        .catch(() => {});
    },
    remove() {
      generation++;
      nearby.disconnect();
      resized.disconnect();
      clearTimeout(settling);
      hover.stop();
      for (const page of pages) if (page.drawing) release(page);
    },
  };
}
