# Changes

## 0.1.8

- **Alarm dashboard path** is now visible directly below **Dashboards**,
  even when empty. Leave it blank to keep the shortcut disabled.

## 0.1.7

- The monitor's Alarm button can open a separate Home Assistant view.
  Set **Alarm dashboard path** to a path such as `/lovelace/alarm`.
  Back or a sideways swipe returns to the previous dashboard.

## 0.1.6

- A flick on the monitor keeps the page scrolling after the finger lifts and
  slows down like on a phone. The next touch stops it.
- The `dark` and `light` themes apply again on Home Assistant 2026.12, even
  when the signed-in user saved another theme in the profile. The profile
  stays unchanged.

## 0.1.5

- The monitor's round back button on Page 0 goes back one page in the
  dashboard first and leaves Page 0 only when there is nowhere to go back.
  Holding it leaves Page 0 at once. Needs the BTicino C300X/C100X
  integration 3.4.1.
- Swiping down from the top of the monitor goes back one page on every
  dashboard view, and on Energy and History. The swipe is easier to hit: it
  may start anywhere in the top part of the picture, and a short swipe is
  enough.

## 0.1.4

- Page 0 can now show encrypted live video (RTSPS) and still pictures (HTTPS).
  Save the detected secure addresses in Page 0 to pair the monitor.
  No manual key entry is needed.
- After pairing, HTTP still serves the health check but no dashboard pictures.

## 0.1.3

- On the Energy or History panel, swipe down from the top edge of the monitor
  to return to the last dashboard view without reloading it.
- HTTPS connections to Home Assistant verify its certificate and hostname.

## 0.1.2

- Links to Home Assistant's Energy and History panels stay open on the monitor.
- The dashboard uses the signed-in HA user's language, with the configured HA
  language as a fallback.

## 0.1.1

- Signs in through the local Supervisor socket when available.
- The RTSP port accepts viewers, not publishers. An idle connection no longer
  holds up a renderer restart.
- A mistyped touch credential leaves the stream and still picture available.
  Save Page 0 again to enable encrypted touch.
- If the stream resolution does not match the monitor's touch coordinates,
  the dashboard stays view-only to prevent taps on the wrong control.
- The browser memory limit uses the same measurement with either sign-in method.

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
