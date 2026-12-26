/**
 * The product page: texts from en.json and zh.json, everything that changes with a release from
 * the project (facts.ts, demo.ts). Plain HTML and CSS, no script and nothing from other servers:
 * the movement while scrolling is in motion.css.
 */
import { ENGINES } from '../src/shared/types';
import { ENGINE_LABELS } from '../src/ui/engines';
import { ARTICLE, demoLearning, demoSubtitles, demoWindow, type Pair } from './demo';
import en from './en.json' with { type: 'json' };
import { languageNames, type Release, type Shortcut } from './facts';
import { each, esc } from './html';
import { tideColors, wave } from './tide';
import zh from './zh.json' with { type: 'json' };

export const TEXTS = { en, zh };
export type Lang = keyof typeof TEXTS;

/** The pages and their addresses below the site's root. */
export const PAGES: ReadonlyArray<{ lang: Lang; path: string; tag: string }> = [
  { lang: 'en', path: '', tag: 'en' },
  { lang: 'zh', path: 'zh/', tag: 'zh-CN' },
];

/** demo.css comes from the extension (demo.ts); the others are in this folder. */
export const STYLES = ['style.css', 'demo.css', 'motion.css'] as const;

/**
 * The pictures of the extension. Each exists as `images/<name>-light.png` and `-dark.png`. Side by
 * side is not on the page: other sites show it next to a link to the page.
 */
export const SITE_SHOTS = ['word', 'popup', 'settings', 'side-by-side'] as const;
export type SiteShot = (typeof SITE_SHOTS)[number];

export interface Facts {
  /** https://github.com/<owner>/<name> */
  repository: string;
  release: Release;
  shortcuts: Shortcut[];
  /** Size of each picture in CSS pixels. */
  shots: Record<SiteShot, { width: number; height: number }>;
}

/** The little Markdown a changelog line may hold. */
const markdown = (text: string) =>
  esc(text)
    .replace(/`([^`]+)`/g, '<code>$1</code>')
    .replace(/\*\*([^*]+)\*\*/g, '<strong>$1</strong>')
    .replace(/\[([^\]]+)\]\((https:[^)\s]+)\)/g, '<a href="$2">$1</a>');

function textFor(texts: Record<string, string>, key: string, kind: string): string {
  const text = texts[key];
  if (!text) throw new Error(`The product page has no text for the ${kind} ${key}`);
  return esc(text);
}

/** Where GitHub Pages serves the repository's site. */
function siteUrl(repository: string): string {
  const [owner, name] = new URL(repository).pathname.slice(1).split('/');
  return `https://${owner}.github.io/${name}/`;
}

/** A page with lines of text; each is followed by its translation. */
const PDF_ICON = `<svg class="pdf-icon" viewBox="0 0 120 150" aria-hidden="true"><path class="paper" d="M14 4h66l28 28v106a8 8 0 0 1-8 8H14a8 8 0 0 1-8-8V12a8 8 0 0 1 8-8z"/><path class="fold-line" d="M80 4v20a8 8 0 0 0 8 8h20"/>${each(
  [46, 78, 110],
  (y) =>
    `<rect x="20" y="${y}" width="74" height="7" rx="3.5"/><rect class="translated" x="20" y="${y + 12}" width="52" height="7" rx="3.5"/>`,
)}</svg>`;

const SAVED_ICON =
  '<svg class="saved-icon" viewBox="0 0 120 120" aria-hidden="true"><path class="arrow" d="M18.5 41A46 46 0 1 1 14 60M17 18v24h24"/><path class="check" d="m41 61 14 14 26-30"/></svg>';

const BROWSER_ICON =
  '<svg viewBox="0 0 120 90" aria-hidden="true"><rect x="3" y="3" width="114" height="84" rx="12"/><path d="M3 26h114M16 15h.1M27 15h.1M38 15h.1"/></svg>';

const MODEL_ICON =
  '<svg viewBox="0 0 120 90" aria-hidden="true"><path d="M60 9v72M28.8 27l62.4 36M91.200 27 28.8 63"/></svg>';

/** The sky with the sun or moon, and the water behind the window. */
const BACKDROP = `<div class="backdrop" aria-hidden="true"><div><div class="light"></div>${wave('far')}${wave('middle')}${wave('near')}</div></div>`;

