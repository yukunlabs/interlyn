import { useState } from 'react';
import { browser } from 'wxt/browser';

import { TARGET_LANGUAGES } from '../../src/core/languages';
import type { Settings } from '../../src/storage/settings';
import { openVocabulary } from '../../src/ui/open-vocabulary';
import {
  SUBTITLE_FONT_NAMES,
  SUBTITLE_FONTS,
  type SubtitleFont,
} from '../../src/shared/subtitle-fonts';
import { ALT_KEY, useShortcuts } from '../../src/ui/shortcuts';

interface SectionProps {
  settings: Settings;
  apply: (next: Settings) => void;
}

const ALL_SITES = ['https://*/*', 'http://*/*'];

export function TranslationSection({ settings, apply }: SectionProps) {
  return (
    <>
      <h2 className="section-title">Translation</h2>
      <div className="group">
        <label className="row field">
          <span className="row-text">
            <span className="row-title">Translate into</span>
            <span className="row-subtitle">
              Interlyn detects the page language and skips pages already in this language.
            </span>
          </span>
          <span className="control narrow">
            <select
              data-testid="target-lang"
              value={settings.targetLang}
              onChange={(e) => apply({ ...settings, targetLang: e.target.value })}
            >
              {TARGET_LANGUAGES.map((language) => (
                <option key={language.code} value={language.code}>
                  {language.label}
                </option>
              ))}
            </select>
          </span>
        </label>
        <label className="row field">
          <span className="row-text">
            <span className="row-title">Inline translation style</span>
            <span className="row-subtitle">Side-by-side view always uses the fluent style.</span>
          </span>
          <span className="control narrow">
            <select
              value={settings.inlineStyle}
              onChange={(e) =>
                apply({
                  ...settings,
                  inlineStyle: e.target.value === 'fluent' ? 'fluent' : 'faithful',
                })
              }
            >
              <option value="faithful">Faithful (close to the original)</option>
              <option value="fluent">Fluent (natural phrasing)</option>
            </select>
          </span>
        </label>
        <label className="row">
          <span className="row-text">
            <span className="row-title">Show the original term on first mention</span>
            <span className="row-subtitle">
              The source term appears in parentheses after its translation.
            </span>
          </span>
          <input
            type="checkbox"
            className="switch"
            checked={settings.firstMention}
            onChange={(e) => apply({ ...settings, firstMention: e.target.checked })}
          />
        </label>
      </div>
    </>
  );
}

export function SelectionSection({ settings, apply }: SectionProps) {
  const [note, setNote] = useState<string | null>(null);

  /**
   * Access to all sites comes with the install; if the user restricted it in Chrome, turning
   * this on asks again (on the click, a user gesture).
   */
  const toggle = async (on: boolean) => {
    setNote(null);
    if (on && !(await browser.permissions.contains({ origins: ALL_SITES }))) {
      const granted = await browser.permissions.request({ origins: ALL_SITES }).catch(() => false);
      if (!granted) {
        setNote('Allow access to all sites in Chrome to turn this on.');
        return;
      }
    }
    apply({ ...settings, selectionOnAllPages: on });
  };

  return (
    <>
      <h2 className="section-title">Selected text</h2>
      <div className="group">
        <label className="row">
          <span className="row-text">
            <span className="row-title">Translate selections on all sites</span>
            <span className="row-subtitle">
              Select text to see the Translate button. Single words open a dictionary entry. You can
              also translate selected text from the right-click menu.
            </span>
          </span>
          <input
            type="checkbox"
            className="switch"
            data-testid="selection-on-all-pages"
            checked={settings.selectionOnAllPages}
            onChange={(e) => void toggle(e.target.checked)}
          />
        </label>
        <button type="button" className="row row-link" onClick={() => void openVocabulary()}>
          <span className="row-text">
            <span className="row-title">Vocabulary</span>
            <span className="row-subtitle">
              Review saved words and pronunciations, or export them to Anki.
            </span>
          </span>
          <span className="row-chevron" aria-hidden="true" />
        </button>
      </div>
      {note && (
        <p className="footnote" data-state="error">
          {note}
        </p>
      )}
    </>
  );
}

