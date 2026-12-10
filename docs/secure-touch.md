# Secure monitor touch

In the BTicino integration, open the display settings, enable **Page 0** and save.
Home Assistant configures the installed renderer and asks the monitor agent to
verify the connection without tapping the dashboard. No SSH login, certificates
or file transfers are required. Update both the renderer and agent before setup.

The station and Home Assistant independently derive a touch-only key from the
existing station maintenance credential, the station ID and the exact HTTPS
address. For encrypted pictures they derive a separate media key from the
maintenance credential, a distinct label, the station ID and the RTSPS address.
The renderer receives only the derived keys. TLS 1.2 with
PSK-AES128-GCM-SHA256 authenticates both peers and encrypts the gestures.
One renderer accepts one station identity. When the integration reinstalls
the agent and rotates its maintenance credential, it tries to reconnect
touch. If HA shows a Repairs notice, open Page 0 for that station, check the
detected addresses and save again. Also save again after changing the renderer
host or ports.

Switch off **Touch input** in the renderer to disable the HTTPS listener.
This does not switch already paired media back to plaintext. Keep the media ports
on your trusted network. A person using the monitor can operate the controls
visible on the dashboard.

## Change monitors

1. In the **old monitor's** integration options, turn Page 0 off and save.
   Home Assistant clears the monitor identifier and both credentials in the
   renderer. Until the next step its pictures are unencrypted on the LAN
   again, as before the first pairing. Removing the old monitor's
   integration entry releases the renderer the same way.
2. In the **new monitor's** integration options, enable Page 0 with the
   detected addresses and save. HA supplies the new credentials and confirms
   them from that monitor.

If the Page 0 form names another monitor, the renderer is still paired with
it: turn Page 0 off there first.
