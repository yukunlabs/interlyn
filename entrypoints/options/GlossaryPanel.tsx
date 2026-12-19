import { liveQuery } from 'dexie';
import { useEffect, useMemo, useState } from 'react';

import { sendToBackground } from '../../src/shared/messages';
import { database, GLOBAL_SCOPE, type GlossaryEntry } from '../../src/storage/db';
import { exportGlossary, importGlossary, saveTerm, scopeOf } from '../../src/storage/stores';
import { FilePickButton, saveTextFile } from '../../src/ui/files';

const scopeLabel = (scope: string) => (scope === GLOBAL_SCOPE ? 'All sites' : scope);

export function GlossaryPanel() {
  const db = useMemo(() => database(), []);
  const [entries, setEntries] = useState<GlossaryEntry[] | null>(null);
  const [query, setQuery] = useState('');
  const [draft, setDraft] = useState({ source: '', target: '', scope: GLOBAL_SCOPE });
  const [message, setMessage] = useState<{ state: 'ok' | 'error'; text: string } | null>(null);

  // Follows every change: made here, restored from a backup, or saved on a page.
  useEffect(() => {
    const terms = liveQuery(() => db.glossary.toArray()).subscribe({
      next: (rows) => setEntries(rows.sort((a, b) => a.source.localeCompare(b.source))),
      error: () => setEntries([]),
    });
    return () => terms.unsubscribe();
  }, [db]);

  const changed = (text: string) => {
    setMessage({ state: 'ok', text });
    void sendToBackground<'glossary/changed'>({ type: 'glossary/changed' }).catch(() => {});
  };

  const add = async () => {
    if (!draft.source.trim() || !draft.target.trim()) {
      setMessage({ state: 'error', text: 'Enter both the source term and its translation.' });
      return;
    }
    const scope = scopeOf(draft.scope);
    if (scope === null) {
      setMessage({ state: 'error', text: 'Enter a site such as docs.python.org.' });
      return;
    }
    try {
      await saveTerm(db, { ...draft, scope });
      setDraft({ source: '', target: '', scope });
      changed('Term saved.');
    } catch {
      setMessage({ state: 'error', text: 'Couldn’t save the term. Try again.' });
    }
  };

  const remove = async (id: number | undefined) => {
    if (id === undefined) return;
    await db.glossary.delete(id);
    changed('Term deleted.');
  };

  const download = async () =>
    saveTextFile('interlyn-glossary.json', await exportGlossary(db), 'application/json');

  const upload = async (file: File) => {
    try {
      const count = await importGlossary(db, await file.text());
      changed(`Imported ${count} ${count === 1 ? 'term' : 'terms'}.`);
    } catch {
      setMessage({ state: 'error', text: 'Choose a valid glossary JSON file and try again.' });
    }
  };

  const wanted = query.trim().toLowerCase();
  const shown = (entries ?? []).filter((e) =>
    [e.source, e.target, e.scope].some((text) => text.toLowerCase().includes(wanted)),
  );

  return (
    <>
      <div className="group" data-testid="glossary">
        <div className="row term-add">
          <input
            type="text"
            placeholder="Source term"
            value={draft.source}
            onChange={(e) => setDraft({ ...draft, source: e.target.value })}
          />
          <input
            type="text"
            placeholder="Translation"
            value={draft.target}
            onChange={(e) => setDraft({ ...draft, target: e.target.value })}
          />
          <input
            type="text"
            className="scope"
            aria-label="Site scope"
            placeholder="All sites"
            title="Enter a domain such as docs.python.org, or leave blank to apply the term to all sites."
            value={draft.scope === GLOBAL_SCOPE ? '' : draft.scope}
            onChange={(e) => setDraft({ ...draft, scope: e.target.value || GLOBAL_SCOPE })}
          />
          <button type="button" className="btn btn-primary" onClick={() => void add()}>
            Add
          </button>
        </div>
        {entries && (entries.length > 6 || query) && (
          <div className="row">
            <input
              type="text"
              placeholder="Search terms"
              value={query}
              onChange={(e) => setQuery(e.target.value)}
            />
          </div>
        )}
        {shown.map((entry) => (
          <div className="row term" key={entry.id}>
            <span className="row-text">
              <span className="row-title">
                {entry.source} → {entry.target}
              </span>
              <span className="row-subtitle">{scopeLabel(entry.scope)}</span>
            </span>
            <button type="button" className="btn" onClick={() => void remove(entry.id)}>
              Delete
            </button>
          </div>
        ))}
        {entries?.length === 0 && (
          <div className="row">
            <span className="row-subtitle">
              Your glossary is empty. Add a term above, or select a word in a translation and choose
              Edit term.
            </span>
          </div>
        )}
      </div>
      <p className="footnote" data-state={message?.state === 'error' ? 'error' : undefined}>
        {message
          ? message.text
          : 'Site-specific terms take priority over terms for all sites. Changes also update translations on open pages.'}{' '}
        <button type="button" className="btn-link" onClick={() => void download()}>
          Export
        </button>{' '}
        ·{' '}
        <FilePickButton
          className="btn-link"
          accept="application/json,.json"
          onFile={(file) => void upload(file)}
        >
          Import
        </FilePickButton>
      </p>
    </>
  );
}
