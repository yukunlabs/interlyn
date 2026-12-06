/** The vocabulary list groups recent additions by local date and alphabetical entries by initial. */

export type WordOrder = 'recent' | 'alpha';

export interface ListedWord {
  key: string;
  addedAt: number;
  entry: { headword: string; senses: ReadonlyArray<{ meanings: readonly string[] }> };
}

export interface WordSection<T> {
  title: string;
  words: T[];
}

/** Words whose headword or meanings contain the query (case-insensitive). */
export function searchWords<T extends ListedWord>(words: readonly T[], query: string): T[] {
  const q = query.trim().toLowerCase();
  if (!q) return [...words];
  return words.filter(
    (w) =>
      w.key.includes(q) ||
      w.entry.senses.some((s) => s.meanings.some((m) => m.toLowerCase().includes(q))),
  );
}

const startOfDay = (t: number) => {
  const d = new Date(t);
  d.setHours(0, 0, 0, 0);
  return d.getTime();
};

const monthDay = new Intl.DateTimeFormat('en-US', { month: 'short', day: 'numeric' });
const fullDate = new Intl.DateTimeFormat('en-US', {
  year: 'numeric',
  month: 'short',
  day: 'numeric',
});

function dayTitle(at: number, now: number): string {
  const today = startOfDay(now);
  const day = startOfDay(at);
  if (day === today) return 'Today';
  // Days differ by 23–25 hours around DST changes.
  if (Math.round((today - day) / 86_400_000) === 1) return 'Yesterday';
  const d = new Date(at);
  return (d.getFullYear() === new Date(now).getFullYear() ? monthDay : fullDate).format(d);
}

const letterOf = (key: string) => {
  const first = key.trim().charAt(0).toUpperCase();
  return /^[A-Z]$/.test(first) ? first : '#';
};

export function sectionWords<T extends ListedWord>(
  words: readonly T[],
  order: WordOrder,
  now = Date.now(),
): Array<WordSection<T>> {
  const sorted =
    order === 'recent'
      ? [...words].sort((a, b) => b.addedAt - a.addedAt)
      : [...words].sort((a, b) => {
          const la = letterOf(a.key);
          const lb = letterOf(b.key);
          if (la !== lb) return la === '#' ? 1 : lb === '#' ? -1 : la.localeCompare(lb);
          return a.key.localeCompare(b.key, 'en');
        });
  const sections: Array<WordSection<T>> = [];
  for (const word of sorted) {
    const title = order === 'recent' ? dayTitle(word.addedAt, now) : letterOf(word.key);
    const last = sections[sections.length - 1];
    if (last?.title === title) last.words.push(word);
    else sections.push({ title, words: [word] });
  }
  return sections;
}
