# Interlyn privacy policy

## What goes to your translation provider

When you translate a page, look up a selection or enable automatic translation for a site, Interlyn sends text directly from your browser to the model service you selected in Settings. This can include text from signed-in pages, such as a private message you translate. To preserve meaning, a page translation also sends the page's title, hostname and headings, up to 48,000 characters of its main text, earlier segments with their translations, and relevant glossary terms. Only parts near the screen are translated, but this context can cover the whole page. A selection is sent with its surrounding passage and the page title. Test connection sends a sample sentence.

Selection translation is on by default, so a small script runs on every website you open. It looks at the text you select and at the page's language inside your browser, and sends nothing until you press its button. You can turn it off in Settings.

On YouTube, a small script adds the Interlyn button to the player. It sends nothing until you turn subtitles on. They then stay on for the videos you open next, until you turn them off. While they are on, Interlyn has YouTube's player load the video's captions, reads them inside your browser, and sends the model service the video's title, its description and the text of its captions, with their translations to match words between the two languages. Clicking a word sends that word with the captions around it. Interlyn does not read or send the sound or the picture.

For an online PDF, your browser retrieves the document from its original address and extracts its text locally. The model service receives the extracted text and reading context. In HTML pages, the reader skips form controls, editable areas and code blocks when building its reading context.

You choose who processes the text. Options include a model running on your computer, an OpenAI-compatible service, Anthropic, and OpenAI through an eligible ChatGPT account. Hosted providers handle requests under their own terms and retention policies. Pronunciation, when you press Play, uses a browser or operating system voice. An online voice may send the word to its speech service.

## Credentials and local records

API keys are saved in this Chrome profile and sent to the configured service to authenticate requests. That includes the request for its list of models, made when you open the model field in Settings. ChatGPT sign-in sends OpenAI a random identifier for this installation. Interlyn keeps the returned app registration and session tokens locally, and displays the account email if OpenAI supplies it. Pending sign-in information is kept in session storage. You can remove an API key in Settings or sign out of ChatGPT there. Signing out deletes the session tokens. The random identifier and the app registration stay, so that signing in again does not create another registration.

Interlyn stores settings, site rules, cached translations and document context, whether subtitles are on, glossary terms, saved vocabulary, and usage records in this browser. Usage records can include the full page URL, time, model and token counts. Saving a word also saves its source sentence, title and URL, and for a video the moment it was said. In side-by-side mode, paired tabs exchange reading positions and paragraph highlights locally to keep the two views aligned. Settings backups and vocabulary exports can contain reading data. Settings backups exclude API keys, sign-in tokens and credentials in the authority or query of a provider address.

Clear cached translations in Settings. Removing the extension clears its local storage in that Chrome profile. Files you exported and data already received by a provider are subject to your own file management and that provider's policies. The optional daily update check contacts GitHub for public release information. It is off by default and sends no page content or provider credentials.

## Limited Use and contact

Interlyn uses this information to provide the reading features you select. Interlyn has no analytics endpoint and does not sell user data or use it for advertising. Interlyn's use and transfer of user data comply with the Chrome Web Store User Data Policy, including its Limited Use requirements. [Chrome Web Store Limited Use requirements](https://developer.chrome.com/docs/webstore/program-policies/limited-use)

For questions about this policy, contact the maintainers through the project's issue tracker. Issues are public. Please omit credentials, private URLs and private page content. [Interlyn support](https://github.com/yukunlabs/interlyn/issues)
