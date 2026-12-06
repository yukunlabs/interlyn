import { useCallback, useEffect, useMemo, useState } from 'react';

import { isKeyMeaning } from '../../src/core/prompt/lookup';
import { searchWords, sectionWords, type WordOrder } from '../../src/core/word-list';
import { speak, type Accent } from '../../src/shared/speech';
import { database, type VocabularyEntry } from '../../src/storage/db';
import { listWords, wordsToCsv } from '../../src/storage/stores';
import { saveTextFile } from '../../src/ui/files';

/** Per-viewer conveniences only (the words themselves live in IndexedDB). */
const PREFS_KEY = 'interlyn.vocabulary.view';
interface Prefs {
  order: WordOrder;
  cover: boolean;
}
function loadPrefs(): Prefs {
  try {
    const stored = JSON.parse(localStorage.getItem(PREFS_KEY) ?? '{}') as Partial<Prefs>;
    return { order: stored.order === 'alpha' ? 'alpha' : 'recent', cover: stored.cover === true };
  } catch {
    return { order: 'recent', cover: false };
  }
}
function savePrefs(prefs: Prefs) {
  try {
    localStorage.setItem(PREFS_KEY, JSON.stringify(prefs));
  } catch {
    // View preferences are optional when local storage is unavailable.
  }
}

function SpeakerIcon() {
  return (
    <svg width="12" height="12" viewBox="0 0 16 16" aria-hidden="true">
      <path d="M2 6h3l4-3.5v11L5 10H2z" fill="currentColor" />
      <path
        d="M11.5 5.5a3.5 3.5 0 0 1 0 5M13.5 3.5a6.3 6.3 0 0 1 0 9"
        fill="none"
        stroke="currentColor"
        strokeWidth="1.6"
        strokeLinecap="round"
      />
    </svg>
  );
}

function TrashIcon() {
  return (
    <svg width="14" height="14" viewBox="0 0 16 16" aria-hidden="true" fill="none">
      <path
        d="M3 4.5h10M6.5 4.5V3h3v1.5M4.5 4.5l.6 8.4a1 1 0 0 0 1 .9h3.8a1 1 0 0 0 1-.9l.6-8.4"
        stroke="currentColor"
        strokeWidth="1.3"
        strokeLinecap="round"
        strokeLinejoin="round"
      />
    </svg>
  );
}

function Pronunciation(props: { word: string; label: string; ipa?: string; accent: Accent }) {
  const name = `Play ${props.label} pronunciation of ${props.word}`;
  return (
    <span className="pron">
      {props.ipa ? `${props.label} /${props.ipa}/` : props.label}
      <button
        type="button"
        className="speak"
        title={name}
        aria-label={name}
        onClick={() => speak(window, props.word, props.accent)}
      >
        <SpeakerIcon />
      </button>
    </span>
  );
}

/** One word, for learning it: pronunciations, dictionary meanings; examples on demand. */
function WordCard(props: {
  word: VocabularyEntry;
  revealed: boolean;
  onReveal: () => void;
  onDelete: () => void;
}) {
  const { word } = props;
  const { entry } = word;
  const [more, setMore] = useState(false);
  const hasMore = entry.examples.length > 0 || !!word.sentence;
  return (
    <article
      className="row word"
      data-revealed={props.revealed || undefined}
      onClick={(event) => {
        // A click on the card (not on one of its controls) shows covered meanings.
        if (!(event.target as Element).closest('button, a')) props.onReveal();
      }}
    >
      <div className="word-main">
        <div className="word-head">
          <span className="headword" lang="en">
            {entry.headword}
          </span>
          <span className="prons">
            {entry.phonetic.uk && (
              <Pronunciation
                word={entry.headword}
                label="UK"
                ipa={entry.phonetic.uk}
                accent="en-GB"
              />
            )}
            <Pronunciation
              word={entry.headword}
              label="US"
              {...(entry.phonetic.us ? { ipa: entry.phonetic.us } : {})}
              accent="en-US"
            />
          </span>
        </div>
        <div className="meanings">
          {entry.senses.length > 0 ? (
            <ul className="senses">
              {entry.senses.map((sense, i) => (
                <li key={i}>
                  <span className="pos">{sense.pos}</span>
                  <span>
                    {sense.meanings.map((meaning, j) => (
                      <span key={j}>
                        {j > 0 && '; '}
                        {isKeyMeaning(sense, j) ? <strong>{meaning}</strong> : meaning}
                      </span>
                    ))}
                  </span>
                </li>
              ))}
            </ul>
          ) : (
            // Older entries without dictionary senses: their meaning in the passage.
            <p className="senses-fallback">{entry.inContext}</p>
          )}
        </div>
        {more && (
          <div className="word-more">
            {entry.examples.map((example, i) => (
              <p className="example" key={i}>
                <span lang="en">{example.en}</span>
                <span className="translation">{example.zh}</span>
              </p>
            ))}
            {word.sentence && (
              <p className="met">
                <span className="met-label">Source</span>
                <span>
                  <q lang="en">{word.sentence}</q>
                  {word.url && (
                    <>
                      {' — '}
                      <a href={word.url} target="_blank" rel="noreferrer">
                        {word.title || word.url}
                      </a>
                    </>
                  )}
                </span>
              </p>
            )}
          </div>
        )}
        {hasMore && (
          <button
            type="button"
            className="btn-link word-more-toggle"
            aria-expanded={more}
            onClick={() => setMore(!more)}
          >
            {more ? 'Show less' : 'Examples and source'}
          </button>
        )}
      </div>
      <button
        type="button"
        className="icon-btn word-delete"
        title="Remove from vocabulary"
        aria-label={`Remove ${entry.headword} from vocabulary`}
        onClick={props.onDelete}
      >
        <TrashIcon />
      </button>
    </article>
  );
}

