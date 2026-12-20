/** What the product page takes from the project itself, so that it follows every release. */
import { TARGET_LANGUAGES } from '../src/core/languages';

export interface Release {
  version: string;
  /** YYYY-MM-DD */
  date: string;
  intro: string;
  groups: Array<{ title: string; items: string[] }>;
}

export interface Shortcut {
  command: string;
  keys: string[];
}

/** One version's section of CHANGELOG.md. Throws if it is missing or not dated yet. */
export function readRelease(changelog: string, version: string): Release {
  const sections = changelog.split(/^## /m).slice(1);
  const section = sections.find((text) => text.split(/\s/, 1)[0] === version);
  if (section === undefined) throw new Error(`CHANGELOG.md has no section for ${version}`);
  const [heading = '', ...lines] = section.split('\n');
  const date = /\((\d{4}-\d{2}-\d{2})\)/.exec(heading)?.[1];
  if (!date) throw new Error(`CHANGELOG.md has no date for ${version}`);

  const release: Release = { version, date, intro: '', groups: [] };
  for (const line of lines) {
    const text = line.replace(/^(### |- )/, '').trim();
    const items = release.groups.at(-1)?.items;
    if (line.startsWith('### ')) release.groups.push({ title: text, items: [] });
    else if (line.startsWith('- ')) {
      if (items) items.push(text);
      else release.groups.push({ title: '', items: [text] });
    } else if (text && items?.length) items.push(`${items.pop()} ${text}`);
    else if (text) release.intro = `${release.intro} ${text}`.trim();
  }
  return release;
}

/** The shortcuts that Chrome sets by itself, from the built manifest's `commands`. */
export function readShortcuts(
  commands: Record<string, { suggested_key?: { default?: string }; description?: string }>,
): Shortcut[] {
  return Object.entries(commands).flatMap(([command, { suggested_key }]) =>
    suggested_key?.default ? [{ command, keys: suggested_key.default.split('+') }] : [],
  );
}

/** Every language Interlyn translates into, named in that language. */
export function languageNames(): Array<{ code: string; name: string }> {
  return TARGET_LANGUAGES.map(({ code }) => {
    const { language, script } = new Intl.Locale(code).maximize();
    // Chinese is named by its script; its region would read "Chinese (China)".
    const tag = language === 'zh' ? `zh-${script}` : code;
    const name = new Intl.DisplayNames(tag, { type: 'language' }).of(tag) ?? code;
    return { code, name: name.charAt(0).toLocaleUpperCase(code) + name.slice(1) };
  });
}
