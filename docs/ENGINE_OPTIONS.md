# Translation engine options

## Local: keep the current default

Hy-MT2 7B remains the default. The Hy-MT3 1.8B Q4 experiment uses Tencent's
[official GGUF](https://huggingface.co/tencent/Hy-MT3-1.8B-GGUF/tree/main) (about
1.35 GB, versus [4.62 GB for the existing GGUF](https://huggingface.co/tencent/Hy-MT2-7B-GGUF/tree/main)).
Download size is not a measurement of memory, latency or translation accuracy.
The experimental desktop selector is [source-only](../apps/desktop/LOCAL-ENGINE-PREVIEW.md).

On the tested Ollama import, the automatically converted Hy-MT3 template
discarded the user line. The dedicated local profile uses Tencent's
[original tokenizer template](https://huggingface.co/tencent/Hy-MT3-1.8B/blob/main/chat_template.jinja)
instead of relying on that conversion. It uses only the official local model
and a separate desktop cache. It never switches to a remote service.

## A cloud option is a separate product decision

A low-end PC could use an opt-in provider without downloading model weights.
Do not silently forward text from Local mode. A prototype should clearly name
the provider and the information sent, submit subtitle text and selected
language only, and use no account key embedded in the browser or desktop
bundle. Keep local-only cache/diagnostics and cloud accounting separate.
Do not send video, video URLs, account identifiers, or browsing history to
a provider just to translate a subtitle line.

Compare a bring-your-own-key test with a later, rate-limited service and prepaid
usage. Do not promise unlimited translation before verifying the true cost per
hour, quality, abuse limits, and what the provider stores. Google Cloud Translation
[NMT pricing](https://cloud.google.com/translate/pricing) illustrates the economics:
800 cues at 45 billable characters each is 36,000 characters, about $0.72 for one
target or $1.44 for two at $20 per million billable characters **after** the free
credit, excluding tax and service costs. Actual cues, source languages and cache
hits vary. [Provider data handling](https://docs.cloud.google.com/translate/data-usage)
must be disclosed before any user sends text.

This change does not add a cloud service, billing, accounts, or a paywall.