export function App() {
  const db = useMemo(() => database(), []);
  const [words, setWords] = useState<VocabularyEntry[] | null>(null);
  const [prefs, setPrefs] = useState<Prefs>(loadPrefs);
  const [query, setQuery] = useState('');
  const [revealed, setRevealed] = useState<ReadonlySet<number>>(new Set());

  const reload = useCallback(() => listWords(db).then(setWords, () => setWords([])), [db]);
  useEffect(() => {
    void reload();
    // Words added in other tabs show up when the reader comes back here.
    const onVisible = () => document.visibilityState === 'visible' && void reload();
    document.addEventListener('visibilitychange', onVisible);
    return () => document.removeEventListener('visibilitychange', onVisible);
  }, [reload]);

  const update = (next: Partial<Prefs>) => {
    const merged = { ...prefs, ...next };
    setPrefs(merged);
    savePrefs(merged);
    if (next.cover !== undefined) setRevealed(new Set());
  };

  const remove = async (id: number | undefined) => {
    if (id === undefined) return;
    await db.vocabulary.delete(id);
    await reload();
  };

  const download = () => {
    if (!words) return;
    // The UTF-8 BOM lets spreadsheet apps recognize multilingual text.
    saveTextFile('interlyn-vocabulary.csv', `\uFEFF${wordsToCsv(words)}`, 'text/csv;charset=utf-8');
  };

  const sections = useMemo(
    () => sectionWords(searchWords(words ?? [], query), prefs.order),
    [words, query, prefs.order],
  );

  return (
    <main className="book" data-cover={prefs.cover || undefined}>
      <header className="book-header">
        <div>
          <h1>Vocabulary</h1>
          <p className="book-count">
            {words
              ? `${words.length.toLocaleString('en')} ${words.length === 1 ? 'word' : 'words'}`
              : ' '}
          </p>
        </div>
        {words && words.length > 0 && (
          <button
            type="button"
            className="btn"
            title="Export for Anki or a spreadsheet"
            onClick={download}
          >
            Export CSV
          </button>
        )}
      </header>

      {words && words.length > 0 && (
        <div className="book-toolbar">
          <input
            type="search"
            className="search"
            placeholder="Search words or definitions"
            aria-label="Search words or definitions"
            value={query}
            onChange={(e) => setQuery(e.target.value)}
          />
          <div className="segmented" role="radiogroup" aria-label="Sort vocabulary">
            {(
              [
                ['recent', 'Recently added'],
                ['alpha', 'A–Z'],
              ] as const
            ).map(([value, label]) => (
              <label key={value}>
                <input
                  type="radio"
                  name="order"
                  value={value}
                  checked={prefs.order === value}
                  onChange={() => update({ order: value })}
                />
                {label}
              </label>
            ))}
          </div>
          <label
            className="cover-toggle"
            title="Hover over a word or click it to reveal its definitions."
          >
            Hide definitions
            <input
              type="checkbox"
              className="switch"
              data-testid="cover"
              checked={prefs.cover}
              onChange={(e) => update({ cover: e.target.checked })}
            />
          </label>
        </div>
      )}

      <div data-testid="vocabulary">
        {words?.length === 0 && (
          <div className="empty">
            <p className="empty-title">No saved words yet</p>
            <p>Select a word on a page, choose Translate, then choose Add to vocabulary.</p>
          </div>
        )}
        {words && words.length > 0 && sections.length === 0 && (
          <div className="empty">
            <p>No matches for “{query.trim()}”.</p>
          </div>
        )}
        {sections.map((section) => (
          <section key={section.title}>
            <h2 className="section-title">{section.title}</h2>
            <div className="group">
              {section.words.map((word) => (
                <WordCard
                  key={word.id}
                  word={word}
                  revealed={word.id !== undefined && revealed.has(word.id)}
                  onReveal={() =>
                    word.id !== undefined &&
                    setRevealed((current) => {
                      const next = new Set(current);
                      if (next.has(word.id!)) next.delete(word.id!);
                      else next.add(word.id!);
                      return next;
                    })
                  }
                  onDelete={() => void remove(word.id)}
                />
              ))}
            </div>
          </section>
        ))}
      </div>
    </main>
  );
}
