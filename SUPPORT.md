# Support Policy

[README](README.md) · [Security](SECURITY.md)

## Supported Release Line

Fixes target the newest release; betas are for testing. Use the newest version
before reporting a problem. The renderer is maintained by
[@memphi2](https://github.com/memphi2), listed in CODEOWNERS. Use
[GitHub issues](https://github.com/memphi2/ha-c300x-dashboard/issues) for
support and bug reports; follow [the security policy](SECURITY.md) for
vulnerabilities.

## Compatibility Baseline

- Display: BTicino Classe 300X with the
  [BTicino C300X integration](https://github.com/memphi2/ha-bticino-c300x) and
  its **HA dashboard page** (firmware `1.7.19` and `2.0.2`).
- Home Assistant app: `aarch64` (for example a Raspberry Pi 5) and `amd64`.
- Docker: the same image on any `aarch64` or `amd64` host.
- Node: `22` or newer with Chromium (or Google Chrome), FFmpeg with libx264 and
  go2rtc installed.

## What to include in a report

The renderer version, how it runs, the log at level `debug` (it contains no
tokens), the answer of `http://HOST:8565/health`, and what the display shows.
