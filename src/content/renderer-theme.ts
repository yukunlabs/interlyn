/**
 * Translation appearance and learning mode use data
 * attributes and CSS variables on the root element, read by the static page stylesheet
 * (src/shared/inline-style.ts). The only writes are to our own `data-interlyn-*` attributes and
 * `--interlyn-*` properties; `clearTheme` removes them all.
 */

import {
  HOVER_HIGHLIGHT_CSS,
  inlineTranslationCss,
  THEME_COLORS,
  type PageTheme,
} from '../shared/inline-style';

const frameDocuments = new WeakMap<Document, Set<Document>>();
const themes = new WeakMap<Document, PageTheme>();

/** A feed or another XML document, shown on its own or in a frame, has no element to style. */
const canStyle = (root: HTMLElement | null): root is HTMLElement =>
  !!root && 'dataset' in root && 'style' in root;

function styleRoot(root: HTMLElement | null, theme: PageTheme) {
  if (!canStyle(root)) return;
  if (theme.learning === 'off') delete root.dataset.interlynLearning;
  else root.dataset.interlynLearning = theme.learning;
  if (theme.color === 'inherit') root.style.removeProperty('--interlyn-color');
  else root.style.setProperty('--interlyn-color', THEME_COLORS[theme.color]);
  if (theme.scale === 1) root.style.removeProperty('--interlyn-scale');
  else root.style.setProperty('--interlyn-scale', String(theme.scale));
}

export function applyTheme(doc: Document, theme: PageTheme): void {
  themes.set(doc, theme);
  for (const current of [doc, ...(frameDocuments.get(doc) ?? [])]) {
    styleRoot(current.documentElement, theme);
  }
}

/** Learning mode: show every translation while the reveal key is held. */
export function setReveal(doc: Document, on: boolean): void {
  for (const current of [doc, ...(frameDocuments.get(doc) ?? [])])
    current.documentElement?.toggleAttribute('data-interlyn-reveal', on);
}

function resetRoot(root: HTMLElement | null) {
  if (!canStyle(root)) return;
  delete root.dataset.interlynLearning;
  delete root.dataset.interlynReveal;
  root.style.removeProperty('--interlyn-color');
  root.style.removeProperty('--interlyn-scale');
}

export function clearTheme(doc: Document): void {
  themes.delete(doc);
  for (const current of [doc, ...(frameDocuments.get(doc) ?? [])])
    resetRoot(current.documentElement);
}

/** The top page's injected stylesheet cannot cross a shadow or document boundary. Use a
 * constructed sheet from the owning realm, preserving every sheet supplied by the page. */
export function mountContentStyle(
  top: Document,
  root: Document | ShadowRoot,
  inline: boolean,
): () => void {
  const doc = root.nodeType === Node.DOCUMENT_NODE ? (root as Document) : root.ownerDocument!;
  const sheet = new doc.defaultView!.CSSStyleSheet();
  sheet.replaceSync(inline ? inlineTranslationCss(root !== doc) : HOVER_HIGHLIGHT_CSS);
  root.adoptedStyleSheets = [...root.adoptedStyleSheets, sheet];
  if (inline && root === doc) {
    let frames = frameDocuments.get(top);
    if (!frames) frameDocuments.set(top, (frames = new Set()));
    frames.add(doc);
    const theme = themes.get(top);
    if (theme) styleRoot(doc.documentElement, theme);
    doc.documentElement?.toggleAttribute(
      'data-interlyn-reveal',
      top.documentElement.hasAttribute('data-interlyn-reveal'),
    );
  }
  return () => {
    root.adoptedStyleSheets = root.adoptedStyleSheets.filter((current) => current !== sheet);
    if (!inline || root !== doc) return;
    frameDocuments.get(top)?.delete(doc);
    resetRoot(doc.documentElement);
  };
}
