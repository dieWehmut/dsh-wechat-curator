# Scripts

- `build.mjs`: copies native ESM artifacts into `dist/`; no bundler required.
- `test.mjs`: runs unit, integration and e2e suites using `node:test`; forwarded
  arguments such as `--experimental-test-coverage` enable Node's coverage report.
- `publish.mjs`: runs a local `npm pack --dry-run` safety check only; it does not
  commit, tag, push or publish anything.
