import { escapeText, parseTranslation, serializeOutput, toPlainText } from '../core/serializer';
import { isSegmentPayload } from '../shared/messages/guards';
import { LIMITS } from '../shared/messages/limits';
import type { B2C, C2B } from '../shared/messages/types';
import type { SegmentPayload, SegmentResult, SegmentWarning } from '../shared/types';
import { randomId } from '../shared/random-id';
import { splitSegment, type SegmentPiece } from './segment-parts';

type SegmentReply = Extract<B2C, { type: 'segment/result' | 'segment/error' }>;
type Request = Extract<C2B, { type: 'segments/request' }>;
type Part = Exclude<SegmentPiece, string> & { wireId?: string; translation?: string };

interface Paragraph {
  original: SegmentPayload;
  pieces: Array<string | Part>;
  remaining: number;
  origin: SegmentResult['origin'];
  warnings: Set<SegmentWarning>;
}

export function createSegmentTransport(
  sendWire: (message: C2B) => void,
  deliver: (message: SegmentReply) => void,
) {
  let jobId: string | undefined;
  const direct = new Set<string>();
  const pending = new Map<string, Paragraph>();
  const byWireId = new Map<string, { paragraph: Paragraph; part: Part }>();
  // Posting to a disconnected Port may synchronously call session.resume() before the post.
  const posting = new Set<string>();

  function reset(nextJob?: string) {
    jobId = nextJob;
    direct.clear();
    pending.clear();
    byWireId.clear();
  }

  function forget(paragraph: Paragraph) {
    pending.delete(paragraph.original.id);
    for (const piece of paragraph.pieces) {
      if (typeof piece !== 'string' && piece.wireId) byWireId.delete(piece.wireId);
    }
  }

  function request(message: Request) {
    const wire: SegmentPayload[] = [];
    for (const segment of message.segments) {
      const paragraphId = segment.id;
      if (posting.has(paragraphId)) continue;
      let paragraph = pending.get(paragraphId);
      if (paragraph && paragraph.original.source !== segment.source) {
        forget(paragraph);
        paragraph = undefined;
      }
      if (!paragraph) {
        if (isSegmentPayload(segment)) {
          direct.add(paragraphId);
          wire.push(segment);
          continue;
        }
        direct.delete(paragraphId);
        const pieces = splitSegment(segment);
        const remaining = pieces?.filter((piece) => typeof piece !== 'string').length ?? 0;
        if (!pieces || !remaining) {
          deliver({
            type: 'segment/error',
            jobId: message.jobId,
            id: paragraphId,
            error: 'invalid_output',
          });
          continue;
        }
        paragraph = { original: segment, pieces, remaining, origin: 'cache', warnings: new Set() };
        pending.set(paragraphId, paragraph);
      }
      for (const part of paragraph.pieces) {
        if (typeof part === 'string' || part.translation !== undefined || part.wireId) continue;
        const id = randomId();
        part.wireId = id;
        byWireId.set(id, { paragraph, part });
        wire.push({ id, kind: segment.kind, source: part.source, placeholders: part.placeholders });
      }
    }

    if (!wire.length) return;
    for (const segment of wire) posting.add(segment.id);
    try {
      if (
        wire.length === message.segments.length &&
        wire.length <= LIMITS.segmentsPerRequest &&
        wire.every((segment, i) => segment === message.segments[i])
      ) {
        sendWire(message);
        return;
      }
      let batch: SegmentPayload[] = [];
      let chars = 0;
      for (const segment of wire) {
        if (
          batch.length &&
          (batch.length >= LIMITS.segmentsPerRequest ||
            chars + segment.source.length > LIMITS.sourceLength)
        ) {
          sendWire({ ...message, segments: batch });
          batch = [];
          chars = 0;
        }
        batch.push(segment);
        chars += segment.source.length;
      }
      if (batch.length) sendWire({ ...message, segments: batch });
    } finally {
      for (const segment of wire) posting.delete(segment.id);
    }
  }

  function send(message: C2B) {
    if (message.type === 'job/start') {
      if (jobId !== message.jobId) reset(message.jobId);
      else {
        // Retain completed pieces across a reconnect and give unanswered ones new IDs on retry.
        for (const [id, { part }] of byWireId) {
          if (posting.has(id)) continue;
          byWireId.delete(id);
          delete part.wireId;
        }
      }
    } else if (message.type === 'job/stop' && message.jobId === jobId) {
      reset();
    } else if (message.type === 'segments/request') {
      if (message.jobId === jobId) request(message);
      return;
    }
    sendWire(message);
  }

  function receive(message: SegmentReply) {
    if (message.jobId !== jobId) return;
    const id = message.type === 'segment/result' ? message.result.id : message.id;
    const match = byWireId.get(id);
    if (!match) {
      if (direct.delete(id)) deliver(message);
      return;
    }
    const { paragraph, part } = match;
    const originalId = paragraph.original.id;
    if (message.type === 'segment/error') {
      forget(paragraph);
      deliver({ ...message, id: originalId });
      return;
    }
    const result = message.result;
    const parsed = parseTranslation(result.translated, part.placeholders);
    // A piece that lost its formatting costs the paragraph its formatting, not its translation.
    const plain = result.warnings?.includes('plain_text_fallback');
    if (!parsed.ok && !plain) {
      forget(paragraph);
      deliver({
        type: 'segment/error',
        jobId: message.jobId,
        id: originalId,
        error: 'invalid_output',
      });
      return;
    }
    byWireId.delete(id);
    part.translation = parsed.ok
      ? serializeOutput(parsed.nodes)
      : escapeText(toPlainText(result.translated));
    if (result.origin === 'llm' || paragraph.origin === 'cache') paragraph.origin = result.origin;
    if (Array.isArray(result.warnings)) {
      for (const warning of result.warnings) paragraph.warnings.add(warning);
    }
    if (--paragraph.remaining) return;
    forget(paragraph);
    deliver({
      type: 'segment/result',
      jobId: message.jobId,
      result: {
        id: originalId,
        translated: paragraph.pieces
          .map((piece) => (typeof piece === 'string' ? piece : piece.translation))
          .join(''),
        origin: paragraph.origin,
        ...(paragraph.warnings.size ? { warnings: [...paragraph.warnings] } : {}),
      },
    });
  }
  return { send, receive };
}
