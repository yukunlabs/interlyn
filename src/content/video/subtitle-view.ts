/** The two lines of subtitles over YouTube's player. */

import { SUBTITLE_FONTS, type SubtitleFont } from '../../shared/subtitle-fonts';
import type { Span } from '../../core/sentences';
import { linkedTo, type WordLink } from '../../core/word-links';
import { wordSpans } from '../../core/word-spans';

const HOST_TAG = 'interlyn-subtitles';
const NATIVE_CAPTIONS = '.ytp-caption-window-container { display: none !important; }';

const CSS = `
:host {
  position: absolute;
  inset: 0;
  z-index: 40;
  pointer-events: none;
  container-type: size;
}
.box {
  position: absolute;
  left: 50%;
  bottom: 4%;
  transform: translateX(-50%);
  width: max-content;
  max-width: 86%;
  box-sizing: border-box;
  padding: 0.35em 0.8em 0.45em;
  border-radius: 0.4em;
  background: rgba(8, 8, 8, 0.76);
  color: #fff;
  font: 500 clamp(15px, 4.1cqh, 42px) / 1.32 'YouTube Noto', Roboto, -apple-system, 'PingFang SC',
    'Microsoft YaHei', sans-serif;
  text-align: center;
  text-wrap: balance;
  pointer-events: auto;
  user-select: text;
  transition: bottom 0.12s ease;
}
.box.raised { bottom: max(13%, 76px); }
.box[hidden], .box > [hidden] { display: none; }
/* Dragging over words chooses them; the browser's own selection would show a second colour. */
.original { user-select: none; -webkit-user-select: none; }
.word { border-radius: 0.2em; cursor: pointer; }
.word:hover { background: rgba(255, 255, 255, 0.24); }
.part { border-radius: 0.2em; }
/* The word under the pointer and what it became, in either direction. */
.linked, .word.linked:hover { background: rgba(255, 196, 0, 0.42); color: #fff; }
.word.chosen, .part.chosen { background: #0a6cff; color: #fff; }
/* The original leads: it is what the reader is listening to. The translation is there to check. */
.translation { margin-top: 0.22em; font-size: 0.76em; font-weight: 400; color: rgba(255, 255, 255, 0.8); }
.learning .translation { filter: blur(0.32em); transition: filter 0.15s ease; }
.learning:hover .translation { filter: none; }
.note { font-size: 0.7em; font-weight: 400; color: #ffd98a; }
`;

export interface ChosenWords {
  text: string;
  /** As wide as the words, as high as the subtitles: a panel beside it hides neither line. */
  rect: { left: number; top: number; right: number; bottom: number };
}

export interface SubtitleView {
  /** `links`: which words of the one became which of the other, once known. */
  show(original: string, translation: string, links?: readonly WordLink[]): void;
  /** Highlights the part of the translation that goes with the chosen words. */
  match(text: string): void;
  /** Nothing is chosen any more. */
  clearChoice(): void;
  /** One line about a problem; '' removes it. */
  note(text: string): void;
  setLearning(on: boolean): void;
  setFont(font: SubtitleFont): void;
  /** Makes room for the player's controls, and hides during an ad. */
  refresh(): void;
  remove(): void;
}

