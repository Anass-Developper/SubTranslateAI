<p align="center"><img src="brand/logo.svg" alt="" width="104"></p>
<h1 align="center">SubTranslateAI</h1>
<p align="center">Two-language subtitles for any video, translated on your own computer.<br>
<a href="docs/README.fr.md">Lire en français</a></p>

SubTranslateAI shows one or two languages under the video you are watching: the first in yellow, the second in cyan. If the video has no subtitles, it listens and writes them. Nothing is sent to a cloud service, and there is no account, API key or subscription.

> Version 2 is an alpha, rewritten from scratch in Rust. Version 1 is still on the [releases page](https://github.com/Anass-Developper/SubTranslateAI-Releases/releases/latest).

## What it does

- **Translates existing subtitles** in Chrome and Edge, ahead of playback when the full track is readable.
- **Listens to videos without subtitles** and writes the translation a moment after each sentence.
- **Writes subtitle files** from a video, an audio file, or an SRT, VTT or ASS file.
- **Helps you learn**: replay a line, skip to the next, keep a line for later and export to Anki. Chinese can show pinyin.
- **44 languages**, in any pair.

Dedicated support exists for YouTube, Netflix, Prime Video, Canal+, Apple TV+, Paramount+, HBO Max and Bilibili. Other HTTPS sites can be enabled one by one.

## Install

On a Mac, follow [docs/MAC.md](docs/MAC.md) (in French). On Windows, you need Windows 10 or 11 (x64), Chrome or Edge 116+, and about 3 GB of free space. A graphics card with 4 GB of memory or more is recommended; without one, translation works but is slow.

1. Build the installer (below) and run it. Windows may warn that it is not signed.
2. In the app, download the translation model, and the listening model if you want it.
3. Open `chrome://extensions` or `edge://extensions`, turn on **Developer mode**, choose **Load unpacked** and select the folder shown by the app.

## Models

Measured on an RTX 3070, 8 GB. chrF compares a translation with a human reference; higher is better. The bench is in [`bench/`](bench).

| Model | Download | Graphics memory | Time per sentence | chrF |
| --- | ---: | ---: | ---: | ---: |
| Hy-MT3 1.8B (default) | 1.3 GB | 2.0 GB | 0.13 s | 70.3 |
| Hy-MT3 7B | 5.1 GB | 6.1 GB | 0.28 s | 78.4 |
| Hy-MT2 7B (version 1) | 4.6 GB | 5.5 GB | 0.26 s | 73.6 |

Listening uses Qwen3-ASR 0.6B (1.0 GB) or 1.7B (2.5 GB).

## Build it

You need [Rust](https://rustup.rs), Node.js 22+ and the Microsoft C++ build tools.

```powershell
npm ci
npm run engine      # downloads llama.cpp and checks it
npm run check       # lint, build, tests
npm run installer   # target/release/bundle/nsis
```

| Folder | Contents |
| --- | --- |
| `crates/core` | translation, listening, files, local server |
| `crates/cli` | `subtranslate` command line |
| `app` | Windows app (Tauri) |
| `extension` | Chrome and Edge extension |

## Limits

- Subtitles drawn into the picture cannot be read. Use listening instead.
- Listening does not work when a site blocks audio capture.
- Streaming sites change often. [Report a broken site](https://github.com/Anass-Developper/SubTranslateAI/issues/new?template=bug_report.yml).
- The app does not update itself yet.

[Privacy](docs/PRIVACY.md) · [Security](SECURITY.md) · [Contributing](CONTRIBUTING.md) · [Apache 2.0](LICENSE) · [Third-party notices](THIRD_PARTY_NOTICES.md)

Not affiliated with any of the video services named above.