/** The picture of the film: the harbor from the article, as the reader's time of day has it. */
const FILM = `<div class="light"></div>${wave('far')}${wave('middle')}<svg class="lighthouse" viewBox="0 0 120 260" aria-hidden="true"><path class="rock" d="M-40 262c10-38 34-34 52-52 20-18 62-16 78 4 20 14 58 16 70 48z"/><path class="tower" d="M44 70h32l10 142H34z"/><path class="band" d="M41.500 106h37l2.600 36h-42.200z"/><path class="tower" d="M38 60h44v10H38z"/><path class="lamp" d="M48 38h24v22H48z"/><path class="band" d="M44 38l16-16 16 16z"/></svg>${wave('near')}`;

/** The player's controls, with Interlyn's button turned on. */
const CONTROLS =
  '<div class="controls" aria-hidden="true"><i></i><svg viewBox="0 0 24 24"><path d="M7 5h3.500v14H7zM13.500 5H17v14h-3.500z"/></svg><span>1:24 / 6:10</span><svg class="tile" viewBox="0 0 24 24"><rect x="2" y="2" width="20" height="20" rx="7"/><path d="M7.500 9.500h9M7.500 14.500h5"/></svg><svg class="corners" viewBox="0 0 24 24"><path d="M4 9V4h5M15 4h5v5M20 15v5h-5M9 20H4v-5"/></svg></div>';

const terms = (pairs: readonly Pair[]) => {
  const list = (repeated: boolean) =>
    `<ul${repeated ? ' aria-hidden="true"' : ''}>${each(
      pairs,
      ([source, translation]) =>
        `<li><span lang="en">${esc(source)}</span> <b lang="zh-CN">${esc(translation)}</b></li>`,
    )}</ul>`;
  return `<div>${list(false)}${list(true)}${list(true)}</div>`;
};

/** A glossary entry and a sentence that uses it: both change together. */
function glossaryExample(): string {
  const { term, from, to } = ARTICLE.glossary;
  const [, translation] = ARTICLE.paragraphs
    .flat()
    .find(([source, translated]) => source.includes(term) && translated.includes(from))!;
  const changing = `<span class="changing"><span>${esc(from)}</span><span>${esc(to)}</span></span>`;
  return `<div class="example" translate="no">
          <p><span lang="en">${esc(term)}</span><b lang="zh-CN">${changing}</b></p>
          <p lang="zh-CN">${translation.split(from).map(esc).join(changing)}</p>
        </div>`;
}

