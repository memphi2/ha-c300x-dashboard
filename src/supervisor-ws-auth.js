// Chromium sends one uncompressed, masked text frame for HA's auth response.
// Only this frame is consumed locally. Let the peers own the rest of the session.
import { randomBytes } from "node:crypto";

function authFrame(token) {
  const body = Buffer.from(JSON.stringify({ type: "auth", access_token: token }));
  if (body.length > 65535) throw new Error("Invalid Supervisor credential size");
  const header = body.length < 126 ? Buffer.from([0x81, 0x80 | body.length]) : Buffer.from([0x81, 0xfe, body.length >> 8, body.length & 255]);
  const mask = randomBytes(4);
  for (let i = 0; i < body.length; i++) body[i] ^= mask[i % 4];
  return Buffer.concat([header, mask, body]);
}

export function relayLegacyAuth(socket, remote, head, localToken, supervisorToken) {
  const timer = setTimeout(() => socket.destroy(), 10000);
  let length = null;
  const close = () => { clearTimeout(timer); socket.off("readable", read); };
  function read() {
    try {
      if (length === null) {
        const header = socket.read(2);
        if (!header) return;
        if (header[0] !== 0x81 || !(header[1] & 128)) throw new Error();
        length = header[1] & 127;
        if (length === 127) throw new Error();
        if (length === 126) length = -1;
      }
      if (length === -1) {
        const size = socket.read(2);
        if (!size) return;
        length = size.readUInt16BE();
        if (length < 126 || length > 4096) throw new Error();
      }
      const frame = socket.read(4 + length);
      if (!frame) return;
      const body = frame.subarray(4);
      for (let i = 0; i < body.length; i++) body[i] ^= frame[i % 4];
      const msg = JSON.parse(body.toString());
      if (msg?.type !== "auth" || msg.access_token !== localToken) throw new Error();
      close();
      remote.write(authFrame(supervisorToken));
      socket.pipe(remote);
    } catch {
      // Never forward a malformed or unrecognized first message, or log credentials.
      close();
      socket.destroy();
    }
  }
  socket.once("close", close);
  if (head.length) socket.unshift(head);
  socket.on("readable", read);
  read();
}
