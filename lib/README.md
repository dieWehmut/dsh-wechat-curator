# Core library

- `index.mjs`: `run()` pipeline, Cordis `apply()` and CLI.
- `config.mjs`: DSH configuration schema and explicit opt-in settings.
- `fetcher.mjs`: bounded Wechat2RSS requests and RSS parsing using SAXes.
- `selector.mjs`: native Host LLM / optional HTTP model and extractive fallback.
- `publisher.mjs`: explicit OneBot delivery, using typed plain-text segments.
- `state.mjs`: link-based daily deduplication and atomic state writes.
- `http.mjs`, `text.mjs`, `errors.mjs`: bounded transport, untrusted text handling, domain errors.

See [the project README](../README.md) for configuration and operation.
