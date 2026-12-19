/**
 * The selection-translation bubble: a small "Translate" button next to a selection and a
 * panel with the translation. Lives in its own shadow root under one `<interlyn-bubble>` host, so
 * page styles can't reach it and it can't disturb the page. Text is set with `textContent` only.
 */

import { isKeyMeaning } from '../core/key-meaning';
import type { LookupDraft } from '../core/prompt/lookup';

const BUBBLE_TAG = 'interlyn-bubble';

const CSS = `
:host { all: initial; }
.button, .panel {
  position: fixed;
  z-index: 2147483647;
  box-sizing: border-box;
  font: 13.5px/1.55 -apple-system, BlinkMacSystemFont, 'SF Pro Text', 'PingFang SC',
    'Helvetica Neue', 'Microsoft YaHei', sans-serif;
  -webkit-font-smoothing: antialiased;
  color: #1d1d1f;
  background: rgba(255, 255, 255, 0.97);
  -webkit-backdrop-filter: saturate(180%) blur(24px);
  backdrop-filter: saturate(180%) blur(24px);
  box-shadow: 0 0 0 0.5px rgba(0, 0, 0, 0.12), 0 10px 32px rgba(0, 0, 0, 0.16);
}
.button {
  display: grid;
  place-items: center;
  width: max-content;
  height: 26px;
  padding: 0 8px;
  border: 0;
  border-radius: 8px;
  color: #fff;
  background: #0a6cff;
  font-size: 13px;
  font-weight: 600;
  cursor: pointer;
}
.button:hover { background: #0062e6; }

/* Simple panel: a translated sentence, a status, an error. */
.panel {
  width: max-content;
  max-width: min(380px, calc(100vw - 24px));
  max-height: min(360px, calc(100vh - 24px));
  overflow: auto;
  padding: 12px 14px;
  border-radius: 14px;
}
.original {
  margin: 0 0 6px;
  color: #86868b;
  font-size: 12px;
  line-height: 1.45;
  display: -webkit-box;
  -webkit-line-clamp: 2;
  -webkit-box-orient: vertical;
  overflow: hidden;
}
.text { margin: 0; font-size: 14px; line-height: 1.6; white-space: pre-wrap; overflow-wrap: anywhere; }
.text[data-state='loading'] { color: #86868b; }
.text[data-state='streaming']::after, .pending::after {
  content: ''; display: inline-block; width: 6px; height: 6px; margin-left: 6px;
  border-radius: 50%; background: currentColor; opacity: 0.35; vertical-align: middle;
  animation: pulse 1s ease-in-out infinite;
}
@keyframes pulse { 50% { opacity: 0.1; } }
.text[data-state='error'] { color: #d70015; }
.text[data-state='ok'] { color: #248a3d; }
.link {
  padding: 0; border: 0; background: none; color: #0a6cff;
  font: inherit; font-size: 12.5px; cursor: pointer;
}
.link:hover { text-decoration: underline; }
.actions { display: flex; justify-content: flex-end; gap: 8px; margin-top: 10px; }

/* Dictionary: fixed header and footer, scrolling body. */
.panel.dict {
  display: flex;
  flex-direction: column;
  width: 360px;
  max-width: calc(100vw - 24px);
  max-height: min(460px, calc(100vh - 24px));
  padding: 0;
  overflow: hidden;
}
.dict-head { padding: 14px 16px 10px; }
.word { display: block; font-size: 20px; font-weight: 650; line-height: 1.25; letter-spacing: -0.01em; }
.phons { display: flex; flex-wrap: wrap; gap: 2px 14px; margin-top: 4px; }
.phon { display: inline-flex; align-items: center; gap: 4px; color: #86868b; font-size: 12.5px; }
.speak {
  display: inline-grid; place-items: center; width: 20px; height: 20px; padding: 0;
  border: 0; border-radius: 50%; background: none; color: #0a6cff; cursor: pointer;
}
.speak:hover { background: rgba(10, 108, 255, 0.1); }
.dict-body { flex: 1; min-height: 0; overflow: auto; padding: 0 16px 14px; }
.section + .section { margin-top: 14px; }
.label {
  margin: 0 0 4px;
  color: #86868b;
  font-size: 11px;
  font-weight: 600;
  letter-spacing: 0.02em;
}
.in-context { margin: 0; padding-left: 10px; border-left: 2px solid #ffcc00; }
.senses { margin: 0; padding: 0; list-style: none; display: grid; gap: 4px; }
.senses li { display: grid; grid-template-columns: 30px 1fr; gap: 4px; }
.pos { color: #86868b; font-size: 12px; font-style: italic; line-height: 21px; }
.senses strong { font-weight: 600; }
.examples { margin: 0; padding: 0; list-style: none; display: grid; gap: 8px; }
.examples .en { font-size: 13px; }
.examples .zh { color: #86868b; font-size: 12.5px; }
.dict-foot {
  display: flex; align-items: center; gap: 12px;
  padding: 10px 16px;
  border-top: 0.5px solid rgba(60, 60, 67, 0.16);
}
.pending { margin: 12px 0 0; color: #86868b; font-size: 12.5px; }
.dict-foot button:disabled { opacity: 0.4; cursor: default; }
.dict-foot .primary.done {
  display: inline-flex; align-items: center; gap: 5px; opacity: 1;
  background: rgba(120, 120, 128, 0.12); color: #6e6e73;
}
.done-text { display: inline-flex; align-items: center; gap: 4px; color: #6e6e73; font-size: 12.5px; }
.note { margin-left: auto; font-size: 12px; color: #d70015; }

/* Term form. */
form { display: grid; gap: 8px; min-width: 260px; }
label { display: grid; gap: 3px; font-size: 11.5px; color: #86868b; }
input, select {
  box-sizing: border-box; width: 100%; height: 28px; padding: 0 9px;
  border: 0; border-radius: 7px; background: rgba(120, 120, 128, 0.12);
  color: inherit; font: inherit; font-size: 13px; outline: none;
}
input:focus-visible, select:focus-visible { box-shadow: 0 0 0 3px rgba(10, 108, 255, 0.35); }
.primary, .secondary {
  height: 26px; padding: 0 12px; border: 0; border-radius: 7px;
  font: inherit; font-size: 12.5px; font-weight: 500; cursor: pointer; white-space: nowrap;
}
.primary { background: #0a6cff; color: #fff; }
.primary:hover { background: #0062e6; }
.secondary { background: rgba(120, 120, 128, 0.12); color: inherit; }

@media (prefers-color-scheme: dark) {
  .button, .panel {
    color: #f5f5f7;
    background: rgba(40, 40, 42, 0.97);
    box-shadow: 0 0 0 0.5px rgba(255, 255, 255, 0.14), 0 10px 32px rgba(0, 0, 0, 0.5);
  }
  .button, .primary { background: #0a84ff; }
  .original, .text[data-state='loading'], label, .phon, .label, .pos, .examples .zh {
    color: rgba(235, 235, 245, 0.6);
  }
  .text[data-state='error'], .note { color: #ff453a; }
  .text[data-state='ok'] { color: #30d158; }
  .pending { color: rgba(235, 235, 245, 0.6); }
  .dict-foot .primary.done { background: rgba(120, 120, 128, 0.24); color: rgba(235, 235, 245, 0.6); }
  .done-text { color: rgba(235, 235, 245, 0.6); }
  .link, .speak { color: #0a84ff; }
  .speak:hover { background: rgba(10, 132, 255, 0.18); }
  .in-context { border-left-color: #ffd60a; }
  .dict-foot { border-top-color: rgba(84, 84, 88, 0.6); }
  input, select, .secondary { background: rgba(120, 120, 128, 0.24); }
}
`;

