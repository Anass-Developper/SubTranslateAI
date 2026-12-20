# Privacy

Subtitles, audio, files and saved lines are processed on your computer. SubTranslateAI has no account, analytics, advertising or telemetry.

## What stays on your computer

- The extension talks only to the app, at `127.0.0.1:47841`. The app refuses requests from websites, from other extensions and from other computers.
- Tab audio is captured only after you choose **Listen to this video**. It is not written to disk.
- Translations, saved lines (with the video title and address) and settings are kept in a local database. You can clear translations and delete saved lines in the app.

## What uses the internet

- Downloading a model contacts Hugging Face, which sees your IP address like any website you visit.
- Nothing else. The app works offline once the models are installed.

## Browser permissions

| Permission | Why |
| --- | --- |
| Video sites listed in the manifest | read their subtitles and show the translation |
| Other HTTPS sites (optional) | only the ones you enable |
| `tabCapture`, `offscreen` | listen to the tab you choose |
| `activeTab`, `scripting` | show subtitles in that tab |
| `storage` | remember your settings |
