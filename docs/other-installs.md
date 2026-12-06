# Other Installation Methods

Use these when the [Home Assistant app installation](../README.md#start-here) is not available. The integration on the station side is still required.

## Local App on Home Assistant OS

From an authorized checkout on your computer, export the app and copy the resulting directory to `/addons/c300x_dashboard` on the HA host:

```sh
node scripts/export-local-app.mjs /tmp/c300x_dashboard
```

Refresh the app store, install the renderer under **Local apps**, then follow [Connect the station](../DOCS.md#connect-the-station). Do not place it in `custom_components`.

## Docker

The same image runs on any `aarch64` or `amd64` host, also one without Home
Assistant. Options come from `RENDERER_<OPTION>` variables (or a
`/data/options.json`); outside the app the Home Assistant address and a
long-lived access token are needed. `RENDERER_DASHBOARDS` takes one or more
paths separated by spaces:

```sh
docker build -t c300x-dashboard .
docker run -d --name c300x-dashboard --restart unless-stopped \
  -p 8564:8564 -p 8565:8565 \
  -e RENDERER_HA_URL=http://192.0.2.10:8123 \
  -e RENDERER_ACCESS_TOKEN=your-long-lived-access-token \
  -e RENDERER_DASHBOARDS=/dashboard-door/display \
  c300x-dashboard
```

This example is view-only. Enter the stream and still addresses in Page 0 and
leave the touch address empty. For automatic [secure touch](secure-touch.md),
install the Home Assistant app instead. The integration configures that app
through Supervisor; it cannot provision a standalone container or Node process.

For a standalone installation the image reads its configuration, then runs
Node, Chromium, FFmpeg and go2rtc as `renderer`. You can start it directly
with `--user 10001` if that user can read your options. In the Supervisor app,
only sign-in through Supervisor's root-only socket needs a root parent; its
media processes still run as `renderer`. The app needs no shared config folder.

## Node on a PC

Node 22 or newer, with Chromium or Google Chrome, FFmpeg with libx264
(`ffmpeg`, `ffprobe`) and [go2rtc](https://github.com/AlexxIT/go2rtc):

```sh
RENDERER_HA_URL=http://192.0.2.10:8123 \
RENDERER_ACCESS_TOKEN=your-long-lived-access-token \
RENDERER_DASHBOARDS=/dashboard-door/display \
RENDERER_GO2RTC=/path/to/go2rtc \
node src/main.js
```

`node src/main.js --check-config` checks the options, `--selftest` renders a
built-in page through the whole pipeline and checks the stream. Programs are
found on the usual paths or set with `RENDERER_CHROMIUM`, `RENDERER_FFMPEG`,
`RENDERER_FFPROBE` and `RENDERER_GO2RTC`.

Use the numeric LAN IPv4 address of this renderer host when entering the addresses in the integration.
