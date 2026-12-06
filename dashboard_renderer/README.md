# C300X Dashboard Renderer

**Shows a Home Assistant dashboard on the display of a BTicino Classe 300X.**

The app renders a dashboard of your choice in its own headless browser and
offers it as an H.264 stream over RTSP, a still picture over HTTP and authenticated touch over
HTTPS: the three addresses of the **HA dashboard page** of the
[BTicino C300X integration](https://github.com/memphi2/ha-bticino-c300x)
(firmware `1.7.19` and `2.0.2`). Touches on the display reach the dashboard
as real touches: tap, long press and scroll.

Choose a dashboard in the app, then enable and save **Page 0: HA dashboard**
in the station integration. No separate dashboard login is needed: the app
signs in through Supervisor unless you supply a dedicated user's token.
The picture and stream have no login, so use the
app on a trusted local network only and read [Security](../DOCS.md#security).

[Documentation](../DOCS.md) · [Changes](../CHANGELOG.md)

Unofficial community project, not affiliated with BTicino. Provided as is,
without warranty; use at your own risk.