export function createSubtitleView(
  player: HTMLElement,
  words?: { lang: string; onChoose: (words: ChosenWords) => void },
): SubtitleView {
  const doc = player.ownerDocument;
  const host = doc.createElement(HOST_TAG);
  // Not part of the page's text: translating the page leaves it alone.
  host.setAttribute('translate', 'no');
  const root = host.attachShadow({ mode: 'open' });
  const style = doc.createElement('style');
  style.textContent = CSS;
  const make = (name: string) => {
    const line = doc.createElement('div');
    line.className = name;
    line.dir = 'auto';
    line.hidden = true;
    return line;
  };
  const box = make('box');
  const [original, translation, note] = [make('original'), make('translation'), make('note')];
  box.append(original, translation, note);
  // A click on the subtitles is not a click on the video, which would pause it.
  for (const type of ['click', 'dblclick', 'mousedown'])
    box.addEventListener(type, (event) => event.stopPropagation());
  root.append(style, box);
  player.append(host);
  const native = doc.createElement('style');
  native.textContent = NATIVE_CAPTIONS;
  // A view with nothing but a note leaves YouTube's own captions on screen.
  if (words) doc.head.append(native);

  const stopped = new AbortController();
  const { signal } = stopped;
  const shown = { original: '', translation: '', links: NO_LINKS };
  /** Words of the original, and linked parts of the translation. */
  type Part = { start: number; end: number; element: HTMLElement };
  let spans: Part[] = [];
  let parts: Part[] = [];
  /** The chosen words, first and last. */
  let chosen: [number, number] | null = null;
  let anchor: number | null = null;
  /** What the dictionary says the chosen words became. */
  let matched = '';
  let pointed: { side: 'source' | 'target'; place: Span } | null = null;

  const reveal = (line: HTMLElement, text: string) => {
    line.hidden = !text;
    box.hidden = [original, translation, note].every((one) => one.hidden);
  };
  /** Writes a line with an element for each of these places in it. */
  const draw = (line: HTMLElement, text: string, places: readonly Span[], name: string): Part[] => {
    let at = 0;
    const nodes: Array<Node | string> = [];
    const drawn = places.map(([start, end]) => {
      const element = doc.createElement('span');
      element.className = name;
      element.textContent = text.slice(start, end);
      nodes.push(text.slice(at, start), element);
      at = end;
      return { start, end, element };
    });
    line.replaceChildren(...nodes, text.slice(at));
    reveal(line, text);
    return drawn;
  };
  const matchedPlace = (): Span[] => {
    const at = matched ? shown.translation.indexOf(matched) : -1;
    return at < 0 ? [] : [[at, at + matched.length]];
  };
  const drawTranslation = () => {
    // Links can overlap: every edge starts a new part.
    const places = [...shown.links.map((link) => link.target), ...matchedPlace()];
    const edges = [...new Set(places.flat())].sort((a, b) => a - b);
    const covered = edges
      .slice(1)
      .map((end, i): Span => [edges[i]!, end])
      .filter(([start, end]) => places.some(([a, b]) => a <= start && end <= b));
    parts = draw(translation, shown.translation, covered, 'part');
    paint();
  };
  const paint = () => {
    const mark = (name: string, source: readonly Span[], target: readonly Span[]) => {
      const within = (part: Part, places: readonly Span[]) =>
        places.some(([a, b]) => part.start < b && part.end > a);
      for (const part of spans) part.element.classList.toggle(name, within(part, source));
      for (const part of parts) part.element.classList.toggle(name, within(part, target));
    };
    const under = pointed && linkedTo(shown.links, pointed.side, pointed.place);
    mark('linked', under?.source ?? [], under?.target ?? []);
    const place: Span | null = chosen && [spans[chosen[0]]!.start, spans[chosen[1]]!.end];
    const became = place && linkedTo(shown.links, 'source', place)?.target;
    mark('chosen', place ? [place] : [], place ? (became ?? matchedPlace()) : []);
  };
  const choose = (range: [number, number] | null) => {
    chosen = range;
    if (matched) {
      matched = '';
      drawTranslation();
    } else paint();
  };
  const point = (side: 'source' | 'target', among: () => Part[]) => (event: Event) => {
    const part = among().find(({ element }) => element === event.target);
    pointed = part ? { side, place: [part.start, part.end] } : null;
    paint();
  };
  original.addEventListener(
    'mouseover',
    point('source', () => spans),
  );
  translation.addEventListener(
    'mouseover',
    point('target', () => parts),
  );
  for (const line of [original, translation])
    line.addEventListener('mouseleave', () => {
      pointed = null;
      paint();
    });
  const wordAt = (event: Event) => {
    const index = spans.findIndex(({ element }) => element === event.target);
    return index < 0 ? null : index;
  };
  const open = ([first, last]: [number, number]) => {
    const [from, to] = [spans[first]!, spans[last]!];
    const [a, b, frame] = [from.element, to.element, box].map((e) => e.getBoundingClientRect());
    words?.onChoose({
      text: shown.original.slice(from.start, to.end),
      rect: {
        left: Math.min(a!.left, b!.left),
        right: Math.max(a!.right, b!.right),
        top: frame!.top,
        bottom: frame!.bottom,
      },
    });
  };
  // Only the reader's own input counts: a page script can fake these events (isTrusted false),
  // and each choice is a request to the reader's engine.
  original.addEventListener('mousedown', (event) => {
    if (!event.isTrusted || event.button !== 0 || event.ctrlKey) return;
    anchor = wordAt(event);
    if (anchor !== null) choose([anchor, anchor]);
  });
  original.addEventListener('mouseover', (event) => {
    const index = wordAt(event);
    if (event.isTrusted && anchor !== null && index !== null)
      choose([Math.min(anchor, index), Math.max(anchor, index)]);
  });
  doc.addEventListener(
    'mouseup',
    (event) => {
      if (!event.isTrusted || anchor === null) return;
      anchor = null;
      if (chosen) open(chosen);
    },
    { capture: true, signal },
  );
  box.addEventListener('contextmenu', (event) => {
    // On a word: what it means. Elsewhere: the browser's menu. Never the player's.
    event.stopPropagation();
    const index = wordAt(event);
    if (!event.isTrusted || index === null || !words) return;
    event.preventDefault();
    anchor = null;
    choose([index, index]);
    open([index, index]);
  });

  return {
    show(first, second, links = NO_LINKS) {
      if (shown.original !== first) {
        shown.original = first;
        chosen = null;
        anchor = null;
        matched = '';
        pointed = null;
        const places = words ? wordSpans(first, words.lang) : [];
        spans = draw(original, first, places, 'word');
      }
      if (shown.translation !== second || shown.links !== links) {
        shown.translation = second;
        shown.links = links;
        drawTranslation();
      }
    },
    match(text) {
      if (!chosen || matched === text) return;
      matched = text;
      drawTranslation();
    },
    clearChoice: () => choose(null),
    note(text) {
      note.textContent = text;
      reveal(note, text);
    },
    setLearning: (on) => box.classList.toggle('learning', on),
    setFont(name) {
      const { family, weight, translationWeight } = SUBTITLE_FONTS[name];
      box.style.fontFamily = family;
      box.style.fontWeight = String(weight);
      translation.style.fontWeight = String(translationWeight);
    },
    refresh() {
      if (!host.isConnected) player.append(host);
      box.classList.toggle('raised', !player.classList.contains('ytp-autohide'));
      host.hidden = player.classList.contains('ad-showing');
      host.style.display = host.hidden ? 'none' : '';
    },
    remove() {
      stopped.abort();
      host.remove();
      native.remove();
    },
  };
}

const NO_LINKS: readonly WordLink[] = [];