export interface Rect {
  left: number;
  top: number;
  right: number;
  bottom: number;
}

/** What the dictionary panel shows; it is re-rendered as the entry streams in. */
export interface DictionaryView {
  /** The headword, or the selection until the model names it. */
  word: string;
  draft: LookupDraft;
  /** Still being written: actions wait. */
  pending: boolean;
  /** Already in the word book. */
  saved: boolean;
  /** Just added to the glossary. */
  termSaved?: boolean;
  /** An action that failed. */
  error?: string;
}

export interface DictionaryActions {
  speak: (lang: 'en-GB' | 'en-US') => void;
  addWord: () => void;
  addTerm: () => void;
}

export interface Bubble {
  /** The small button at the end of the selection. */
  showButton(rect: Rect, onClick: () => void, label?: string, title?: string): void;
  /** A text panel; showing the same `original` again updates it in place (streaming). */
  showPanel(
    rect: Rect,
    original: string,
    state: 'loading' | 'streaming' | 'done' | 'error' | 'ok',
    text: string,
    action?: { label: string; run: () => void },
  ): void;
  /** Dictionary view for a word / short phrase; keeps its scroll on update. */
  showDictionary(rect: Rect, view: DictionaryView, actions: DictionaryActions): void;
  /** Edit a glossary entry for one site or all sites. */
  showTermForm(
    rect: Rect,
    initial: { source: string; target: string },
    onSave: (term: { source: string; target: string; scope: 'global' | 'site' }) => void,
  ): void;
  hide(): void;
  /** True if the event target is (inside) the bubble. */
  contains(node: Node | null): boolean;
  destroy(): void;
}

