/** Messages exchanged by the service worker, content scripts and extension pages. */

import type { LinkLine } from '../../core/prompt/links';
import type { LookupDraft, LookupEntry } from '../../core/prompt/lookup';
import type { WordPair } from '../../core/word-links';
import type { BackupSettingsPatch, SettingsPatch } from '../settings';
import type { PageTheme } from '../inline-style';
import type { SubtitleFont } from '../subtitle-fonts';
import type {
  DocPayload,
  EngineChoice,
  HoverPoint,
  PageMode,
  ScrollAnchor,
  SegmentErrorCode,
  SegmentPayload,
  SegmentResult,
  Style,
} from '../types';

export type { DocPayload, HoverPoint, PageMode, ScrollAnchor } from '../types';

// ─── Shared payloads ────────────────────────────────────────────────────────

/** Identifies one service-worker lifetime; a new id means the worker was restarted. */
export interface WorkerInfo {
  instanceId: string;
  /** epoch ms */
  startedAt: number;
}

// ─── content ⇄ background (Port) ────────────────────────────────────────────

/** content → background */
export type C2B =
  | { type: 'ping'; nonce: string }
  /** A translation job for this tab begins (or resumes after a service-worker restart). */
  | { type: 'job/start'; jobId: string; mode: 'inline' | 'split'; style: Style; doc: DocPayload }
  | {
      type: 'segments/request';
      jobId: string;
      segments: SegmentPayload[];
      priority: 'viewport' | 'background';
    }
  | { type: 'job/stop'; jobId: string }
  /** Split view: the reader scrolled this tab (relayed to the other tab). */
  | { type: 'split/scroll'; anchor: ScrollAnchor }
  /** Split view: the pointer is over this sentence, or left all text (null). */
  | { type: 'split/hover'; point: HoverPoint | null }
  | { type: 'split/pdf-page'; page: number }
  /** The page fought our text replacement and was restored. */
  | { type: 'page/failed'; reason: 'dom_conflict' }
  /** The page is already in the target language: nothing to translate. */
  | { type: 'page/skipped'; lang: string }
  /** No text was found to translate (`empty`), or some arrived after all. */
  | { type: 'page/empty'; empty: boolean };

/** background → content */
export type B2C =
  | { type: 'pong'; nonce: string; worker: WorkerInfo }
  /** User asked to translate this page (popup, shortcut or context menu). */
  | { type: 'page/start'; mode: PageMode; style: Style; theme: PageTheme; targetLang: string }
  /** Is the page's script still there? It answers by opening its Port again. */
  | { type: 'page/check' }
  /** The user changed how translations look (style settings, learning mode). */
  | { type: 'page/theme'; theme: PageTheme }
  /** User asked to restore the original page. */
  | { type: 'page/restore' }
  | { type: 'segment/result'; jobId: string; result: SegmentResult }
  | { type: 'segment/error'; jobId: string; id: string; error: SegmentErrorCode }
  /** Split view: follow the other tab's scroll position. */
  | { type: 'split/scroll'; anchor: ScrollAnchor }
  /** Split view: highlight what the pointer is over in the other tab. */
  | { type: 'split/hover'; point: HoverPoint | null }
  | { type: 'split/pdf-page'; page: number }
  /** Context menu / shortcut: translate the current selection (`text`: the browser's copy of it). */
  | { type: 'selection/show'; text: string };

/** site rules. */
export type SiteRule = 'always' | 'never' | 'none';

// ─── popup / options → background (one-shot) ───────────────────────────────

export interface WorkerStatus {
  worker: WorkerInfo;
  /** Number of tabs whose content script currently holds an open Port. */
  connectedTabs: number;
}

export type TabConnectResult =
  | { ok: true; alreadyConnected: boolean }
  | { ok: false; reason: 'inject_failed' | 'timeout'; message: string };

export type TabToggleResult =
  | { ok: true; translating: boolean }
  | {
      ok: false;
      reason: 'inject_failed' | 'timeout' | 'not_configured' | 'excluded';
      message: string;
    };

/** Engine summary without secrets (popup). */
export interface EngineSummary {
  engine: EngineChoice;
  model: string;
  configured: boolean;
  problem: string | null;
}

export type SplitToggleResult =
  | { ok: true; split: boolean }
  | {
      ok: false;
      reason:
        'inject_failed' | 'timeout' | 'not_configured' | 'need_permission' | 'unsupported_page';
      message: string;
    };

export type EngineTestResult =
  { ok: true; sample: string; ms: number } | { ok: false; message: string };

export type SettingsChange =
  | { kind: 'edit'; patch: SettingsPatch }
  | { kind: 'restore'; patch: BackupSettingsPatch }
  | { kind: 'remove-site'; list: 'always' | 'never'; host: string }
  | { kind: 'default-chatgpt-model'; model: string };

