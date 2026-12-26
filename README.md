# Interlyn

Read web pages and PDFs in two languages. Interlyn is a Chrome extension that translates a page with the language model you choose, and keeps the original in view. It reads the whole page first, so that terms and names stay the same from the first paragraph to the last.

[Website](https://yukunlabs.github.io/interlyn/) · [Download](https://github.com/yukunlabs/interlyn/releases/latest)

<img src="docs/images/inline.png" alt="An English article with a Chinese translation below each paragraph" width="620">

- **Inline**: a translation below each paragraph.
- **Side by side**: the original on the left, the translated page on the right. Both scroll together, and pointing at a sentence highlights it on the other side.
- **PDFs**: online PDFs with selectable text, in both views.
- **YouTube**: subtitles in two languages. Point at a word to find it in the other language, or click it for its dictionary entry.
- **Selected text**: translate a passage, or open a dictionary entry for a word as it is used in that sentence.
- **Vocabulary**: save words with their sentence, listen to them, and export them for Anki.
- **Glossary**: decide how a term is translated, on every site or on one.
- **Learning mode**: translations stay blurred until you hover over a paragraph.

<img src="docs/images/side-by-side.png" alt="The same article side by side: English on the left, Chinese on the right" width="820">

## Install

You need Google Chrome on a computer, and one of the [translation engines](#connect-a-translation-engine) below.

1. Download `interlyn-<version>-chrome.zip` from [Releases](https://github.com/yukunlabs/interlyn/releases) and extract it to a folder you can keep. You can also [build it from source](#build-from-source).
2. Open `chrome://extensions` and turn on **Developer mode**.
3. Click **Load unpacked** and select the folder that contains `manifest.json`.

Settings open by themselves the first time. To keep Interlyn in the toolbar, click Chrome's puzzle icon and pin it.

**Updating**: replace the files in the same folder, click **Reload** on Interlyn's card in `chrome://extensions`, and refresh the pages you have open. Your settings and words stay. Turn on **Check for updates** in Settings to see new releases in the popup.

## Connect a translation engine

Choose one in Settings, then click **Test connection**.

| Engine | What you need |
| --- | --- |
| ChatGPT subscription | An eligible ChatGPT plan. Click **Continue with ChatGPT** and sign in. No API key |
| OpenAI-compatible API | The base URL, API key and model of a service such as OpenAI, DeepSeek or OpenRouter, or of a model on your own computer, for example with Ollama |
| Anthropic | An Anthropic API key and a Claude model |

Your provider may charge for what you translate. Settings show the tokens used and let you set a daily limit. Interlyn translates only what is near the screen, and reopening a page uses its saved translations.

<img src="docs/images/settings.png" alt="Interlyn settings with a model running on this computer" width="560">

## Use

Choose your language under **Translate into**: Chinese (simplified or traditional), English, Japanese, Korean, French, German, Spanish, Portuguese, Russian, Italian or Vietnamese. Then open an article in another language and click Interlyn in the toolbar.

<img src="docs/images/popup.png" alt="The Interlyn popup with Inline and Side by side" width="300">

| Keys | Action |
| --- | --- |
| <kbd>Alt</kbd>+<kbd>T</kbd> | Translate inline, or show the original |
| <kbd>Alt</kbd>+<kbd>S</kbd> | Open or close side by side |
| <kbd>Alt</kbd>+<kbd>L</kbd> | Turn learning mode on or off |

On a Mac, <kbd>Alt</kbd> is <kbd>Option</kbd>. You can change these keys, and set one for selected text, at `chrome://extensions/shortcuts`.

Under **This site** in the popup, you can always or never translate a site. To change a term, select it in a translation and choose **Edit term**. Pages that are open follow the change.

### YouTube subtitles

Open a video that has captions and click the Interlyn button in the player's controls. The original appears with its translation below. Click the button again to turn subtitles off. Your choice is kept for the next video.

Click a word, or drag over several, to pause and see what they mean there. Under **YouTube subtitles** in Settings you can choose a font or hide the button.

Subtitles are translated a little ahead of what you watch, and use more tokens than an article of the same length, because the words of both languages are also matched.

## If something does not work

- **The popup asks you to reload the page.** Refresh it. This can happen on pages that were open while Interlyn was updated.
- **The popup shows a problem with the engine.** Open Settings and click **Test connection**. The message says what to correct.
- **The page is not translated.** Interlyn skips pages that are already in your language. Check that the site is not set to **Never translate**, and that Chrome allows Interlyn on it.
- **A video has no subtitles.** Interlyn translates captions that YouTube has. It cannot listen to the sound, so a video without captions, or a live one, stays as it is.
- **Side by side closes by itself.** Some pages keep replacing their own text. Use **Inline** there.

Text in images, scanned PDFs and password-protected PDFs cannot be translated. Code blocks stay as they are. Chrome does not let extensions work on its own pages or in the Chrome Web Store.

If that does not help, [open an issue](https://github.com/yukunlabs/interlyn/issues). Issues are public, so leave out API keys, private addresses and private text.

## Privacy

Interlyn has no server and no analytics. The text you translate and its context go from your browser straight to the provider you chose, including text from pages you are signed in to. API keys, saved translations and words stay in your browser. [Privacy policy](docs/privacy.md)

## Build from source

You need Node.js 24 or later and pnpm 12.23.0.

```sh
git clone https://github.com/yukunlabs/interlyn.git
cd interlyn
pnpm install --frozen-lockfile
pnpm build
```

Load `dist/interlyn-chrome-mv3` in Chrome as described above. [Contributing](CONTRIBUTING.md) explains the tests and the structure of the code.

[Changelog](CHANGELOG.md) · [Security](SECURITY.md) · [MIT License](LICENSE)
