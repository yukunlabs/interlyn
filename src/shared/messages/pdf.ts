import type { B2C, C2B } from './types';

/** The visible PDF tab opens the reader Port. Only the service worker opens the parser Port. */
export const PDF_READER_PORT = 'interlyn/pdf-reader';
export const PDF_PARSER_PORT = 'interlyn/pdf-parser';
export const PDF_SOURCE_CONNECT = 'interlyn/pdf-source-connect';
export function isPdfSourceConnect(
  value: unknown,
): value is { type: typeof PDF_SOURCE_CONNECT; targetLang: string } {
  return (
    typeof value === 'object' &&
    value !== null &&
    'type' in value &&
    value.type === PDF_SOURCE_CONNECT &&
    'targetLang' in value &&
    typeof value.targetLang === 'string' &&
    value.targetLang.length > 0 &&
    value.targetLang.length <= 40
  );
}

/** A private MessageChannel connects the PDF tab and its original-layout extension frame. */
export type PdfSourceCommand = Extract<B2C, { type: 'split/hover' | 'split/pdf-page' }>;
export type PdfSourceEvent =
  Extract<C2B, { type: 'split/hover' }> | { type: 'pdf/source-ready' | 'pdf/source-error' };

export type PdfOpen = { type: 'pdf/open'; url: string };
export type PdfUpdate =
  | { type: 'pdf/page'; number: number; paragraphs: string[] }
  | { type: 'pdf/done' }
  | { type: 'pdf/error'; reason: 'password' | 'unreadable' };

export const isPdfPageNumber = (value: unknown): value is number =>
  typeof value === 'number' && Number.isSafeInteger(value) && value > 0;

export function isPdfOpen(value: unknown): value is PdfOpen {
  return (
    typeof value === 'object' &&
    value !== null &&
    'type' in value &&
    value.type === 'pdf/open' &&
    'url' in value &&
    typeof value.url === 'string' &&
    /^https?:\/\//.test(value.url)
  );
}

export function isPdfUpdate(value: unknown): value is PdfUpdate {
  if (typeof value !== 'object' || value === null || !('type' in value)) return false;
  switch (value.type) {
    case 'pdf/done':
      return true;
    case 'pdf/error':
      return 'reason' in value && (value.reason === 'password' || value.reason === 'unreadable');
    case 'pdf/page':
      return (
        'number' in value &&
        isPdfPageNumber(value.number) &&
        'paragraphs' in value &&
        Array.isArray(value.paragraphs) &&
        value.paragraphs.every((text: unknown) => typeof text === 'string')
      );
    default:
      return false;
  }
}
