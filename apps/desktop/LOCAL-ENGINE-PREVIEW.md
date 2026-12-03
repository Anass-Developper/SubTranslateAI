# Source-only light engine preview

This experimental source launch option does not change packaged builds. The standard
Hy-MT2 7B model remains the default. Do not treat this implementation as a pass
for translation quality or Windows installer validation. This source preview
needs the matching Hy-MT3 provider adapter (raw translate prompts).

1. In a source checkout, run `npm ci` and `npm run build:desktop`.
2. Run `npx --no-install electron apps/desktop --local-engine-preview`.
3. On the first screen, select **Light · Hy-MT3 1.8B (experimental)**. Confirm
   **Apply and restart**. This switches the local server's model and its
   per-engine database. It does not start a download or delete the other
   model's cache.
4. Choose **Install the local engine** to download Tencent's official
   [Hy-MT3 1.8B Q4_K_M GGUF](https://huggingface.co/tencent/Hy-MT3-1.8B-GGUF)
   (about 1.35 GB for the model; the runtime also needs some disk space).
5. If results are poor or unavailable, use the same control to return to
   **Standard**, or launch without the preview flag.

The same loopback-only Ollama endpoint is used in each profile. There is no
remote API mode or automatic cloud fallback. The source SRT CLI remains pinned
to the existing standard model and refuses to use this preview profile.
