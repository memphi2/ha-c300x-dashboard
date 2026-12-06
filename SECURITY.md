# Security Policy

[README](README.md) · [Support](SUPPORT.md)

## Supported Versions

Security fixes target the newest release. See [SUPPORT.md](SUPPORT.md).

## Reporting a Vulnerability

Report suspected vulnerabilities through a private GitHub security advisory on
this repository. Please do not open a public issue for an unfixed
vulnerability. Include the renderer version, how it runs (Home Assistant app,
Docker or Node) and the smallest reproduction you have.

## Threat Model

The renderer shows a Home Assistant dashboard to a door station on the local
network. Read-only media and touch have different protections:

- **RTSP stream** (port 8564): anyone who reaches the port sees the dashboard.
- **Still picture** (port 8565, `/still`): the same picture over HTTP.
- **Authenticated touch** (port 8566, HTTPS only): authenticated using a station-specific TLS PSK.
  The renderer does not receive the maintenance credential.
  See [setup, credential rotation and client requirements](docs/secure-touch.md).
  HTTP never accepts touches.
  The authenticated monitor can operate
  every control on the dashboard, including locks and alarms.

What follows from that:

- Run it only on a trusted local network, never forwarded to the internet.
  Where possible, allow only the station's address to reach the renderer ports
  (firewall or VLAN), or turn off **Touch input** to make it view-only.
- Put only controls on the shown dashboard that anyone near the station may
  use. Prefer a dashboard made for the station.
- Sign in as a user with only the rights the dashboard needs. In the app,
  sign-in through the Supervisor uses the Supervisor's own Home Assistant
  user, which is an administrator; an access token of a non-admin user limits
  what the browser can do. A user-supplied access token signs that browser in.
  The Supervisor credential is not passed to Chromium. Neither token is logged.
- The browser runs without Chromium's sandbox (containers offer it no user
  namespaces); it is confined by the container, the app's AppArmor profile and
  an unprivileged user. It opens only the configured Home Assistant address.
- `/health` reports state only, no secrets.
