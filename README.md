# Interlyn

Interlyn is a Chrome extension that translates web pages and online PDFs with selectable text. Read translations below each paragraph or side by side with the original. Select a word to look it up in context.

<img src="docs/images/popup.png" alt="Interlyn toolbar with Inline and Side by side reading modes" width="225">

## Install

1. [Build from source](#build-and-test) or [unpack a shared Chrome ZIP](public/INSTALL.txt).
2. Open `chrome://extensions`, enable **Developer mode** and click **Load unpacked**. Select the folder containing `manifest.json`.
3. In **Settings**, connect ChatGPT, Anthropic or an OpenAI-compatible service. Choose your target language and click **Test connection**.

Open an article or PDF, then choose **Inline** or **Side by side** from the Interlyn toolbar.

## Build and test

Use Node.js 24 or later and pnpm 12.23.0.

```sh
git clone https://github.com/yukunlabs/interlyn.git
cd interlyn
pnpm install --frozen-lockfile
pnpm build
```

Load the resulting `dist/interlyn-chrome-mv3` folder in Chrome. Run `pnpm test` for the unit tests.

## Privacy

Interlyn sends the text you translate and its context directly to your chosen provider, including text from signed-in pages. Credentials, cached translations and saved words are stored in your browser. [Privacy details](docs/privacy.md)

[MIT License](LICENSE)
