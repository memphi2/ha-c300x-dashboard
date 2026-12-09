// Loopback station used only by the renderer self-test and measurement tools.
import { randomBytes } from "node:crypto";
import https from "node:https";

export function testStation(port) {
  const options = { touch_station: "c300x-000000000001", touch_psk: randomBytes(32).toString("hex") };
  return { options, post: (body, credentials = options, route = "/touch") => new Promise((resolve, reject) => {
    const req = https.request({ host: "127.0.0.1", port, path: route, method: "POST", agent: false,
      minVersion: "TLSv1.2", maxVersion: "TLSv1.2", ciphers: "PSK-AES128-GCM-SHA256",
      // This loopback client accepts only the certificate-free PSK handshake.
      checkServerIdentity: (_hostname, cert) => Object.keys(cert).length
        ? new Error("The touch self-test expects a PSK-only peer") : undefined,
      pskCallback: () => ({ identity: credentials.touch_station, psk: Buffer.from(credentials.touch_psk, "hex") }),
      headers: { "Content-Type": "application/json" } },
    (res) => { res.resume(); res.once("end", () => resolve(res.statusCode)); });
    req.once("error", reject);
    req.end(JSON.stringify(body));
  }) };
}