/** `createElement` makes HTML elements only in HTML documents; a feed shown by Chrome is XML. */
const html = <K extends keyof HTMLElementTagNameMap>(doc: Document, tag: K) =>
  doc.createElementNS('http://www.w3.org/1999/xhtml', tag) as HTMLElementTagNameMap[K];

/** Speaker glyph (SVG built element by element; no markup strings). */
function speakerIcon(doc: Document): SVGSVGElement {
  const NS = 'http://www.w3.org/2000/svg';
  const svg = doc.createElementNS(NS, 'svg');
  svg.setAttribute('width', '11');
  svg.setAttribute('height', '11');
  svg.setAttribute('viewBox', '0 0 16 16');
  svg.setAttribute('aria-hidden', 'true');
  const body = doc.createElementNS(NS, 'path');
  body.setAttribute('d', 'M2 6h3l4-3.5v11L5 10H2z');
  body.setAttribute('fill', 'currentColor');
  const wave = doc.createElementNS(NS, 'path');
  wave.setAttribute('d', 'M11.5 5.5a3.5 3.5 0 0 1 0 5M13.5 3.5a6.3 6.3 0 0 1 0 9');
  wave.setAttribute('fill', 'none');
  wave.setAttribute('stroke', 'currentColor');
  wave.setAttribute('stroke-width', '1.6');
  wave.setAttribute('stroke-linecap', 'round');
  svg.append(body, wave);
  return svg;
}

/** Check mark for finished actions (built element by element). */
function checkIcon(doc: Document): SVGSVGElement {
  const NS = 'http://www.w3.org/2000/svg';
  const svg = doc.createElementNS(NS, 'svg');
  svg.setAttribute('width', '10');
  svg.setAttribute('height', '10');
  svg.setAttribute('viewBox', '0 0 16 16');
  svg.setAttribute('aria-hidden', 'true');
  const path = doc.createElementNS(NS, 'path');
  path.setAttribute('d', 'M2.5 8.5l3.5 3.5 7.5-8');
  path.setAttribute('fill', 'none');
  path.setAttribute('stroke', 'currentColor');
  path.setAttribute('stroke-width', '2.2');
  path.setAttribute('stroke-linecap', 'round');
  path.setAttribute('stroke-linejoin', 'round');
  svg.appendChild(path);
  return svg;
}

/**
 * Only the reader may act: a page script can dispatch events at the bubble (and reach into its
 * shadow root), but those events are never `isTrusted` (they would spend the reader's quota or
 * write glossary terms).
 */
const byReader =
  <E extends Event>(handler: (event: E) => void) =>
  (event: E) => {
    if (event.isTrusted) handler(event);
  };

const GAP = 8;
const MARGIN = 12;

