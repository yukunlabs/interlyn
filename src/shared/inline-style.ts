/** Inline styles use browser.scripting.insertCSS on pages with restrictive content policies. CSS variables carry the reader's theme. */

/** Custom element that wraps every translation we insert into a page. */
export const TRANSLATION_TAG = 'interlyn-tr';

/** CSS Custom Highlight name for hover linking (src/content/hover-link.ts). */
export const HOVER_HIGHLIGHT = 'interlyn-hover';

/** Appearance shared by the page session and live theme updates. */
export interface PageTheme {
  /** Learning mode: translations blurred / invisible until hovered (or ⌥ held). */
  learning: 'off' | 'blur' | 'hide';
  color: ThemeColor;
  /** Font size of translations relative to the original, e.g. 0.9 (within SCALE_RANGE). */
  scale: number;
}

export const THEME_COLOR_NAMES = ['inherit', 'gray', 'blue', 'green', 'brown'] as const;
export type ThemeColor = (typeof THEME_COLOR_NAMES)[number];
export const SCALE_RANGE = { min: 0.7, max: 1.3 } as const;

export const DEFAULT_THEME: PageTheme = { learning: 'off', color: 'inherit', scale: 1 };

/** Light-and-dark friendly tints (applied with the page's own text color as fallback). */
export const THEME_COLORS: Record<PageTheme['color'], string> = {
  inherit: 'inherit',
  gray: '#6e6e73',
  blue: '#1d6fdc',
  green: '#1f8a4c',
  brown: '#8a5a2b',
};

const T = TRANSLATION_TAG;

export const HOVER_HIGHLIGHT_CSS = `::highlight(${HOVER_HIGHLIGHT}) {
  background-color: rgba(255, 214, 10, 0.38);
}`;

export function inlineTranslationCss(shadow = false): string {
  const root = (attributes: string) =>
    shadow ? `:host-context(:root${attributes})` : `:root${attributes}`;
  const learning = '[data-interlyn-learning]';
  return `
${T} {
  display: block;
  margin: 0.3em 0 0;
  padding: 0;
  opacity: 0.85;
  color: var(--interlyn-color, inherit);
  font-size: calc(1em * var(--interlyn-scale, 1));
  transition: filter 0.15s ease, opacity 0.15s ease;
}
${T}[data-interlyn-layout="inline"] {
  display: inline;
  margin: 0 0 0 0.35em;
}
/* A margin separates the two languages visually but does not provide a line break. */
${T}[data-interlyn-layout="inline"]::before {
  content: "\\200b";
}
${T}[data-interlyn-fallback] {
  font-style: italic;
}
${T}[data-interlyn-failed] {
  display: inline;
  margin: 0 0 0 0.35em;
  padding: 0 0.4em;
  border-radius: 0.6em;
  font-size: 0.75em;
  line-height: 1.6;
  color: #b42318;
  background: rgba(215, 0, 21, 0.08);
  cursor: pointer;
  opacity: 1;
  filter: none !important;
  user-select: none;
}
/* Hidden until asked for; the reveal rules are one attribute more specific, so they win. */
${root('[data-interlyn-learning="blur"]')} ${T}:not([data-interlyn-failed]) {
  filter: blur(5px);
}
${root('[data-interlyn-learning="hide"]')} ${T}:not([data-interlyn-failed]) {
  opacity: 0;
}
${root(learning)} *:hover > ${T}:not([data-interlyn-failed]),
${root(learning)} ${T}:not([data-interlyn-failed]):hover,
${root(learning + '[data-interlyn-reveal]')} ${T}:not([data-interlyn-failed]) {
  filter: none;
  opacity: 0.85;
}
${HOVER_HIGHLIGHT_CSS}
`;
}

export const INLINE_TRANSLATION_CSS = inlineTranslationCss();
