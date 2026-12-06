# Changes

## Unreleased

- Signs in through the local Supervisor socket when available.
- The RTSP port accepts viewers, not publishers. An idle connection no longer
  holds up a renderer restart.
- A mistyped touch credential leaves the stream and still picture available.
  Save Page 0 again to enable encrypted touch.

## 0.1.0

- Shows a Home Assistant dashboard on the display of a
  BTicino Classe 300X as an H.264 stream over RTSP, with a still picture and
  authenticated touch input over HTTPS.
- Shows up to 10 dashboards: a sideways swipe on the display switches between
  them, with one dashboard touches reach it as they are.
- The browser never leaves the dashboards: a swipe does not go back in its
  history, and a link elsewhere brings the dashboard back.
- Signs in through the Supervisor without a token of its own; a long-lived
  access token is optional in the app.
- The encoder runs while someone watches, or all the time.
