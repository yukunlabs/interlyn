/**
 * Runtime guards: every receiver checks what it receives. Content scripts live in pages we do
 * not control, so the background treats their messages as untrusted input, with size limits so a
 * hostile page cannot make it do unbounded work.
 */

import { isPairs } from '../../core/prompt/links';
import { canonicalLanguage, isTargetLanguage } from '../../core/languages';
import { LIMITS, WIRE_PLACEHOLDER_ID } from './limits';
import { isPdfPageNumber } from './pdf';
import type { LookupDraft } from '../../core/prompt/lookup';
import { isSettingsPatch } from '../settings';
import { SCALE_RANGE, THEME_COLORS, type PageTheme } from '../inline-style';
import {
  STYLES,
  type Placeholders,
  type SegmentErrorCode,
  type SegmentPayload,
  type SegmentResult,
  type Style,
} from '../types';
import type {
  B2C,
  C2B,
  ContentRequest,
  DocPayload,
  HoverPoint,
  PageMode,
  ScrollAnchor,
  SelectionAsk,
  SelectionReply,
  UiRequest,
  VideoDown,
  VideoUp,
  WorkerInfo,
} from './types';

export { LIMITS } from './limits';

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function isBoundedString(value: unknown, max: number, min = 1): value is string {
  return typeof value === 'string' && value.length >= min && value.length <= max;
}

const isId = (value: unknown): value is string => isBoundedString(value, LIMITS.idLength);
const isStyle = (value: unknown): value is Style => (STYLES as readonly unknown[]).includes(value);

function isWorkerInfo(value: unknown): value is WorkerInfo {
  return (
    isRecord(value) && typeof value.instanceId === 'string' && typeof value.startedAt === 'number'
  );
}

function isPlaceholders(value: unknown): value is Placeholders {
  if (!isRecord(value)) return false;
  const entries = Object.entries(value);
  if (entries.length > LIMITS.placeholdersPerSegment) return false;
  return entries.every(
    ([id, info]) =>
      WIRE_PLACEHOLDER_ID.test(id) &&
      isRecord(info) &&
      (info.kind === 'pair' || info.kind === 'void') &&
      info.kind === (id.startsWith('g') ? 'pair' : 'void') &&
      isBoundedString(info.tagName, LIMITS.tagNameLength),
  );
}

export function isSegmentPayload(value: unknown): value is SegmentPayload {
  return (
    isRecord(value) &&
    isId(value.id) &&
    (value.kind === 'block' || value.kind === 'short') &&
    isBoundedString(value.source, LIMITS.sourceLength) &&
    isPlaceholders(value.placeholders)
  );
}

function isDocPayload(value: unknown): value is DocPayload {
  return (
    isRecord(value) &&
    isBoundedString(value.url, LIMITS.urlLength) &&
    isBoundedString(value.title, LIMITS.titleLength, 0) &&
    Array.isArray(value.outline) &&
    value.outline.length <= LIMITS.outlineItems &&
    value.outline.every((item) => isBoundedString(item, LIMITS.outlineItemLength)) &&
    isBoundedString(value.mainText, LIMITS.mainTextLength, 0) &&
    // '' = the language could not be told (no <html lang>, too little text).
    isBoundedString(value.lang, LIMITS.langLength, 0) &&
    (value.lang === '' || canonicalLanguage(value.lang) !== '')
  );
}

const isRatio = (value: unknown) =>
  typeof value === 'number' && Number.isFinite(value) && value >= 0 && value <= 1;

function isScrollAnchor(value: unknown): value is ScrollAnchor {
  return (
    isRecord(value) &&
    Array.isArray(value.ids) &&
    value.ids.length <= LIMITS.anchorIds &&
    value.ids.every(isId) &&
    (value.fallbackIds === undefined ||
      (Array.isArray(value.fallbackIds) &&
        value.fallbackIds.length === value.ids.length &&
        value.fallbackIds.every((id) => id === null || isId(id)))) &&
    isRatio(value.offset) &&
    isRatio(value.ratio) &&
    (value.inner === undefined || typeof value.inner === 'boolean')
  );
}

function isHoverPoint(value: unknown): value is HoverPoint | null {
  if (value === null) return true;
  return (
    isRecord(value) &&
    isId(value.segmentId) &&
    (value.fallbackId === undefined || isId(value.fallbackId)) &&
    Array.isArray(value.lengths) &&
    value.lengths.length <= 500 &&
    value.lengths.every(
      (n) => Number.isInteger(n) && (n as number) >= 0 && (n as number) <= 100_000,
    ) &&
    (value.sentence === null ||
      (Number.isInteger(value.sentence) &&
        (value.sentence as number) >= 0 &&
        (value.sentence as number) < value.lengths.length))
  );
}

