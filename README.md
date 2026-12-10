# C300X Dashboard Renderer for Home Assistant (Unofficial)

[![Validate](https://github.com/memphi2/ha-c300x-dashboard/actions/workflows/validate.yml/badge.svg?branch=main&event=push)](https://github.com/memphi2/ha-c300x-dashboard/actions/workflows/validate.yml?query=branch%3Amain+event%3Apush)
[![Companion integration](https://img.shields.io/badge/companion-BTicino_C300X-0366d6?style=flat-square)](https://github.com/memphi2/ha-bticino-c300x)
[![License](https://img.shields.io/badge/license-Apache--2.0-blue?style=flat-square)](LICENSE)

Use your Classe 300X indoor monitor as a touch display for Home Assistant.
Show a dashboard you already use, or make a small one for the hallway. Tap a
light, scroll through a view, or swipe between the dashboards you selected.

<p align="center">
  <img src="docs/dashboard-example.webp" alt="The alternative display: a small Home Assistant dashboard in dark mode at 800×480 with tiles for device temperature and CPU, stair light, forwarding, video messages, ringer volume and mute, door unlock, text memos and answering machine" width="640">
</p>

**Example:** the alternative display. The monitor shows a dashboard you
choose at 800×480, its own resolution; here a small test dashboard in dark
mode. The app draws the view and streams it to the monitor.

**You need two parts.** This app runs on the Home Assistant host and draws
the dashboard. The [BTicino C300X/C100X integration](https://github.com/memphi2/ha-bticino-c300x)
adds the page to the **station display**. The app does not replace the
integration, install a station agent, or change the doorbell card in HA.

## Will It Work on My System?

| Check | What you need |
| --- | --- |
| Indoor monitor | Classe 300X with firmware **1.7.19** or **2.0.2**. This dashboard page is not offered on C300X 3.0.6 or Classe 100X. |
| Integration | Connect the station using the [Classe 300X setup guide](https://github.com/memphi2/ha-bticino-c300x/blob/main/docs/classe-300x/1-setup.md), then configure **Display → Display pages → Page 0: HA dashboard**. |
| Renderer host | Home Assistant with Supervisor on ARM64 or AMD64. The app builds locally during installation and needs internet for the build. No prebuilt renderer image is published. CI builds and tests both architectures; that is not a Pi 5 installation test. |
| Network | The station must reach the renderer over your LAN. No external URL, DNS name or port forwarding is needed. |

## Start Here

[![Add the C300X Dashboard Renderer app repository](https://my.home-assistant.io/badges/supervisor_add_addon_repository.svg)](https://my.home-assistant.io/redirect/supervisor_add_addon_repository/?repository_url=https%3A%2F%2Fgithub.com%2Fmemphi2%2Fha-c300x-dashboard)

1. **Install the renderer.** In **Settings → Apps → App store → ⋮ → Repositories**, add
   `https://github.com/memphi2/ha-c300x-dashboard`, then install **C300X Dashboard Renderer**.
   Install from the repository to receive version updates in Home Assistant. For a manually copied app, follow the [local app instructions](docs/other-installs.md#local-app-on-home-assistant-os) again when updating.
2. **Choose the view.** Open your dashboard in HA. Copy its path, for example
   `/dashboard-hallway/home`, into the app's **Dashboards** list. Save and
   start the app. **Open Web UI** should show a still picture of that view.
3. **Show it on the monitor.** In **Settings → Devices & services**, open
   **Configure** for the BTicino station. Under **Display → Display pages →
   Page 0: HA dashboard**, enable **Show the HA dashboard page**. Check the
   detected addresses and save. [Manual addresses and first-use checks](DOCS.md#connect-the-station)
4. **Try the display.** Open the HA page on the station. A still appears first,
   then the live dashboard. The small back button at the bottom left leaves
   the page. Turning Page 0 off restores the other configured display pages.

**Touch is enabled by default.** Enable Page 0 in the BTicino integration and save its detected addresses. With the matching agent, HA pairs encrypted touch, live video (RTSPS) and the still picture (HTTPS). Touch and pictures use separate keys; no manual key entry, SSH or certificate files are needed. See [monitor pairing](docs/secure-touch.md).
Anyone who
can reach the picture ports can still see the dashboard. The default Supervisor
sign-in has administrator rights. Use a dedicated non-admin HA user for touch,
restrict the ports to the station, or turn **Touch input** off for a read-only
display. Never expose the ports to the internet. [Sign-in and security](DOCS.md#sign-in)

## Guides

| I want to… | Go to |
| --- | --- |
| Connect the display or enter the addresses myself | [Connect the station](DOCS.md#connect-the-station) |
| Use several dashboards or adjust zoom and picture quality | [Touch and swipes](DOCS.md#touch) · [Options](DOCS.md#options) |
| Diagnose an installation failure, blank page or misplaced touch | [Troubleshooting](DOCS.md#troubleshooting) |
| Run the renderer without Supervisor | [Docker or Node on another host](docs/other-installs.md) |
| Set up door calls, cameras or locks | [BTicino integration and model guides](https://github.com/memphi2/ha-bticino-c300x#start-here) |

[Changes](CHANGELOG.md) · [Support](SUPPORT.md) · [Report a security issue](SECURITY.md) · [Contributing](CONTRIBUTING.md) · [License](LICENSE) and [notices](NOTICE)

Independent community project; not affiliated with BTicino, Legrand or Home Assistant.
