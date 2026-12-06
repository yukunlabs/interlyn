import type { Logger } from '../shared/log';
import type { B2C, C2B } from '../shared/messages/types';
import type { HoverPoint, PageMode, Style } from '../shared/types';

/** A reading surface owns the resources it opens. The controller consumes only the capabilities below. */
export interface TranslationServices {
  log: Logger;
  send: (message: C2B) => void;
}

export interface SessionLanguages {
  /** The page's detected language ('' or 'und' when unknown). */
  source: string;
  /** The translation's language. */
  target: string;
}

export interface TranslationSession {
  start(mode: PageMode, style: Style, languages?: SessionLanguages): void;
  /** Restores the page. `notify: false` skips telling the background (e.g. on invalidation). */
  stop(options?: { notify?: boolean }): void;
  handle(message: Extract<B2C, { type: 'segment/result' | 'segment/error' }>): void;
  /**
   * Call after the Port reconnected (the service worker was restarted and lost its state):
   * re-announces the job and re-requests segments whose results never arrived.
   */
  resume(): void;
  readonly active: boolean;
  readonly mode: PageMode | null;
  readonly languages: SessionLanguages;
}

export type ContentRoot = Document | Element | ShadowRoot;
export type Side = 'source' | 'translation';

export interface ParagraphReference {
  id: string;
  fallbackId?: string;
}

export type ParagraphBox = ParagraphReference & { box: Element };

export interface TextLocations {
  locate(node: Node): { segmentId: string; fallbackId?: string; side: Side } | null;
  textNodes(segmentId: string, side: Side): Text[];
  /** Subscribe to current and future roots for hit testing and highlight painting. */
  observeRoots(
    added: (root: ContentRoot) => void,
    removed: (root: ContentRoot) => void,
  ): () => void;
}

interface ReadingSession {
  translation: TranslationSession;
  textLocations?: TextLocations;
  scrollBoxes?: () => ParagraphBox[];
}

/** The content a view can translate. A view may display its own original without a text session. */
export interface PageText {
  /** Resolves with the source language when text becomes available, or null for an empty view. */
  language: Promise<string | null>;
  createSession(services: TranslationServices): ReadingSession;
}

export interface PageView {
  text?: PageText;
  /** The view can materialize or scroll to a remote target before painting its sentence. */
  followHover?(point: HoverPoint | null, paint: () => void): void;
  revealRange?: (range: Range) => void;
  goToPage?(page: number): void;
  close?(restore: boolean): void;
}

export interface PageOpenOptions {
  mode: PageMode;
  targetLang: string;
  signal: AbortSignal;
  emitHover: (point: HoverPoint | null) => void;
  showOriginalPage: (page: number) => void;
}

export type PageAdapter = (options: PageOpenOptions) => PageView;