function isTheme(value: unknown): value is PageTheme {
  return (
    isRecord(value) &&
    (value.learning === 'off' || value.learning === 'blur' || value.learning === 'hide') &&
    typeof value.color === 'string' &&
    Object.hasOwn(THEME_COLORS, value.color) &&
    typeof value.scale === 'number' &&
    value.scale >= SCALE_RANGE.min &&
    value.scale <= SCALE_RANGE.max
  );
}

const isPageMode = (value: unknown): value is PageMode =>
  value === 'inline' || value === 'replace' || value === 'source';

export function isC2B(value: unknown): value is C2B {
  if (!isRecord(value)) return false;
  switch (value.type) {
    case 'ping':
      return isId(value.nonce);
    case 'job/start':
      return (
        isId(value.jobId) &&
        (value.mode === 'inline' || value.mode === 'split') &&
        isStyle(value.style) &&
        isDocPayload(value.doc)
      );
    case 'segments/request':
      return (
        isId(value.jobId) &&
        (value.priority === 'viewport' || value.priority === 'background') &&
        Array.isArray(value.segments) &&
        value.segments.length > 0 &&
        value.segments.length <= LIMITS.segmentsPerRequest &&
        value.segments.every(isSegmentPayload)
      );
    case 'job/stop':
      return isId(value.jobId);
    case 'split/scroll':
      return isScrollAnchor(value.anchor);
    case 'split/hover':
      return isHoverPoint(value.point);
    case 'split/pdf-page':
      return isPdfPageNumber(value.page);
    case 'page/failed':
      return value.reason === 'dom_conflict';
    case 'page/skipped':
      return isBoundedString(value.lang, LIMITS.langLength);
    case 'page/empty':
      return typeof value.empty === 'boolean';

    default:
      return false;
  }
}

const SEGMENT_ERRORS: ReadonlySet<string> = new Set<SegmentErrorCode>([
  'invalid_output',
  'missing_segment',
  'engine_error',
  'stopped',
  'aborted',
  'job_not_found',
]);

function isSegmentResult(value: unknown): value is SegmentResult {
  return (
    isRecord(value) &&
    isId(value.id) &&
    typeof value.translated === 'string' &&
    (value.origin === 'llm' || value.origin === 'cache' || value.origin === 'mock')
  );
}

export function isB2C(value: unknown): value is B2C {
  if (!isRecord(value)) return false;
  switch (value.type) {
    case 'pong':
      return isId(value.nonce) && isWorkerInfo(value.worker);
    case 'page/start':
      return (
        isPageMode(value.mode) &&
        isStyle(value.style) &&
        isTheme(value.theme) &&
        isTargetLanguage(value.targetLang)
      );
    case 'page/theme':
      return isTheme(value.theme);
    case 'page/restore':
    case 'page/check':
      return true;
    case 'segment/result':
      return isId(value.jobId) && isSegmentResult(value.result);
    case 'segment/error':
      return (
        isId(value.jobId) &&
        isId(value.id) &&
        typeof value.error === 'string' &&
        SEGMENT_ERRORS.has(value.error)
      );
    case 'split/scroll':
      return isScrollAnchor(value.anchor);
    case 'split/hover':
      return isHoverPoint(value.point);
    case 'split/pdf-page':
      return isPdfPageNumber(value.page);
    case 'selection/show':
      return isBoundedString(value.text, LIMITS.selectionLength, 0);

    default:
      return false;
  }
}

export function isVideoUp(value: unknown): value is VideoUp {
  if (isRecord(value) && value.type === 'links/request')
    return (
      isBoundedString(value.jobId, LIMITS.idLength) &&
      Array.isArray(value.lines) &&
      value.lines.length <= LIMITS.linkedPerRequest &&
      value.lines.every(
        (line) =>
          isRecord(line) &&
          isBoundedString(line.id, LIMITS.idLength) &&
          isBoundedString(line.source, LIMITS.linkedLength) &&
          isBoundedString(line.translation, LIMITS.linkedLength),
      )
    );
  return (
    isC2B(value) &&
    (value.type === 'job/start' || value.type === 'segments/request' || value.type === 'job/stop')
  );
}

export function isVideoDown(value: unknown): value is VideoDown {
  if (isRecord(value) && value.type === 'video/stopped')
    return isBoundedString(value.message, LIMITS.messageLength);
  if (isRecord(value) && value.type === 'links/result')
    return (
      isBoundedString(value.jobId, LIMITS.idLength) &&
      isBoundedString(value.id, LIMITS.idLength) &&
      isPairs(value.pairs)
    );
  return isB2C(value) && (value.type === 'segment/result' || value.type === 'segment/error');
}

