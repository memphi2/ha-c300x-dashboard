// Frame the viewer-to-server direction only. Never interpret media bytes or
// pass an incomplete request to the loopback RTSP server.
import { Transform } from "node:stream";

const HEADER_LIMIT = 8192;
const VIEWER = /^(OPTIONS|DESCRIBE|SETUP|PLAY|PAUSE|GET_PARAMETER|TEARDOWN) [!-~]+ RTSP\/1\.0$/;

function viewerMethod(header) {
  const [line, ...fields] = header.subarray(0, -4).toString("latin1").split("\r\n");
  const method = VIEWER.exec(line)?.[1];
  if (!method) return null;
  for (const field of fields) {
    const match = /^([a-zA-Z0-9-]+):([\t -~]*)$/.exec(field);
    if (!match) return null;
    const name = match[1].toLowerCase();
    // The viewer commands used here have no body. Do not let a body or an
    // alternative framing convention obscure the next request boundary.
    if (name === "transfer-encoding" || (name === "content-length" && match[2].trim() !== "0")) return null;
  }
  return method;
}

export class ViewerRequests extends Transform {
  constructor(timeoutMs) {
    super();
    this.timeoutMs = timeoutMs;
    this.pending = null;
    this.used = 0;
    this.mediaRemaining = 0;
    this.playing = false;
    this.arm();
  }

  arm() {
    this.timer ??= setTimeout(() => this.destroy(new Error("Incomplete RTSP request")), this.timeoutMs);
  }

  complete() {
    clearTimeout(this.timer);
    this.timer = null;
    this.used = 0;
  }

  _transform(chunk, _encoding, done) {
    let pos = 0;
    while (pos < chunk.length) {
      if (this.mediaRemaining) {
        const n = Math.min(chunk.length - pos, this.mediaRemaining);
        this.push(chunk.subarray(pos, pos + n));
        pos += n;
        this.mediaRemaining -= n;
        if (!this.mediaRemaining) this.complete();
        continue;
      }
      this.pending ??= Buffer.allocUnsafe(HEADER_LIMIT);
      const byte = chunk[pos++];
      this.pending[this.used++] = byte;
      if (this.pending[0] === 0x24) {
        if (!this.playing) return done(new Error("Unexpected interleaved data"));
        if (this.used !== 4) continue;
        this.mediaRemaining = this.pending.readUInt16BE(2);
      } else {
        if (byte !== 10 || this.used < 4 || this.pending.readUInt32BE(this.used - 4) !== 0x0d0a0d0a) {
          if (this.used === HEADER_LIMIT) return done(new Error("RTSP header too large"));
          continue;
        }
        const method = viewerMethod(this.pending.subarray(0, this.used));
        if (!method) return done(new Error("Not a viewer request"));
        if (method === "PLAY") this.playing = true;
        if (method === "TEARDOWN") this.playing = false;
      }
      this.push(Buffer.from(this.pending.subarray(0, this.used)));
      this.complete();
    }
    if (this.used || this.mediaRemaining) this.arm();
    done();
  }

  _destroy(error, done) {
    clearTimeout(this.timer);
    done(error);
  }
}
