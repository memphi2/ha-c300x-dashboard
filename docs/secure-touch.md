# Secure monitor touch

In the BTicino integration, open the display settings, enable **Page 0** and save.
Home Assistant configures the installed renderer and asks the monitor agent to
verify the connection without tapping the dashboard. No SSH login, certificates
or file transfers are required. Update both the renderer and agent before setup.

The station and Home Assistant independently derive a touch-only key from the
existing station maintenance credential, the station ID and the exact HTTPS
address. Only that derived key goes to the renderer. TLS 1.2 with
PSK-AES128-GCM-SHA256 authenticates both peers and encrypts the gestures.
One renderer accepts one station identity. Save Page 0 again after rotating
the maintenance credential or changing the renderer address.

Switch off **Touch input** in the renderer to disable the HTTPS listener.
This does not change the RTSP stream or HTTP still image. Keep the media ports
on your trusted network. A person using the monitor can operate the controls
visible on the dashboard.
