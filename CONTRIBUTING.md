# Contributing to Interlyn

Bug reports, fixes and improvements are welcome. For a larger change, please open an issue first so that we can agree on the direction before you spend time on it.

## Set up

You need Node.js 24 or later, pnpm 12.23.0 and desktop Google Chrome.

```sh
git clone https://github.com/yukunlabs/interlyn.git
cd interlyn
pnpm install --frozen-lockfile
pnpm build
```

Open `chrome://extensions`, turn on **Developer mode**, click **Load unpacked** and select `dist/interlyn-chrome-mv3`. After another build, click **Reload** on Interlyn's card and refresh the page you are testing.

## Commands

| Command | What it does |
| --- | --- |
| `pnpm build` | Builds the extension into `dist/interlyn-chrome-mv3` |
| `pnpm dev` | Opens a separate Chrome with the extension and rebuilds on every change |
| `pnpm test` | Unit tests |
| `pnpm typecheck` | TypeScript |
| `pnpm lint` | ESLint and Prettier; `pnpm format` fixes the formatting |
| `pnpm e2e` | Builds the extension and tests it in Playwright's Chromium |
| `pnpm zip` | Packs the release ZIP into `dist` |
| `pnpm screenshots` | Takes the README's pictures again, after a change to the interface |
| `pnpm site` | Builds the product page into `dist/site`, with new pictures of the extension |
| `pnpm eval` | Scores translation quality with a real model |

Before the first `pnpm e2e`, run `pnpm exec playwright install chromium`. All automated tests run on your computer and need no API key.

`pnpm eval` calls a paid service with your own key. Copy `.env.example` to `.env.local` for it. Run it when you change a prompt in `src/core/prompt`, and include the scores from before and after in your pull request.

## Where things are

| Folder | Contents |
| --- | --- |
| `entrypoints` | The background worker, the content script and the popup, settings and vocabulary pages |
| `src/core` | Prompts, parsing, glossary and text rules. No browser or network access |
| `src/content` | What runs in the page: finding text, showing translations, selection, side by side, video subtitles |
| `src/background` | Engines, translation jobs, sign-in, tabs and the cache |
| `src/shared` | Types and the checked messages between the page and the background |
| `src/storage` | Settings, credentials, vocabulary and backups |
| `src/ui` | Styles and helpers shared by the extension's own pages |
| `site` | The product page: its texts in English and Chinese, template and styles |
| `tests` | Unit tests, browser tests and the pages they open |

ESLint enforces the borders between these folders. In particular, a content script makes no network requests: only the background talks to a provider. It also runs on `http://` pages, where some browser features do not exist.

## Pull requests

- Add a test that fails without your change. Use `tests/unit` for logic and `tests/e2e` for anything a reader sees in a page.
- Write test pages yourself. Do not copy text, images or markup from a real site or document. See [the test page list](tests/fixtures/pages/README.md).
- Never commit API keys, private addresses, or text from pages that are not public.
- Describe what changes for the reader, and add a line to [the changelog](CHANGELOG.md) under the version in progress.
- Keep the public `key` in `wxt.config.ts` as it is. It fixes the extension's ID, and people would lose their settings if it changed.

CI runs lint, types, unit tests and browser tests on every pull request.

## Releases

For maintainers:

1. Set the version in `package.json` and date its section in `CHANGELOG.md`.
2. Push the commit and wait for CI.
3. Push a tag with the same version, such as `v0.2.0`. The release workflow runs every check again, packs the ZIP and publishes it.

The [product page](https://yukunlabs.github.io/interlyn/) is then built from the released version and published by itself: download link, version, changes, languages, engines, shortcuts and pictures. Only the descriptions in `site/en.json` and `site/zh.json` are written by hand. Change them when a release brings something a new reader should know. To publish a correction between releases, run the **Product page** workflow on GitHub.
