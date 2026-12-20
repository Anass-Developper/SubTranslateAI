# Contributing to SubTranslateAI

Thanks for helping make local bilingual subtitles more reliable.

## Before opening an issue

- Search existing issues first.
- Use the bug template and attach the copied diagnostic report when relevant.
- Remove usernames, file paths or subtitle text you do not want to share.
- Never publish API keys, tokens, full copyrighted subtitle files or account information.

## Development setup

You need Rust, Node.js 22 or newer and the Microsoft C++ build tools.

```powershell
git clone https://github.com/Anass-Developper/SubTranslateAI.git
cd SubTranslateAI
npm ci
npm run engine
npm run check
```

Tests need neither a model nor a graphics card. For a live test, start the app, download a model, then load `extension/dist` in `chrome://extensions`.

## Pull requests

1. Keep each pull request focused on one problem.
2. Add or update tests for behavior changes.
3. Run `npm run check` before submitting.
4. Explain user-visible changes and any security or privacy impact.
5. Use only original, synthetic or freely licensed subtitle samples.

By submitting a contribution, you agree that it is licensed under Apache-2.0, as described in the repository license.

Good first contributions include documentation fixes, synthetic subtitle fixtures, accessibility improvements and isolated website-adapter fixes.
