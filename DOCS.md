# Using the C300X Dashboard Renderer

[Start here](README.md#start-here) · [BTicino station integration](https://github.com/memphi2/ha-bticino-c300x) · [Troubleshooting](#troubleshooting)

## Connect the Station

1. In the app's **Configuration**, enter your dashboard view paths under
   **Dashboards**. Use the part after your HA host, e.g. `/dashboard-hallway/home`.
   The first entry opens at startup. Save and start (or restart) the app.
2. Select **Open Web UI**. This is a **still picture**, not an interactive
   browser. If it shows a login page or the wrong view, fix that here first.
3. In the **BTicino integration**, choose **Configure → Display → Display pages →
   Page 0: HA dashboard**. Enable **Show the HA dashboard page**. When the
   integration detects the installed app it fills in the addresses with the
   host's LAN IPv4 address and mapped ports. Check and save them. Reopen and
   save this form if the host address or port mapping changes.
4. Open the HA page on the station. The still is shown until the live picture
   arrives. While Page 0 is enabled it replaces the other HA display pages;
   disabling it brings them back without deleting them.

**Manual setup (view only):** If the renderer runs outside Supervisor, enter
its **numeric LAN IPv4** in the two picture addresses and leave **Touch
address** empty. For example, if the renderer is at `192.0.2.10`:

| Integration field | Example with default ports | Purpose |
| --- | --- | --- |
| Stream address | `rtsp://192.0.2.10:8564/dash` | Live 800×480 dashboard |
| Still picture address | `http://192.0.2.10:8565/still` | First picture before the stream is ready |

Replace the example IP with your host's address, **not** the station's IP
or `localhost`. For touch, use the installed Supervisor app, leave **Touch
input** on, and save the detected addresses in Page 0. HA checks the
connection from the monitor before saving touch. [Move touch to another monitor](docs/secure-touch.md#change-monitors).

## Touch

Touches on the display reach the dashboard as real touches: tap, long press,
scroll and sideways swipes, passed on as they are. A flick keeps the page
scrolling after the finger lifts and slows down like on a phone; the next
touch stops it.
Use **800×480** for touch. Other picture sizes are view-only, even for an
already paired monitor. Returning to 800×480 keeps the existing pairing.

With more than one entry in **Dashboards**, a sideways swipe shows the next
dashboard (finger from right to left) or the previous one (left to right);
after the last comes the first again. The stream goes on while the dashboard
changes. A swipe counts when the finger moves at least 120 pixels clearly
sideways within a second; the dashboard does not get it, nor a shorter or
slower sideways move. Taps, long presses
and vertical scrolls work as before, and a sideways drag that starts on a
slider, a switch, a color picker, a sideways scrolling card or in an open
dialog stays with that control. With one dashboard a sideways swipe goes to
the dashboard as it is.

After a tap opened another view or the Energy or History panel, swipe down
from the top of the monitor (the top 72 pixels) to go back one page. A short
swipe is enough. A scroll that starts farther down stays on the page, and on
the page the dashboard started with the swipe reaches the page as before.
The monitor's round back button also goes back one page first; where there
is no page to go back to, it leaves the dashboard page as before. The way
back holds the last 20 pages and starts again when a sideways swipe changes
the dashboard or the dashboard is loaded again.

The browser stays on the configured dashboards or the Energy and History
panels. If the page goes anywhere else, for example through a link to
another dashboard, to the settings or to another site, the app opens the
dashboard it showed before again.

## Sign-in

The rendered dashboard uses the signed-in Home Assistant user's language.
Without a profile language, it uses Home Assistant's configured language
when available.

Leave **Access token** empty to show the dashboard as the Supervisor's
Home Assistant user. Nothing needs to be copied. The renderer connects
through Supervisor's private local socket. On older installations without
that socket it uses the app's Supervisor token instead; Chromium does not
receive that token.

The Supervisor's user is an administrator. Anyone at the configured monitor
can operate the dashboard with that user's rights.

Set an **Access token** (your profile, **Security**, long-lived access token)
to show the dashboard as that user instead. Make a user without administrator
rights for the station, sign in as it once, and create the token there. Use
such a token when:

- touch input is on and devices or people you do not fully trust share the
  network with the ports,
- the dashboard links to other dashboards or to settings,
- a camera card stays empty (the Supervisor passes no endless MJPEG streams),
- Home Assistant serves HTTPS or another port: then also set **Home Assistant
  address**. For HTTPS, use the hostname on a certificate the renderer can
  verify. Untrusted or mismatched certificates are not accepted.

The token stays in the renderer's own browser and never appears in the log.

## Security

Before pairing, anyone who can reach the media ports can see the dashboard.
With a matching integration and station agent, saving the detected RTSPS and HTTPS
addresses pairs the live video and still image. Only the paired monitor can open
them; **Open Web UI** no longer shows a plaintext picture. The HTTP health check
continues to work. Touch uses a different key. Follow [Secure touch](docs/secure-touch.md).

- Use the app only on a trusted local network; never forward the ports to the
  internet.
- Show a dashboard with only the controls anyone at the station may use.
- Limit who reaches the ports (firewall, VLAN) or turn **Touch input** off.
- In **Network** you can change the host ports. Keep both picture ports open
  for Page 0: the integration needs the still address and the stream address.
  Touch uses its own HTTPS port.

## Options

Every option has a description in the app's **Configuration** tab. In short:

| Option | Default | Meaning |
| --- | --- | --- |
| Dashboards | `/lovelace/0` | Paths of the views to show (1 to 10); the first at the start, a sideways swipe changes. |
| Alarm dashboard path | Empty | Enter the path of the Home Assistant view for the monitor’s Alarm button, for example `/lovelace/alarm`. Paired touch is required. Leave this path out of **Dashboards** to keep it out of the swipe rotation. Back or a sideways swipe returns to the previous dashboard. |
| Home Assistant address | empty | Only for HTTPS, another port, or outside the app. |
| Access token | empty | Sign in as a user of your choice. |
| Theme | `dark` | `dark`, `light` or `configured` (the user's theme). `dark` and `light` apply even when the signed-in user saved another theme in the profile; the profile stays unchanged. |
| Address query | empty | Text after `?`, for example `kiosk`. |
| Hide the sidebar / the header, Header height | on / on / 56 | The top bar is cut out of the picture; touches are moved to match. |
| Picture width, height, Zoom | 800, 480, 1 | Size of stream and still; zoom of the page. |
| Frame rate, Bit rate, Rate buffer | 15, 3000, 0 (= bit rate) | Stream settings. |
| Key frame interval, Encoder preset | 0.5 s, `medium` | Recovery time after a lost packet; x264 quality. |
| Capture quality, Still picture format and quality | 92, `png`, 90 | Picture quality inside the renderer and of the still. |
| Touch input | on | Leave on for the configured station, or switch off to use the monitor as a display only. |
| Monitor identifier / Touch credential | managed | Home Assistant sets these when saving Page 0. No manual key entry is needed. |
| Encode all the time, Encoder stop delay | off, 30 s | When the encoder runs. |
| Reload after an update, Reload interval | on, 0 | When the dashboard is loaded again. |
| Browser memory limit | 1024 MiB | Restarts Chromium when its process tree exceeds this amount of resident anonymous memory. |
| Stream path, Log level | `dash`, `info` | |

The image uses ports 8564 (RTSPS when paired, otherwise RTSP), 8565 (health;
also pictures before pairing), 8566 (HTTPS touch) and 8567 (paired HTTPS
pictures). Change the host ports in **Network**, then save Page 0 again.

## What runs

One Node process starts and watches three programs: Chromium (the dashboard),
FFmpeg with x264 (the encoder, while someone watches) and go2rtc (the RTSP
server, local to the app). A program that ends is started again, waiting longer
after each quick failure. The dashboard is loaded again when Home Assistant
comes back after a restart, after an update and after a page error; the
browser is restarted when it stops answering or uses more than its memory
limit.

Measured on a desktop PC (AMD Ryzen 7 3800X) with a Home Assistant
dashboard, in % of one core: the browser about 0 % while the dashboard rests
and about 20-25 % while it scrolls; the encoder about 10 % at rest and 15-18 %
while scrolling. That run reported about 520 MB for the browser and 45 MB for
the encoder under the previous memory accounting; those are not baselines
for the current limit.
A touch shows on a player about 0.25 s later. A Raspberry Pi 5 has not been
measured yet.

## Health

`http://HOST:8565/health` answers `200` while the browser and the RTSP server
run, otherwise `503`, with the page state (`starting`, `loading`, `ready`,
`login`, `error`), the dashboard shown (`dashboard_index` from 0 in the order
of **Dashboards**, `dashboard_path`), whether the encoder runs, the number of viewers, the
browser's memory, the restarts of each program, and how often the page left
the dashboard and was brought back (`dashboard_returns`, with the last place
in `last_left_to`).

`browser_memory_mb` and the restart limit use the same measure for both
token and socket sign-in: the sum of Linux `RssAnon` for Chromium and its
descendants, in MiB. This excludes file-backed pages and shared-memory
mappings. It is not the whole app's RAM usage: Node, FFmpeg and go2rtc are
outside the browser budget.

## Troubleshooting

- **Install returns to Install without an app log:** open **Settings → System → Logs**, select **Supervisor** and look at the time of the install. The app builds on the host; a failed build happens before the renderer can write its own log. Include the first build error in a support report, not any access tokens.
- **No Page 0 in the integration:** check the indoor monitor firmware and the installed integration version against [Will it work on my system?](README.md#will-it-work-on-my-system). Installing or restarting the renderer cannot add a missing display feature.

- **The still shows a login page** (log: *Home Assistant asks for a login*):
  the Supervisor sign-in did not work or the token is wrong. Set an access
  token and, for HTTPS, the Home Assistant address.
- **The display shows the still but no stream**: check that the station can
  reach port 8564 and that the stream address uses the host's IPv4 address.
- **A link to another dashboard or to the settings does nothing**: the app
  keeps the page on the configured dashboards and the Energy and History
  panels (see **Touch**). Add another dashboard to **Dashboards** to allow
  links to it.
- **Touches land in the wrong place**: set **Header height** to the height of
  Home Assistant's top bar, or turn off **Hide the header**.
- Set **Log level** to `debug` for every touch and program message.
