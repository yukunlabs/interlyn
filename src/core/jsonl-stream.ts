/**
 * Streaming parser for translation batches: one `{"id": "...", "t": "..."}`
 * per line, emitted as soon as the line is complete — even when a line arrives split across
 * several network chunks. Model output is untrusted: anything else is counted, not thrown.
 */

export interface TranslationLine {
  id: string;
  t: string;
}

export interface JsonlParser {
  /** Feeds a chunk of streamed text; returns the lines completed by it. */
  push(chunk: string): TranslationLine[];
  /** Flushes a final line without a trailing newline. */
  end(): TranslationLine[];
  /** Non-empty lines that were not valid `{id, t}` records (prose, broken JSON, fences…). */
  readonly invalidLines: number;
  /** The line being written: its id and the text of `t` so far, once both have started. */
  pending(): TranslationLine | null;
}

/** Decodes the start of a JSON string body, stopping before an unfinished escape. */
function decodePartialString(body: string): string {
  let out = '';
  for (let i = 0; i < body.length; i++) {
    const c = body[i]!;
    if (c === '"') break;
    if (c !== '\\') {
      out += c;
      continue;
    }
    const next = body[i + 1];
    if (next === undefined) break;
    if (next === 'u') {
      const hex = body.slice(i + 2, i + 6);
      if (!/^[0-9a-fA-F]{4}$/.test(hex)) break;
      out += String.fromCharCode(parseInt(hex, 16));
      i += 5;
      continue;
    }
    const simple: Record<string, string> = { n: '\n', t: '\t', r: '', b: '', f: '' };
    out += simple[next] ?? next;
    i += 1;
  }
  return out;
}

const PENDING_ID = /"id"\s*:\s*"([^"\\]{1,100})"/;
const PENDING_T = /"t"\s*:\s*"/;

function parseLine(raw: string): TranslationLine | 'skip' | 'invalid' {
  const line = raw.trim();
  // Blank lines and markdown fences (```jsonl … ```) carry no data.
  if (line === '' || line.startsWith('```')) return 'skip';
  if (!line.startsWith('{')) return 'invalid';
  try {
    const value: unknown = JSON.parse(line);
    if (
      typeof value === 'object' &&
      value !== null &&
      typeof (value as Record<string, unknown>).id === 'string' &&
      typeof (value as Record<string, unknown>).t === 'string'
    ) {
      const record = value as { id: string; t: string };
      return { id: record.id, t: record.t };
    }
  } catch {
    // fall through
  }
  return 'invalid';
}

export function createJsonlParser(): JsonlParser {
  let buffer = '';
  let invalid = 0;

  const take = (lines: string[]): TranslationLine[] => {
    const out: TranslationLine[] = [];
    for (const raw of lines) {
      const parsed = parseLine(raw);
      if (parsed === 'invalid') invalid += 1;
      else if (parsed !== 'skip') out.push(parsed);
    }
    return out;
  };

  return {
    push(chunk) {
      buffer += chunk;
      const parts = buffer.split('\n');
      buffer = parts.pop() ?? '';
      return take(parts);
    },
    end() {
      const rest = buffer;
      buffer = '';
      return take([rest]);
    },
    get invalidLines() {
      return invalid;
    },
    pending() {
      const id = PENDING_ID.exec(buffer)?.[1];
      const t = PENDING_T.exec(buffer);
      if (!id || !t) return null;
      return { id, t: decodePartialString(buffer.slice(t.index + t[0].length)) };
    },
  };
}