/** Request type → { request, response }. Add new UI requests here. */
export interface UiRpc {
  /** Options-page writes return only an acknowledgement. */
  'settings/update': {
    request: { type: 'settings/update'; change: SettingsChange };
    response: { ok: true };
  };
  /** The popup reads or sets this one preference. */
  'settings/learning-mode': {
    request: { type: 'settings/learning-mode'; enabled?: boolean };
    response: boolean;
  };
  'pdf/source-url': { request: { type: 'pdf/source-url' }; response: string | null };
  'worker/status': { request: { type: 'worker/status' }; response: WorkerStatus };
  'tab/state': {
    request: { type: 'tab/state'; tabId: number };
    /** `error`: why the last job in this tab stopped (shown in the popup), if it did. */
    response: {
      translating: boolean;
      /** The tab is one side of a split view. */
      split: boolean;
      /** The page's hostname ('' for non-web pages) and its rule. */
      host: string;
      siteRule: SiteRule;
      error: string | null;
      /** Why nothing is translated although nothing went wrong, e.g. a page without text. */
      note: string | null;
      engine: EngineSummary;
    };
  };
  /** Enter the split view for the tab, or leave it (host permission must be granted first). */
  'split/toggle': { request: { type: 'split/toggle'; tabId: number }; response: SplitToggleResult };
  /** Tokens used: this page (all time) and today for the selected engine, and the daily limit. */
  'usage/summary': {
    request: { type: 'usage/summary'; tabId: number };
    response: { page: number; today: number; limit: number };
  };
  /** The user glossary changed: retranslate open pages (only affected segments miss the cache). */
  'glossary/changed': { request: { type: 'glossary/changed' }; response: { ok: true } };
  /** Per-site translation rule (for "always", host permission must be granted first). */
  'site/set-rule': {
    request: { type: 'site/set-rule'; tabId: number; rule: SiteRule };
    /** `message`: the rule is saved, but translating this page now did not work. */
    response: { ok: true; translating: boolean; message?: string } | { ok: false; message: string };
  };
  /** Translate the tab, or restore it if it is already translated. */
  'tab/toggle': { request: { type: 'tab/toggle'; tabId: number }; response: TabToggleResult };
  /** Translate one short sample with the saved settings. */
  'engine/test': { request: { type: 'engine/test' }; response: EngineTestResult };
  /** Model ids available with the saved settings. */
  'engine/models': {
    request: { type: 'engine/models' };
    response: { ok: true; models: string[] } | { ok: false; message: string };
  };
  /** Sign in with ChatGPT: opens the authorization tab (host permissions must be granted first). */
  'chatgpt/sign-in': {
    request: { type: 'chatgpt/sign-in'; consent?: boolean };
    response: { ok: true } | { ok: false; message: string };
  };
  'chatgpt/status': { request: { type: 'chatgpt/status' }; response: ChatGptStatus };
  'chatgpt/sign-out': { request: { type: 'chatgpt/sign-out' }; response: { ok: true } };
}

/** Sign-in state for the options page (never contains tokens). */
export type ChatGptStatus =
  | { state: 'signed-out'; problem?: string }
  | { state: 'pending' }
  | { state: 'signed-in'; email?: string; planUsage: boolean };

export type UiRequestType = keyof UiRpc;
export type UiRequest = UiRpc[UiRequestType]['request'];
export type UiResponse<T extends UiRequestType> = UiRpc[T]['response'];

// ─── content script → background (one-shot) ──────────────────────────────────

/**
 * Requests from content scripts that need no Port: selection translation,
 * dictionary lookups, term and vocabulary saves. One-shot `runtime.sendMessage`, so the small
 * selection-only script (on every page, when enabled) and the page-translation script can both
 * use them without sharing a connection.
 */
export interface ContentRpc {
  /** Term correction; the tab's translation updates. */
  'glossary/add': {
    request: { type: 'glossary/add'; source: string; target: string; scope: 'global' | 'site' };
    response: { ok: boolean; message: string };
  };
  /** The translation's language (settings), asked once per page; no secrets in the answer. */
  'selection/config': {
    request: { type: 'selection/config' };
    response: { targetLang: string };
  };
  /** Subtitles on YouTube: reads the preferences, or turns the subtitles on or off first. */
  'video/config': {
    request: { type: 'video/config'; on?: boolean };
    response: VideoConfig;
  };
  /** Adds the script that reads captions from the page's own player. */
  'video/attach': { request: { type: 'video/attach' }; response: { ok: boolean } };
  /** Vocabulary book: a looked-up word with the sentence it was met in. */
  'vocab/add': {
    /** `at`: seconds into the video where it is said. */
    request: { type: 'vocab/add'; entry: LookupEntry; sentence: string; at?: number };
    response: { ok: boolean; message: string };
  };
}

// ─── content → background: one selection, streamed (Port per request) ──────────

/**
 * A selection the reader asked about. The answer streams back over a short-lived
 * Port so the bubble fills in while the model writes; closing the bubble disconnects the Port,
 * which cancels the model call.
 */
export type SelectionAsk =
  /** `translation`: of the subtitle the word is in; the answer says which part is the word. */
  | { type: 'lookup'; text: string; context: string; translation?: string }
  | { type: 'translate'; text: string; context: string };

export type SelectionReply =
  | { type: 'draft'; draft: LookupDraft }
  /** `saved`: the word book already has it. */
  | { type: 'entry'; entry: LookupEntry; saved: boolean }
  | { type: 'partial'; text: string }
  | { type: 'translated'; text: string }
  | { type: 'error'; message: string };

/** What the reader chose for subtitles. */
export interface VideoConfig {
  /** Interlyn has a button in the player at all. */
  button: boolean;
  on: boolean;
  targetLang: string;
  learning: boolean;
  font: SubtitleFont;
}

// ─── content ⇄ background: a video's captions (its own Port, beside the page's) ────────

/** The tab's video has a translation job of its own; the page's job is not touched. */
export type VideoUp =
  | Extract<C2B, { type: 'job/start' } | { type: 'segments/request' } | { type: 'job/stop' }>
  /** Which words became which: for the highlight under the pointer. */
  | { type: 'links/request'; jobId: string; lines: LinkLine[] };
export type VideoDown =
  | Extract<B2C, { type: 'segment/result' } | { type: 'segment/error' }>
  | { type: 'links/result'; jobId: string; id: string; pairs: WordPair[] }
  /** The job ended on an error the reader has to know about. */
  | { type: 'video/stopped'; message: string };

export type ContentRequestType = keyof ContentRpc;
export type ContentRequest = ContentRpc[ContentRequestType]['request'];