export function createBubble(doc: Document): Bubble {
  const win = doc.defaultView!;
  let host: HTMLElement | null = null;
  let root: ShadowRoot | null = null;

  const ensure = () => {
    if (host?.isConnected && root) return root;
    host = doc.createElementNS('http://www.w3.org/1999/xhtml', BUBBLE_TAG);
    host.lang = 'en';
    host.setAttribute('translate', 'no');
    root = host.attachShadow({ mode: 'open' });
    const style = html(doc, 'style');
    style.textContent = CSS;
    root.appendChild(style);
    doc.documentElement.appendChild(host);
    return root;
  };

  /** The simple panel on screen, for in-place updates while text streams in. */
  let simple: { original: string; body: HTMLElement; panel: HTMLElement } | null = null;

  const clear = () => {
    simple = null;
    if (!root) return;
    for (const node of [...root.childNodes]) if (node.nodeName !== 'STYLE') node.remove();
  };

  /** Below the selection if it fits, else above; always inside the viewport. */
  const place = (element: HTMLElement, rect: Rect, alignEnd: boolean) => {
    const { width, height } = element.getBoundingClientRect();
    const maxLeft = win.innerWidth - width - MARGIN;
    const left = Math.max(MARGIN, Math.min(alignEnd ? rect.right - width / 2 : rect.left, maxLeft));
    const below = rect.bottom + GAP;
    const top =
      below + height + MARGIN <= win.innerHeight
        ? below
        : Math.max(MARGIN, rect.top - GAP - height);
    element.style.left = `${Math.round(left)}px`;
    element.style.top = `${Math.round(top)}px`;
  };

  return {
    showButton(rect, onClick, label = 'Translate', title = 'Translate selected text') {
      const shadow = ensure();
      clear();
      const button = html(doc, 'button');
      button.className = 'button';
      button.type = 'button';
      button.title = title;
      button.textContent = label;
      // mousedown: act before the click clears the page selection.
      button.addEventListener(
        'mousedown',
        byReader((event) => {
          event.preventDefault();
          event.stopPropagation();
          onClick();
        }),
      );
      shadow.appendChild(button);
      place(button, rect, true);
    },
    showPanel(rect, original, state, text, action) {
      if (simple?.panel.isConnected && simple.original === original && !action) {
        simple.body.dataset.state = state;
        simple.body.textContent = text;
        place(simple.panel, rect, false);
        return;
      }
      const shadow = ensure();
      clear();
      const panel = html(doc, 'div');
      panel.className = 'panel';
      panel.setAttribute('role', 'dialog');
      panel.setAttribute('aria-label', 'Selection translation');
      const source = html(doc, 'p');
      source.className = 'original';
      source.textContent = original;
      const body = html(doc, 'p');
      body.className = 'text';
      body.dataset.state = state;
      body.textContent = text;
      panel.append(source, body);
      if (action) {
        const actions = html(doc, 'div');
        actions.className = 'actions';
        const button = html(doc, 'button');
        button.type = 'button';
        button.className = 'link';
        button.textContent = action.label;
        button.addEventListener('click', byReader(action.run));
        actions.appendChild(button);
        panel.appendChild(actions);
      }
      shadow.appendChild(panel);
      place(panel, rect, false);
      if (!action) simple = { original, body, panel };
    },
    showDictionary(rect, view, actions) {
      const shadow = ensure();
      const scrolled = shadow.querySelector('.dict-body')?.scrollTop ?? 0;
      clear();
      const { draft } = view;
      const el = <K extends keyof HTMLElementTagNameMap>(
        tag: K,
        className?: string,
        text?: string,
      ) => {
        const node = html(doc, tag);
        if (className) node.className = className;
        if (text !== undefined) node.textContent = text;
        return node;
      };
      const section = (label: string) => {
        const box = el('section', 'section');
        box.appendChild(el('p', 'label', label));
        return box;
      };
      const panel = el('div', 'panel dict');
      panel.setAttribute('role', 'dialog');
      panel.setAttribute('aria-label', `Dictionary entry for ${view.word}`);
      panel.setAttribute('aria-busy', String(view.pending));

      // Header: the word and its pronunciations (only those the model gave).
      const head = el('div', 'dict-head');
      head.appendChild(el('span', 'word', view.word));
      const phons = el('div', 'phons');
      for (const [label, ipa, lang] of [
        ['UK', draft.phonetic.uk, 'en-GB'],
        ['US', draft.phonetic.us, 'en-US'],
      ] as const) {
        if (!ipa) continue;
        const phon = el('span', 'phon', `${label} /${ipa}/`);
        const speak = el('button', 'speak');
        speak.type = 'button';
        speak.title = `${label} pronunciation`;
        speak.setAttribute('aria-label', `${label} pronunciation`);
        speak.appendChild(speakerIcon(doc));
        speak.addEventListener(
          'click',
          byReader(() => actions.speak(lang)),
        );
        phon.appendChild(speak);
        phons.appendChild(phon);
      }
      if (phons.childElementCount > 0) head.appendChild(phons);

      // Body (scrolls): in this passage, senses, examples — each as soon as it arrives.
      const body = el('div', 'dict-body');
      if (draft.inContext) {
        const context = section('In this passage');
        context.appendChild(el('p', 'in-context', draft.inContext));
        body.appendChild(context);
      }
      if (draft.senses.length > 0) {
        const senses = section('Definitions');
        const list = el('ul', 'senses');
        for (const sense of draft.senses.slice(0, 4)) {
          const item = el('li');
          item.appendChild(el('span', 'pos', sense.pos));
          // The meanings worth learning stand out.
          const meanings = el('span');
          sense.meanings.forEach((meaning, i) => {
            if (i > 0) meanings.append(', ');
            meanings.appendChild(
              el(isKeyMeaning(sense, i) ? 'strong' : 'span', undefined, meaning),
            );
          });
          item.appendChild(meanings);
          list.appendChild(item);
        }
        senses.appendChild(list);
        body.appendChild(senses);
      }
      if (draft.examples.length > 0) {
        const examples = section('Examples');
        const list = el('ul', 'examples');
        for (const example of draft.examples) {
          const item = el('li');
          item.appendChild(el('div', 'en', example.en));
          item.appendChild(el('div', 'zh', example.zh));
          list.appendChild(item);
        }
        examples.appendChild(list);
        body.appendChild(examples);
      }

      if (view.pending)
        body.appendChild(
          el(
            'p',
            'pending',
            draft.inContext || draft.headword
              ? 'Loading definitions and examples'
              : 'Looking up word',
          ),
        );

      // Footer (always visible): actions; a finished one turns into its quiet "done" state.
      const foot = el('div', 'dict-foot');
      const add = el('button', view.saved ? 'primary done' : 'primary');
      add.type = 'button';
      if (view.saved) {
        add.disabled = true;
        add.append(checkIcon(doc), 'Saved to vocabulary');
      } else {
        add.textContent = 'Add to vocabulary';
        add.disabled = view.pending;
        add.addEventListener('click', byReader(actions.addWord));
      }
      foot.appendChild(add);
      if (view.termSaved) {
        const done = el('span', 'done-text');
        done.append(checkIcon(doc), 'Added to glossary');
        foot.appendChild(done);
      } else {
        const term = el('button', 'link', 'Add to glossary');
        term.type = 'button';
        term.disabled = view.pending;
        term.addEventListener('click', byReader(actions.addTerm));
        foot.appendChild(term);
      }
      if (view.error) foot.appendChild(el('span', 'note', view.error));

      panel.append(head, body, foot);
      shadow.appendChild(panel);
      body.scrollTop = scrolled;
      place(panel, rect, false);
    },
    showTermForm(rect, initial, onSave) {
      const shadow = ensure();
      clear();
      const panel = html(doc, 'div');
      panel.className = 'panel';
      panel.setAttribute('role', 'dialog');
      panel.setAttribute('aria-label', 'Edit term');
      const form = html(doc, 'form');
      const field = (labelText: string, input: HTMLInputElement | HTMLSelectElement) => {
        const label = html(doc, 'label');
        label.append(labelText, input);
        return label;
      };
      const source = html(doc, 'input');
      source.name = 'source';
      source.value = initial.source;
      source.placeholder = 'e.g. agent';
      source.required = true;
      source.maxLength = 200;
      const target = html(doc, 'input');
      target.name = 'target';
      target.value = initial.target;
      target.placeholder = 'Translated term';
      target.required = true;
      target.maxLength = 200;
      const scope = html(doc, 'select');
      scope.name = 'scope';
      for (const [value, text] of [
        ['site', 'This site'],
        ['global', 'All sites'],
      ] as const) {
        const option = html(doc, 'option');
        option.value = value;
        option.textContent = text;
        scope.appendChild(option);
      }
      const actions = html(doc, 'div');
      actions.className = 'actions';
      const cancel = html(doc, 'button');
      cancel.type = 'button';
      cancel.className = 'secondary';
      cancel.textContent = 'Cancel';
      cancel.addEventListener('click', clear);
      const save = html(doc, 'button');
      save.type = 'submit';
      save.className = 'primary';
      save.textContent = 'Save term';
      actions.append(cancel, save);
      form.append(
        field('Original term', source),
        field('Translation', target),
        field('Scope', scope),
        actions,
      );
      // A script can change the fields, but only the reader's own edits send trusted events.
      const typed = { source: initial.source, target: initial.target, scope: 'site' };
      for (const field of [source, target, scope]) {
        const note = byReader(() => {
          typed[field.name as keyof typeof typed] = field.value;
        });
        field.addEventListener('input', note);
      }
      // A script can submit the form (requestSubmit) and its submit event counts as trusted, so
      // saving also needs a real key press or click inside the form just before.
      let lastInput = -Infinity;
      const noteInput = byReader(() => {
        lastInput = performance.now();
      });
      form.addEventListener('keydown', noteInput, true);
      form.addEventListener('pointerdown', noteInput, true);
      form.addEventListener('submit', (event) => {
        event.preventDefault();
        if (performance.now() - lastInput > 1000) return;
        if (!typed.source.trim() || !typed.target.trim()) return;
        onSave({
          source: typed.source.trim(),
          target: typed.target.trim(),
          scope: typed.scope === 'global' ? 'global' : 'site',
        });
      });
      panel.appendChild(form);
      shadow.appendChild(panel);
      place(panel, rect, false);
      (initial.source ? target : source).focus();
    },
    hide: clear,
    contains: (node) => !!node && !!host && (node === host || host.contains(node)),
    destroy() {
      host?.remove();
      host = null;
      root = null;
    },
  };
}