export function SubtitlesSection({ settings, apply }: SectionProps) {
  const font = SUBTITLE_FONTS[settings.subtitleFont];
  return (
    <>
      <h2 className="section-title">YouTube subtitles</h2>
      <div className="group">
        <label className="row">
          <span className="row-text">
            <span className="row-title">Show the button in the player</span>
            <span className="row-subtitle">
              Click it while you watch to turn subtitles in two languages on or off.
            </span>
          </span>
          <input
            type="checkbox"
            className="switch"
            data-testid="video-button"
            checked={settings.videoButton}
            onChange={(e) => apply({ ...settings, videoButton: e.target.checked })}
          />
        </label>
        <label className="row field">
          <span className="row-title">Font</span>
          <span className="control narrow">
            <select
              data-testid="subtitle-font"
              value={settings.subtitleFont}
              onChange={(e) => apply({ ...settings, subtitleFont: e.target.value as SubtitleFont })}
            >
              {SUBTITLE_FONT_NAMES.map((name) => (
                <option key={name} value={name}>
                  {SUBTITLE_FONTS[name].label}
                </option>
              ))}
            </select>
          </span>
        </label>
        <div
          className="row subtitle-preview"
          data-testid="subtitle-preview"
          aria-hidden="true"
          style={{ fontFamily: font.family, fontWeight: font.weight }}
        >
          <span>Good ideas often start small.</span>
          <span lang="zh-CN" style={{ fontWeight: font.translationWeight }}>
            {'\u597d\u70b9\u5b50\u5f80\u5f80\u90fd\u4ece\u5c0f\u5904\u5f00\u59cb\u3002'}
          </span>
        </div>
      </div>
    </>
  );
}

export function AppearanceSection({ settings, apply }: SectionProps) {
  const shortcuts = useShortcuts();
  return (
    <>
      <h2 className="section-title">Appearance</h2>
      <div className="group">
        <label className="row field">
          <span className="row-title">Translation text color</span>
          <span className="control narrow">
            <select
              value={settings.translationColor}
              onChange={(e) =>
                apply({
                  ...settings,
                  translationColor: e.target.value as Settings['translationColor'],
                })
              }
            >
              <option value="inherit">Match the original</option>
              <option value="gray">Gray</option>
              <option value="blue">Blue</option>
              <option value="green">Green</option>
              <option value="brown">Brown</option>
            </select>
          </span>
        </label>
        <label className="row field">
          <span className="row-title">Translation text size</span>
          <span className="control narrow">
            <select
              value={String(settings.translationScale)}
              onChange={(e) => apply({ ...settings, translationScale: Number(e.target.value) })}
            >
              <option value="0.85">Small (85%)</option>
              <option value="0.9">Slightly smaller (90%)</option>
              <option value="1">Match the original</option>
              <option value="1.1">Larger (110%)</option>
            </select>
          </span>
        </label>
        <label className="row">
          <span className="row-text">
            <span className="row-title">Learning mode</span>
            <span className="row-subtitle">
              Hover over a paragraph or hold {ALT_KEY} to reveal its translation.
              {shortcuts.learn ? ` Toggle learning mode with ${shortcuts.learn}.` : ''}
            </span>
          </span>
          <input
            type="checkbox"
            className="switch"
            checked={settings.learningMode}
            onChange={(e) => apply({ ...settings, learningMode: e.target.checked })}
          />
        </label>
        <label className="row field">
          <span className="row-title">Learning mode effect</span>
          <span className="control narrow">
            <select
              value={settings.learningEffect}
              onChange={(e) =>
                apply({ ...settings, learningEffect: e.target.value === 'hide' ? 'hide' : 'blur' })
              }
            >
              <option value="blur">Blur</option>
              <option value="hide">Hide</option>
            </select>
          </span>
        </label>
      </div>
      <p className="footnote">Changes apply immediately to open translated pages.</p>
    </>
  );
}
