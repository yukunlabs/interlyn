# Security policy

## Report a vulnerability

Please report it privately: open the repository's **Security** tab and click [**Report a vulnerability**](https://github.com/yukunlabs/interlyn/security/advisories/new). Only you and the maintainers can read the report.

Please do not describe the problem in a public issue. If you cannot use the private form, open an issue that only says you have a security report, and we will arrange a private channel.

Helpful details are the Interlyn and Chrome versions, the steps that show the problem, and what an attacker could gain. Leave out real API keys, sign-in tokens and private page content, including in screenshots.

## Supported versions

Security fixes go into the latest release. Interlyn does not update itself. Turn on **Check for updates** in Settings to see new releases in the popup.

## What matters most

- An API key or ChatGPT sign-in token reaching a website, another extension or the wrong service.
- A website reading translations, saved words or settings, or starting translations that the reader did not ask for.
- Page or model text running as code, or being inserted as HTML that the page did not contain.
- Reading text being sent anywhere other than the chosen provider.

[The privacy policy](docs/privacy.md) lists what Interlyn stores and sends by design.
