# Core library

The core implementation owns this directory. It uses only Node.js built-ins:

- `index.mjs`: `run()` pipeline, Cordis `apply()` and CLI entry.
- `config.mjs`: defaults, environment overrides and validation.
- `fetcher.mjs`: Wechat2RSS HTTP fetch and RSS 2.0 parsing.
- `selector.mjs`: LLM prompting, selection parsing and title-only fallback.
- `publisher.mjs`: OneBot forward-message rendering and delivery.
- `state.mjs`: link-based daily deduplication and atomic state writes.
- `errors.mjs`: shared domain error classes and stable error codes.

See the repository README for configuration and public API documentation.
