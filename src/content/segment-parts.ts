import { sentenceSpans } from '../core/sentences';
import { escapeText, parseTranslation, type OutputNode } from '../core/serializer';
import { LIMITS, WIRE_PLACEHOLDER_ID } from '../shared/messages/limits';
import type { Placeholders, SegmentPayload } from '../shared/types';

/** Literal pieces stay in the reader. Only complete, independently translatable pieces travel. */
export type SegmentPiece = string | Pick<SegmentPayload, 'source' | 'placeholders'>;

interface Fragment {
  source: string;
  placeholders: Placeholders;
  count: number;
  hasText: boolean;
}

/** Prefer the last complete sentence, then a word boundary. A single word may itself exceed
 * the limit. In that case cut between Unicode code points and outside the serializer's entities. */
function* textPieces(source: string): Generator<string> {
  const limit = LIMITS.sourceLength;
  const sentences = source.length > limit ? sentenceSpans(source, 'und') : [];
  let sentence = 0;
  for (let start = 0; start < source.length;) {
    let end = Math.min(start + limit, source.length);
    if (end < source.length) {
      let boundary = start;
      while (sentence < sentences.length && sentences[sentence]![1] <= end) {
        boundary = sentences[sentence++]![1];
      }
      if (boundary <= start) {
        for (let i = end - 1; i > start; i--) {
          if (/\s/u.test(source[i]!)) {
            boundary = i + 1;
            break;
          }
        }
      }
      if (boundary > start) end = boundary;
      else {
        const tail = source.slice(end - 4, end); // &amp; is our longest entity
        const amp = tail.lastIndexOf('&');
        if (amp > tail.lastIndexOf(';')) end -= tail.length - amp;
        else if (/[\uD800-\uDBFF]/.test(source[end - 1]!) && /[\uDC00-\uDFFF]/.test(source[end]!))
          end--;
      }
    }
    yield source.slice(start, end);
    start = end;
  }
}

/** Preserve complete inline groups in a request whenever they fit. If a group spans requests,
 * retain its opening and closing tags locally around the translated children. */
export function splitSegment(segment: SegmentPayload): SegmentPiece[] | null {
  const parsed = parseTranslation(segment.source, segment.placeholders);
  if (!parsed.ok) return null;

  function partition(nodes: OutputNode[]): Array<Fragment | string> {
    const pieces: Array<Fragment | string> = [];
    const add = (part: Fragment | string) => {
      const last = pieces.at(-1);
      if (
        last &&
        typeof last !== 'string' &&
        typeof part !== 'string' &&
        last.source.length + part.source.length <= LIMITS.sourceLength &&
        last.count + part.count <= LIMITS.placeholdersPerSegment
      ) {
        last.source += part.source;
        Object.assign(last.placeholders, part.placeholders);
        last.count += part.count;
        last.hasText ||= part.hasText;
      } else pieces.push(part);
    };
    for (const node of nodes) {
      if (node.type === 'text') {
        for (const source of textPieces(escapeText(node.text))) {
          add({ source, placeholders: {}, count: 0, hasText: source.trim().length > 0 });
        }
        continue;
      }
      const { id } = node;
      const info = segment.placeholders[id]!;
      // Wire placeholder identifiers permit four digits. Larger local identifiers and long
      // custom-element names can still be reconstructed from the reader's original elements.
      const fitsWire = WIRE_PLACEHOLDER_ID.test(id) && info.tagName.length <= LIMITS.tagNameLength;
      if (node.type === 'void') {
        const source = `<${id}/>`;
        add(fitsWire ? { source, placeholders: { [id]: info }, count: 1, hasText: false } : source);
        continue;
      }
      const open = `<${id}>`;
      const close = `</${id}>`;
      const children = partition(node.children);
      const only = children[0];
      if (
        fitsWire &&
        children.length === 1 &&
        only &&
        typeof only !== 'string' &&
        only.count < LIMITS.placeholdersPerSegment &&
        open.length + only.source.length + close.length <= LIMITS.sourceLength
      ) {
        only.source = open + only.source + close;
        only.placeholders[id] = info;
        only.count++;
        add(only);
      } else {
        add(open);
        children.forEach(add);
        add(close);
      }
    }
    return pieces;
  }

  const parts: SegmentPiece[] = [];
  for (const piece of partition(parsed.nodes)) {
    if (typeof piece === 'string') parts.push(piece);
    else if (!piece.hasText) parts.push(piece.source);
    else {
      const { source, placeholders } = piece;
      // Engines commonly trim a result. Keep the actual whitespace separating two requests.
      const leading = source.length - source.trimStart().length;
      const end = source.trimEnd().length;
      if (leading) parts.push(source.slice(0, leading));
      parts.push({ source: source.slice(leading, end), placeholders });
      if (end < source.length) parts.push(source.slice(end));
    }
  }
  return parts;
}
