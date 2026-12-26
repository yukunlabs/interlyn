/**
 * Selection translation and dictionary in the page.
 *
 * Words and short phrases open a dictionary. Longer selections use their surrounding paragraph
 * for context. Readers can also edit a glossary term from a translated selection.
 *
 * Results stream over a temporary port. Closing the bubble cancels the request.
 */

import { isLookupCandidate, sentenceWith } from '../core/lookup-candidate';
import type { LookupDraft, LookupEntry } from '../core/prompt/lookup';
import { DEFAULT_TARGET, isInTargetScript, sameLanguage, sharesScript } from '../core/languages';
import { TRANSLATION_TAG } from '../shared/inline-style';
import { speak } from '../shared/speech';
import { isContentEditable } from './classifier';
import { detectPageLanguage } from './language';
import { readableSelection, readableText } from './reading-context';
import {
  askSelection,
  LIMITS,
  sendContentRequest,
  type ContentRequestType,
  type ContentRpc,
} from '../shared/messages';
import { createBubble, type Bubble, type DictionaryView, type Rect } from './renderer-bubble';

const BLOCK = 'p, li, td, th, dd, dt, blockquote, figcaption, h1, h2, h3, h4, h5, h6, pre, div';

export type Request = <T extends ContentRequestType>(
  request: ContentRpc[T]['request'],
) => Promise<ContentRpc[T]['response']>;

export type Ask = typeof askSelection;

const emptyDraft = (): LookupDraft => ({ phonetic: {}, senses: [], examples: [] });

export interface SelectionTranslator {
  start(): void;
  stop(): void;
  /** Context menu / shortcut: handle what is selected now (`fallback`: the browser's copy). */
  translateNow(fallback: string): void;
  /** Explains words that are not a selection of the page: those of a subtitle. */
  explain(words: SubtitleWords): void;
  /** Closes what is open. */
  close(): void;
}

export interface SubtitleWords {
  text: string;
  /** Where the panel must not be: the subtitle. */
  rect: Rect;
  /** The sentence it is in, and that with what is said around it. */
  sentence: string;
  context: string;
  translation?: string;
  /** Seconds into the video. */
  at: number;
  /** The part of the translation that is this word. */
  onMatch: (match: string) => void;
}

function isEditable(node: Node | null): boolean {
  const element = node?.nodeType === Node.ELEMENT_NODE ? (node as Element) : node?.parentElement;
  if (element?.closest('input, textarea, select')) return true;
  for (let at = element ?? null; at; at = at.parentElement) if (isContentEditable(at)) return true;
  return false;
}

function rectOf(selection: Selection | null): Rect | null {
  if (!selection || selection.rangeCount === 0) return null;
  const rect = selection.getRangeAt(0).getBoundingClientRect();
  if (rect.width === 0 && rect.height === 0) return null;
  return { left: rect.left, top: rect.top, right: rect.right, bottom: rect.bottom };
}

/** Text of the block around the selection, centred on it, size-limited. */
function contextOf(selection: Selection | null, text: string): string {
  const node = selection?.anchorNode ?? null;
  const element = node?.nodeType === Node.ELEMENT_NODE ? (node as Element) : node?.parentElement;
  const block = element?.closest(BLOCK) ?? element;
  const around = block ? readableText(block) : '';
  const max = LIMITS.selectionContextLength;
  if (around.length <= max) return around;
  const at = Math.max(0, around.indexOf(text.slice(0, 40)));
  const start = Math.max(0, Math.min(at - max / 2, around.length - max));
  return around.slice(start, start + max);
}