export function isContentRequest(value: unknown): value is ContentRequest {
  if (!isRecord(value)) return false;
  switch (value.type) {
    case 'glossary/add':
      return (
        isBoundedString(value.source, LIMITS.termLength) &&
        isBoundedString(value.target, LIMITS.termLength) &&
        (value.scope === 'global' || value.scope === 'site')
      );
    case 'selection/config':
    case 'video/attach':
      return true;
    case 'video/config':
      return value.on === undefined || typeof value.on === 'boolean';
    case 'vocab/add':
      // The entry's fields are re-validated with the lookup schema in the background.
      return (
        isRecord(value.entry) &&
        isBoundedString(value.entry.headword, LIMITS.termLength) &&
        isBoundedString(value.sentence, LIMITS.selectionContextLength, 0) &&
        (value.at === undefined || (Number.isSafeInteger(value.at) && (value.at as number) >= 0))
      );
    default:
      return false;
  }
}

const isTabId = (value: unknown) => Number.isInteger(value) && (value as number) >= 0;

export function isUiRequest(value: unknown): value is UiRequest {
  if (!isRecord(value)) return false;
  switch (value.type) {
    case 'settings/learning-mode':
      return value.enabled === undefined || typeof value.enabled === 'boolean';
    case 'settings/update': {
      const change = value.change;
      if (!isRecord(change)) return false;
      switch (change.kind) {
        case 'edit':
          return isSettingsPatch(change.patch);
        case 'restore':
          return (
            isSettingsPatch(change.patch) &&
            change.patch.openai?.apiKey === undefined &&
            change.patch.anthropic?.apiKey === undefined
          );
        case 'remove-site':
          return (
            (change.list === 'always' || change.list === 'never') &&
            isBoundedString(change.host, 253, 0)
          );
        case 'default-chatgpt-model':
          return isBoundedString(change.model, 200);
        default:
          return false;
      }
    }
    case 'worker/status':
    case 'pdf/source-url':
    case 'engine/test':
    case 'engine/models':
    case 'chatgpt/status':
    case 'chatgpt/sign-out':
      return true;
    case 'chatgpt/sign-in':
      return value.consent === undefined || typeof value.consent === 'boolean';
    case 'tab/state':
    case 'tab/toggle':
    case 'split/toggle':
    case 'usage/summary':
      return isTabId(value.tabId);
    case 'glossary/changed':
      return true;
    case 'site/set-rule':
      return (
        isTabId(value.tabId) &&
        (value.rule === 'always' || value.rule === 'never' || value.rule === 'none')
      );
    default:
      return false;
  }
}

export function isSelectionAsk(value: unknown): value is SelectionAsk {
  return (
    isRecord(value) &&
    (value.type === 'lookup' || value.type === 'translate') &&
    isBoundedString(value.text, LIMITS.selectionLength) &&
    isBoundedString(value.context, LIMITS.selectionContextLength, 0) &&
    isOptionalString(value.translation, LIMITS.selectionContextLength)
  );
}

const isOptionalString = (value: unknown, max: number) =>
  value === undefined || isBoundedString(value, max, 0);

function isDraft(value: unknown): value is LookupDraft {
  if (!isRecord(value) || !isRecord(value.phonetic)) return false;
  const { senses, examples } = value;
  return (
    isOptionalString(value.headword, 80) &&
    isOptionalString(value.match, 80) &&
    isOptionalString(value.inContext, 400) &&
    isOptionalString(value.phonetic.uk, 80) &&
    isOptionalString(value.phonetic.us, 80) &&
    Array.isArray(senses) &&
    senses.length <= 6 &&
    senses.every(
      (s) =>
        isRecord(s) &&
        isBoundedString(s.pos, 20, 0) &&
        Array.isArray(s.meanings) &&
        s.meanings.length <= 6 &&
        s.meanings.every((m) => isBoundedString(m, 80)) &&
        (s.key === undefined ||
          (Array.isArray(s.key) &&
            s.key.length <= 6 &&
            s.key.every((i) => Number.isInteger(i) && (i as number) >= 0 && (i as number) < 6))),
    ) &&
    Array.isArray(examples) &&
    examples.length <= 3 &&
    examples.every((e) => isRecord(e) && isBoundedString(e.en, 300) && isBoundedString(e.zh, 300))
  );
}

export function isSelectionReply(value: unknown): value is SelectionReply {
  if (!isRecord(value)) return false;
  switch (value.type) {
    case 'draft':
      return isDraft(value.draft);
    case 'entry':
      return (
        isDraft(value.entry) &&
        typeof value.entry.headword === 'string' &&
        typeof value.entry.inContext === 'string' &&
        typeof value.saved === 'boolean'
      );
    case 'partial':
    case 'translated':
      return isBoundedString(value.text, LIMITS.selectionAnswerLength, 0);
    case 'error':
      return isBoundedString(value.message, LIMITS.messageLength);
    default:
      return false;
  }
}
