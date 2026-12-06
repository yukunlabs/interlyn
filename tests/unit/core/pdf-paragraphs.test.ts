import { expect, it } from 'vitest';
import type { TextItem } from 'pdfjs-dist/types/src/display/api';

import { pdfParagraphs } from '../../../src/core/pdf-paragraphs';

function line(str: string, x: number, y: number, width: number): TextItem {
  return {
    str,
    dir: 'ltr',
    transform: [12, 0, 0, 12, x, y],
    width,
    height: 12,
    fontName: 'Body',
    hasEOL: true,
  };
}

it('keeps one long reading paragraph and its run offsets until a layout break', () => {
  const first = 'Continued prose '.repeat(760).trimEnd();
  const second = 'from the same paragraph. '.repeat(450).trimEnd();
  const next = 'A separate paragraph starts after the gap.';
  const paragraphs = pdfParagraphs(
    [line(first, 40, 700, 400), line(second, 40, 686, 400), line(next, 40, 644, 400)],
    300,
  );
  expect(paragraphs).toEqual([
    {
      text: `${first} ${second}`,
      runs: [
        { index: 0, start: 0 },
        { index: 1, start: first.length + 1 },
      ],
    },
    { text: next, runs: [{ index: 2, start: 0 }] },
  ]);
});

it('reads the left column to its end before the right, even if the PDF paints across rows', () => {
  const left = [
    'The first paragraph starts in the left column',
    'and continues below the first line',
    'before moving over to the next column.',
  ];
  const right = [
    'The second paragraph starts in the right column',
    'and continues on its own second line',
    'without borrowing text from the left side.',
  ];
  const rows = left.flatMap((text, i) => [
    line(text, 48, 700 - i * 14, 220),
    line(right[i]!, 320, 700 - i * 14, 220),
  ]);
  const paragraphs = pdfParagraphs([line('A full width heading', 48, 745, 500), ...rows], 300);
  expect(paragraphs.map((paragraph) => paragraph.text)).toEqual([
    'A full width heading',
    left.join(' '),
    right.join(' '),
  ]);
  expect(paragraphs[1]!.runs.map((run) => run.index)).toEqual([1, 3, 5]);
  expect(paragraphs[2]!.runs.map((run) => run.index)).toEqual([2, 4, 6]);
});
