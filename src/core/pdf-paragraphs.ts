/** The text and page geometry used to group glyphs into reading paragraphs. */
interface PdfTextRun {
  str: string;
  transform: readonly number[];
  width: number;
  height: number;
  hasEOL: boolean;
}

interface Line {
  text: string;
  runs: PdfParagraph['runs'];
  x: number;
  end: number;
  y: number;
  size: number;
  /** The middle of the page, measured along this line's direction. */
  middle: number;
}

/** Offsets connect normalized reading text to PDF.js's positioned text divs, even across columns. */
export interface PdfParagraph {
  text: string;
  runs: Array<{ index: number; start: number }>;
}

export const pdfParagraphId = (page: number, index: number) => `pdf-${page}-${index}`;

const cjkEnd = /[\p{Script=Han}\p{Script=Hiragana}\p{Script=Katakana}]$/u;
const cjkStart = /^[\p{Script=Han}\p{Script=Hiragana}\p{Script=Katakana}]/u;

/** Some producers paint a row of both columns before moving down. Split a prose band only
 * when both columns have several substantial lines at overlapping heights. Full-width lines
 * (headings, captions) and short tabular cells keep their place. */
function readingOrder(lines: Line[]): Line[] {
  const result: Line[] = [];
  let band: Line[] = [];
  const flush = () => {
    const left = band.filter((line) => line.x < line.middle);
    const right = band.filter((line) => line.x >= line.middle);
    const prose = (column: Line[]) =>
      column.filter((line) => line.text.trim().length >= 20).length >= 3;
    if (
      prose(left) &&
      prose(right) &&
      Math.min(left[0]!.y, right[0]!.y) - Math.max(left.at(-1)!.y, right.at(-1)!.y) > left[0]!.size
    ) {
      for (const line of left) result.push(line);
      for (const line of right) result.push(line);
    } else {
      for (const line of band) result.push(line);
    }
    band = [];
  };
  for (const line of lines) {
    if (line.x < line.middle && line.end > line.middle) {
      if (band.length) flush();
      result.push(line);
    } else band.push(line);
  }
  if (band.length) flush();
  return result;
}

/** The centre of a page's visible area (PDF.js `page.view`). */
export const pdfPageCenter = (view: readonly number[]) => {
  const [minX = 0, minY = 0, maxX = 0, maxY = 0] = view;
  return { x: (minX + maxX) / 2, y: (minY + maxY) / 2 };
};

/** PDF text runs may be single glyphs, words, or full lines. Preserve the file's reading order
 * (including columns) and use distances in local font units to distinguish wraps from paragraphs. */
export function pdfParagraphs(
  items: readonly (PdfTextRun | { type: string })[],
  center: { x: number; y: number },
): PdfParagraph[] {
  const lines: Line[] = [];
  let line: Line | undefined;
  let runIndex = -1;
  for (const item of items) {
    if (!('str' in item)) continue;
    runIndex++;
    const [a, b, c, d, e, f] = item.transform as readonly [
      number,
      number,
      number,
      number,
      number,
      number,
    ];
    const scale = Math.hypot(a, b) || 1;
    const x = (e * a + f * b) / scale;
    const y = (f * a - e * b) / scale;
    const size = Math.hypot(c, d) || item.height || 1;
    if (item.str.trim()) {
      if (!line || Math.abs(line.y - y) > size * 0.45 || x - line.end > size * 3) {
        const middle = (center.x * a + center.y * b) / scale;
        line = { text: '', runs: [], x, end: x, y, size, middle };
        lines.push(line);
      }
      if (line.text && x - line.end > size * 0.14 && !/\s$/.test(line.text)) line.text += ' ';
      line.runs.push({ index: runIndex, start: line.text.length });
      line.text += item.str;
      line.end = x + item.width;
    } else if (line && item.str) {
      line.text += ' ';
    }
    if (item.hasEOL) line = undefined;
  }

  const paragraphs: PdfParagraph[] = [];
  let previous: Line | undefined;
  let paragraph = '';
  let runs: PdfParagraph['runs'] = [];
  for (const current of readingOrder(lines)) {
    const text = current.text.trim();
    const gap = previous ? previous.y - current.y : 0;
    if (
      previous &&
      (gap < current.size * 0.3 ||
        gap > Math.max(previous.size, current.size) * 1.65 ||
        Math.abs(current.size - previous.size) > current.size * 0.22 ||
        current.x - previous.x > current.size * 1.2)
    ) {
      paragraphs.push({ text: paragraph, runs });
      paragraph = '';
      runs = [];
    }
    if (paragraph.endsWith('\u00ad')) paragraph = paragraph.slice(0, -1);
    else if (
      paragraph &&
      !paragraph.endsWith('-') &&
      !(cjkEnd.test(paragraph) && cjkStart.test(text))
    )
      paragraph += ' ';
    const trimmed = current.text.length - current.text.trimStart().length;
    for (const run of current.runs)
      runs.push({ index: run.index, start: paragraph.length + Math.max(0, run.start - trimmed) });
    paragraph += text;
    previous = current;
  }
  if (paragraph) paragraphs.push({ text: paragraph, runs });
  return paragraphs;
}
