# Contributing

Contributions are welcome through pull requests.

- **License.** Contributions are accepted under the project's
  [Apache License 2.0](LICENSE), as its section 5 describes. There is no
  contributor license agreement.
- **No vendor material or secrets.** Do not submit firmware, vendor documents,
  device backups, access tokens or addresses of a real installation.
- **Working on the code.** Node 22 or newer, no runtime dependencies.
  `npm ci` installs the linter; `npm run lint` and `npm test` must pass. The
  pipeline test needs Chromium, FFmpeg and go2rtc:
  `RENDERER_INTEGRATION=1 RENDERER_GO2RTC=/path/to/go2rtc npm test`.
  Every option lives in `src/options.js`; the app's `config.yaml` and both
  translations follow it, and `tests/options.test.mjs` checks that they do.
- **Security.** Report a vulnerability privately as [SECURITY.md](SECURITY.md)
  describes, not in a public issue.
