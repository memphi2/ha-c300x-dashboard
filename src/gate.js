// The public RTSP port. It passes every connection on to the local RTSP
// server, but only after the stream is being published, so the renderer
// knows when a viewer arrives and when the last one has left.

import { EventEmitter } from "node:events";
import net from "node:net";

export class Gate extends EventEmitter {
  constructor({ upstreamPort, ensureStream, log }) {
    super();
    this.upstreamPort = upstreamPort;
    this.ensureStream = ensureStream;
    this.log = log;
    this.clients = new Set();
    this.sockets = new Set();
    this.server = net.createServer((socket) => this.accept(socket));
  }

  listen(port, host = "0.0.0.0") {
    return new Promise((resolve, reject) => {
      this.server.once("error", reject);
      this.server.listen(port, host, () => {
        this.server.off("error", reject);
        resolve();
      });
    });
  }

  accept(socket) {
    this.sockets.add(socket);
    socket.once("close", () => this.sockets.delete(socket));
    socket.setNoDelay(true);
    socket.on("error", () => {});
    // A bare connection (a port check) starts nothing; the first request does.
    socket.once("data", async (first) => {
      socket.pause();
      this.clients.add(socket);
      this.emit("clients", this.clients.size);
      socket.once("close", () => {
        this.clients.delete(socket);
        this.emit("clients", this.clients.size);
      });
      try {
        await this.ensureStream();
      } catch (error) {
        this.log.warning("Stream", `viewer refused (${error.message})`);
        socket.destroy();
        return;
      }
      if (socket.destroyed) return;
      const upstream = net.connect(this.upstreamPort, "127.0.0.1");
      upstream.setNoDelay(true);
      upstream.on("error", () => socket.destroy());
      upstream.on("close", () => socket.destroy());
      socket.on("close", () => upstream.destroy());
      upstream.write(first);
      socket.pipe(upstream);
      upstream.pipe(socket);
    });
  }

  // Viewers of a stream that ended reconnect and get the new one.
  dropAll() {
    for (const socket of this.clients) socket.destroy();
  }

  close() {
    const closed = new Promise((resolve) => this.server.close(resolve));
    for (const socket of this.sockets) socket.destroy();
    return closed;
  }
}
