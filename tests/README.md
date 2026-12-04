# Tests

- `unit/`: isolated config, parser, selector, publisher and state behavior.
- `integration/`: module and Cordis integration contracts.
- `e2e/`: end-to-end workflows; external services must be explicitly mocked or
  enabled rather than contacted unintentionally.

Run all suites with `npm test`. Tests use Node.js's built-in `node:test` runner;
no test framework installation is needed. Real external-service smoke tests
should remain separate and opt-in.