export function createSelectionTranslator(deps: {
  doc: Document;
  request?: Request;
  ask?: Ask;
  /** Part of our translation (inline translations; the split view's right page). */
  isTranslation?: (node: Node) => boolean;
  /** The page's language; detected on first use by default. */
  pageLanguage?: () => Promise<string>;
  /**
   * False once the extension was reloaded or updated (WXT's `ctx.isValid`). Such an orphaned
   * script stops at the reader's next selection instead of offering a button that cannot work;
   * reading `ctx.isValid` also runs the script's own cleanup.
   */
  isValid?: () => boolean;
  /** False: only what is passed to `explain`, not what the reader selects in the page. */
  selections?: boolean;
  /** The panel was closed, or gives way to another. */
  onClose?: () => void;
}): SelectionTranslator {
  const { doc } = deps;
  const win = doc.defaultView!;
  const request: Request = deps.request ?? ((r) => sendContentRequest(r));
  const ask: Ask = deps.ask ?? askSelection;
  /** Cancels the answer being streamed (closing its Port stops the model call). */
  let cancel: (() => void) | null = null;
  const stopAsking = () => {
    cancel?.();
    cancel = null;
  };
  const isTranslation =
    deps.isTranslation ??
    ((node: Node) => {
      const element = node.nodeType === Node.ELEMENT_NODE ? (node as Element) : node.parentElement;
      return element?.closest(TRANSLATION_TAG) != null;
    });
  /** Read the language configuration once per page. */
  let languages: Promise<{ source: string; target: string }> | null = null;
  const languagesOnce = () =>
    (languages ??= Promise.all([
      request<'selection/config'>({ type: 'selection/config' }).then(
        (r) => r.targetLang,
        () => DEFAULT_TARGET,
      ),
      (deps.pageLanguage ?? (() => detectPageLanguage(doc)))().catch(() => 'und'),
    ]).then(([target, source]) => ({ source, target })));
  let bubble: Bubble | null = null;
  /** Bumped by every new action; answers to older ones are dropped. */
  let generation = 0;

  const ui = () => (bubble ??= createBubble(doc));

  const current = () => {
    const selection = win.getSelection();
    let focused = doc.activeElement;
    while (focused?.shadowRoot?.activeElement) focused = focused.shadowRoot.activeElement;
    const selected =
      doc.designMode?.toLowerCase() === 'on' || isEditable(focused)
        ? null
        : readableSelection(selection);
    const blocked = selected === null;
    const text = (selected ?? '').replace(/\s+/g, ' ').trim();
    return { text, rect: blocked ? null : rectOf(selection), selection, blocked };
  };

  /** Save a term and its translation to the glossary. */
  const editTerm = (rect: Rect, initial: { source: string; target: string }, back?: () => void) => {
    ui().showTermForm(rect, initial, (term) => {
      const mine = ++generation;
      ui().showPanel(rect, `${term.source} → ${term.target}`, 'loading', 'Saving…');
      void request<'glossary/add'>({ type: 'glossary/add', ...term }).then(
        (result) => {
          if (mine !== generation) return;
          if (result.ok && back) return back();
          ui().showPanel(
            rect,
            `${term.source} → ${term.target}`,
            result.ok ? 'ok' : 'error',
            result.message,
          );
          if (result.ok) win.setTimeout(() => mine === generation && ui().hide(), 1500);
        },
        () =>
          mine === generation &&
          ui().showPanel(rect, term.source, 'error', 'Interlyn is not responding.'),
      );
    });
  };

  /** The finished dictionary entry, with its word-book and glossary actions. */
  const showEntry = (
    rect: Rect,
    entry: LookupEntry,
    sentence: string,
    state: { saved: boolean; termSaved?: boolean; error?: string },
    at?: number,
  ) => {
    const view: DictionaryView = { word: entry.headword, draft: entry, pending: false, ...state };
    ui().showDictionary(rect, view, {
      speak: (lang) => speak(win, entry.headword, lang),
      addWord: () => {
        const mine = ++generation;
        void request<'vocab/add'>({
          type: 'vocab/add',
          entry,
          sentence,
          ...(at === undefined ? {} : { at }),
        }).then(
          (result) =>
            mine === generation &&
            showEntry(
              rect,
              entry,
              sentence,
              {
                ...state,
                saved: result.ok,
                ...(result.ok ? {} : { error: result.message }),
              },
              at,
            ),
          () =>
            mine === generation &&
            showEntry(
              rect,
              entry,
              sentence,
              { ...state, error: 'Interlyn is not responding.' },
              at,
            ),
        );
      },
      addTerm: () =>
        editTerm(rect, { source: entry.headword, target: entry.senses[0]?.meanings[0] ?? '' }, () =>
          showEntry(rect, entry, sentence, { saved: state.saved, termSaved: true }, at),
        ),
    });
  };

  const handle = (text: string, rect: Rect, context: string, subtitle?: SubtitleWords) => {
    stopAsking();
    const mine = ++generation;
    const live = () => mine === generation;
    let finished = false;
    const failed = (message: string) => {
      finished = true;
      if (live()) ui().showPanel(rect, text, 'error', message);
    };
    const onClosed = () => {
      if (!finished) failed('Interlyn is not responding. Reload the page and try again.');
    };

    if (isLookupCandidate(text)) {
      // The panel opens at once with the word; parts appear as the model writes them.
      const render = (draft: LookupDraft) =>
        live() &&
        ui().showDictionary(
          rect,
          { word: draft.headword ?? text, draft, pending: true, saved: false },
          {
            speak: (lang) => speak(win, draft.headword ?? text, lang),
            addWord: () => {},
            addTerm: () => {},
          },
        );
      render(emptyDraft());
      cancel = ask(
        {
          type: 'lookup',
          text,
          context,
          ...(subtitle?.translation ? { translation: subtitle.translation } : {}),
        },
        (reply) => {
          if (!live()) return;
          if (reply.type === 'draft') {
            render(reply.draft);
            if (reply.draft.match) subtitle?.onMatch(reply.draft.match);
          } else if (reply.type === 'entry') {
            finished = true;
            showEntry(
              rect,
              reply.entry,
              subtitle?.sentence ?? sentenceWith(context, text),
              { saved: reply.saved },
              subtitle?.at,
            );
          } else if (reply.type === 'error') failed(reply.message);
        },
        onClosed,
      );
      return;
    }
    ui().showPanel(rect, text, 'loading', 'Translating…');
    cancel = ask(
      { type: 'translate', text, context },
      (reply) => {
        if (!live()) return;
        if (reply.type === 'partial') {
          if (reply.text) ui().showPanel(rect, text, 'streaming', reply.text);
        } else if (reply.type === 'translated') {
          finished = true;
          ui().showPanel(rect, text, 'done', reply.text);
        } else if (reply.type === 'error') failed(reply.message);
      },
      onClosed,
    );
  };

  /**
   * The bubble's buttons act on mousedown (before the page selection is lost); their button is
   * gone by the mouseup, which must not be taken for a new selection.
   */
  let pressedInBubble = false;
  // Only the reader's own input counts: a page script can fake these events (isTrusted false).
  const onMouseUp = (event: MouseEvent) => {
    if (!event.isTrusted) return;
    // The end of a press on the bubble, whose message (perhaps "reload the page") must stay.
    if (pressedInBubble) {
      pressedInBubble = false;
      return;
    }
    if (bubble?.contains(event.target as Node)) return;
    if (deps.isValid?.() === false) {
      translator.stop();
      return;
    }
    // Any later action, or stop(), makes this selection stale.
    const mine = generation;
    // Let the browser finish updating the selection first.
    win.setTimeout(() => {
      if (mine !== generation) return;
      const { text, rect, selection } = current();
      if (!text || !rect || isEditable(selection?.anchorNode ?? null)) return;
      if (text.length > LIMITS.selectionLength) return;
      if (selection?.anchorNode && isTranslation(selection.anchorNode)) {
        // A word of the translation: offer the term correction (short selections only).
        if (text.length <= 40)
          ui().showButton(
            rect,
            () => editTerm(rect, { source: '', target: text }),
            'Edit term',
            'Edit term',
          );
        return;
      }
      void languagesOnce().then(({ source, target }) => {
        if (mine !== generation || current().text !== text) return; // the reader moved on
        // Already in the translation's language: nothing to translate.
        if (sameLanguage(source, target)) return;
        if (!sharesScript(source, target) && isInTargetScript(text, target)) return;
        ui().showButton(rect, () => handle(text, rect, contextOf(selection, text)));
      });
    }, 0);
  };
  const close = () => {
    generation++;
    stopAsking();
    bubble?.hide();
    deps.onClose?.();
  };
  const onMouseDown = (event: MouseEvent) => {
    if (!event.isTrusted) return;
    pressedInBubble = !!bubble?.contains(event.target as Node);
    if (!pressedInBubble) close();
  };
  const onKey = (event: KeyboardEvent) => {
    if (event.isTrusted && event.key === 'Escape') close();
  };

  const translator: SelectionTranslator = {
    start() {
      if (deps.selections !== false) doc.addEventListener('mouseup', onMouseUp, true);
      doc.addEventListener('mousedown', onMouseDown, true);
      doc.addEventListener('keydown', onKey, true);
    },
    stop() {
      doc.removeEventListener('mouseup', onMouseUp, true);
      doc.removeEventListener('mousedown', onMouseDown, true);
      doc.removeEventListener('keydown', onKey, true);
      generation++;
      stopAsking();
      bubble?.destroy();
      bubble = null;
    },
    translateNow(fallback) {
      const { text, rect, selection, blocked } = current();
      if (blocked) return;
      const chosen = text || fallback.replace(/\s+/g, ' ').trim();
      if (!chosen) return;
      const at = rect ?? {
        left: win.innerWidth / 2 - 100,
        top: win.innerHeight / 3,
        right: win.innerWidth / 2 + 100,
        bottom: win.innerHeight / 3,
      };
      if (chosen.length > LIMITS.selectionLength) {
        close();
        ui().showPanel(
          at,
          chosen.slice(0, 200),
          'error',
          `Select up to ${LIMITS.selectionLength.toLocaleString('en')} characters, or translate the whole page.`,
        );
        return;
      }
      handle(chosen, at, contextOf(selection, chosen));
    },
    explain(words) {
      if (deps.isValid?.() === false) return translator.stop();
      const max = LIMITS.selectionContextLength;
      handle(words.text, words.rect, words.context.slice(0, max), words);
    },
    close,
  };
  return translator;
}