export function renderPage(lang: Lang, { repository, release, shortcuts, shots }: Facts): string {
  const t = TEXTS[lang];
  const { path, tag } = PAGES.find((page) => page.lang === lang)!;
  const other = PAGES.find((page) => page.lang !== lang)!;
  const root = path ? '../' : '';
  const site = siteUrl(repository);
  const { version } = release;
  const zip = `${repository}/releases/download/v${version}/interlyn-${version}-chrome.zip`;
  const download = esc(t.hero.download.replace('{version}', version));
  const doc = (name: string) => `${repository}/blob/main/${name}`;
  const date = new Intl.DateTimeFormat(tag, { dateStyle: 'long', timeZone: 'UTC' });
  const languages = languageNames();

  const picture = (name: SiteShot, alt: string) => {
    const { width, height } = shots[name];
    return `<picture><source srcset="${root}images/${name}-dark.png" media="(prefers-color-scheme: dark)"><img src="${root}images/${name}-light.png" width="${width}" height="${height}" alt="${esc(alt)}" loading="lazy"></picture>`;
  };
  const keyCaps = (keys: readonly string[]) => each(keys, (key) => `<kbd>${esc(key)}</kbd>`);
  const keysOf = (command: string) =>
    keyCaps(shortcuts.find((shortcut) => shortcut.command === command)?.keys ?? []);
  const words = ({ title, text }: { title: string; text: string }) =>
    `<div class="words"><h3>${esc(title)}</h3><p>${esc(text)}</p></div>`;

  return `<!doctype html>
<html lang="${tag}">
<head>
  <meta charset="utf-8">
  <meta name="viewport" content="width=device-width, initial-scale=1">
  <meta http-equiv="Content-Security-Policy" content="default-src 'none'; img-src 'self'; style-src 'self'; base-uri 'none'; form-action 'none'">
  <title>${esc(t.title)}</title>
  <meta name="description" content="${esc(t.description)}">
  <meta name="color-scheme" content="light dark">
  ${each(STYLES, (name) => {
    const media = '(prefers-reduced-motion: no-preference) and (min-height: 560px)';
    return `<link rel="stylesheet" href="${root}${name}"${name === 'motion.css' ? ` media="${media}"` : ''}>`;
  })}
  <link rel="icon" href="${root}icon.svg" type="image/svg+xml">
  <link rel="canonical" href="${site}${path}">
  ${each(PAGES, (page) => `<link rel="alternate" hreflang="${page.tag}" href="${site}${page.path}">`)}
  <link rel="alternate" hreflang="x-default" href="${site}">
  <meta property="og:type" content="website">
  <meta property="og:title" content="${esc(t.title)}">
  <meta property="og:description" content="${esc(t.description)}">
  <meta property="og:url" content="${site}${path}">
  <meta property="og:image" content="${site}images/side-by-side-light.png">
  <meta name="twitter:card" content="summary_large_image">
</head>
<body>
  ${tideColors()}
  <header class="nav">
    <div>
      <a class="brand" href="./"><img src="${root}icon.svg" width="30" height="30" alt="">Interlyn</a>
      <nav>
        <a class="optional" href="#install">${esc(t.nav.install)}</a>
        <a href="${repository}">${esc(t.nav.source)}</a>
        <a href="${root}${other.path || (root ? '' : './')}" hreflang="${other.tag}" lang="${other.tag}">${esc(t.nav.other)}</a>
        <a class="button" href="${zip}">${esc(t.nav.download)}</a>
      </nav>
    </div>
  </header>

  <main>
    <section class="sea opening">
      ${BACKDROP}
      <div class="backdrop before" aria-hidden="true"><div>${wave('front')}</div></div>

      <div class="hero">
        <h1 class="${lang}">
          <span lang="en"><span>${esc(en.headline)}</span></span>
          <span lang="zh-CN"><span>${esc(zh.headline)}</span></span>
        </h1>
        <p class="lead">${esc(t.hero.lead)}</p>
        <p class="actions">
          <a class="button" href="${zip}">${download}</a>
          <a class="button quiet" href="#install">${esc(t.hero.install)}</a>
        </p>
        <p class="note">${esc(t.hero.note)}</p>
      </div>

      <div class="scene" role="group" aria-label="${esc(t.views.label)}">
        <div class="pin">
          <input type="radio" name="view" id="view-inline" checked>
          <input type="radio" name="view" id="view-split">
          <div class="segmented">
            <label for="view-inline">${esc(t.views.inline.name)}</label>
            <label for="view-split">${esc(t.views.split.name)}</label>
          </div>
          <div class="captions">
            <div class="caption original"><h2>${esc(t.views.original.title)}</h2></div>
            <div class="caption inline"><h2>${esc(t.views.inline.title)}</h2><p><b>${esc(t.views.inline.name)}</b>${keysOf('toggle-translation')}</p></div>
            <div class="caption split"><h2>${esc(t.views.split.title)}</h2><p><b>${esc(t.views.split.name)}</b>${keysOf('toggle-split')}<span>${esc(t.views.split.text)}</span></p></div>
          </div>
          ${demoWindow(`${root}icon.svg`)}
        </div>
      </div>
    </section>

    <section class="context">
      <div class="pin">
        <h2><span class="lit">${esc(t.context.title)}</span></h2>
        <p><span class="lit">${esc(t.context.text)}</span></p>
        <div class="terms" translate="no">${terms(ARTICLE.terms.filter((_, i) => i % 2 === 0))}${terms(ARTICLE.terms.filter((_, i) => i % 2 === 1))}</div>
      </div>
      <div aria-hidden="true">${wave('shore')}</div>
    </section>

    <section class="film">
      <h2>${esc(t.film.title)}</h2>
      <p class="lead">${esc(t.film.text)}</p>
      <div class="player" role="img" aria-label="${esc(t.film.alt)}">${FILM}${demoSubtitles()}${CONTROLS}</div>
      <p class="note">${esc(t.film.note)}</p>
    </section>

    <section class="cards">
      <article class="card word">${words(t.word)}${picture('word', t.word.alt)}</article>
      <article class="card popup">${words(t.popup)}${picture('popup', t.popup.alt)}</article>
      <article class="card study">${words(t.learning)}${demoLearning()}</article>
      <article class="card pdf">${words(t.more.pdf)}${PDF_ICON}</article>
      <article class="card glossary">${words(t.more.glossary)}${glossaryExample()}</article>
      <article class="card saved">${words(t.more.saved)}${SAVED_ICON}</article>
    </section>

    <section class="engines">
      <h2>${esc(t.engines.title)}</h2>
      <p class="lead">${esc(t.engines.text)}</p>
      <div class="frame">${picture('settings', t.engines.alt)}</div>
      <ul>${each(
        ENGINES.filter((engine) => engine !== 'mock'),
        (engine) => `
        <li data-engine="${engine}"><h3>${esc(ENGINE_LABELS[engine].name)}</h3><p>${textFor(t.engines.items, engine, 'engine')}</p></li>`,
      )}
      </ul>
    </section>

    <section class="privacy">
      <h2>${esc(t.privacy.title)}</h2>
      <div class="route">
        <div>${BROWSER_ICON}<span>${esc(t.privacy.from)}</span></div>
        <div class="lanes" aria-hidden="true"><i></i><i></i></div>
        <div>${MODEL_ICON}<span>${esc(t.privacy.to)}</span></div>
      </div>
      <p>${esc(t.privacy.text)}</p>
      <p><a href="${doc('docs/privacy.md')}">${esc(t.privacy.link)}</a></p>
    </section>

    <section class="languages">
      <h2>${esc(t.languages.title.replace('{count}', String(languages.length)))}</h2>
      <ul>${each(languages, ({ code, name }) => `<li lang="${code}">${esc(name)}</li>`)}</ul>
    </section>

    <section class="install" id="install">
      <h2>${esc(t.install.title)}</h2>
      <ol>${each(
        t.install.steps,
        ({ title, text }) => `
        <li><h3>${esc(title)}</h3><p>${esc(text)}</p></li>`,
      )}
      </ol>
      <p class="note">${esc(t.install.note)}</p>
    </section>

    <section class="details">
      <div class="shortcuts">
        <h2>${esc(t.shortcuts.title)}</h2>
        <dl>${each(
          shortcuts,
          ({ command, keys }) => `
          <div><dt>${keyCaps(keys)}</dt><dd>${textFor(t.shortcuts.items, command, 'shortcut')}</dd></div>`,
        )}
        </dl>
        <p class="note">${esc(t.shortcuts.note)}</p>
      </div>
      <div class="news">
        <h2>${esc(t.news.title.replace('{version}', version))}</h2>
        <p class="note"><time datetime="${release.date}">${date.format(new Date(release.date))}</time> · <a href="${doc('CHANGELOG.md')}">${esc(t.news.all)}</a></p>
        <div lang="en">
          ${release.intro ? `<p>${markdown(release.intro)}</p>` : ''}${each(
            release.groups,
            ({ title, items }, i) => `
          <details${i === 0 ? ' open' : ''}>
            <summary>${title ? markdown(title) : esc(version)}</summary>
            <ul>${each(items, (item) => `<li>${markdown(item)}</li>`)}</ul>
          </details>`,
          )}
        </div>
      </div>
    </section>

    <section class="sea closing">
      ${BACKDROP}
      <div class="farewell">
        <img src="${root}icon.svg" width="150" height="150" alt="">
        <h2>${esc(t.closing.title)}</h2>
        <p class="actions"><a class="button" href="${zip}">${download}</a></p>
        <p class="note">${esc(t.hero.note)}</p>
      </div>
    </section>
  </main>

  <footer>
    <a href="${repository}#readme">${esc(t.footer.guide)}</a>
    <a href="${repository}/issues">${esc(t.footer.issues)}</a>
    <a href="${doc('SECURITY.md')}">${esc(t.footer.security)}</a>
    <a href="${doc('LICENSE')}">${esc(t.footer.license)}</a>
  </footer>
</body>
</html>
`;
}
