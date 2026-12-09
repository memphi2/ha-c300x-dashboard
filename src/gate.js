// The public RTSP port. It passes every connection on to the local RTSP
// server, but only after the stream is being published, so the renderer
// knows when a viewer arrives and when the last one has left.

import { EventEmitter } from "node:events";
import net from "node:net";
import { ViewerRequests } from "./rtsp-viewer.js";

export class Gate extends EventEmitter {
  constructor({ upstreamPort, ensureStream, log, headerTimeoutMs = 5000, createServer = net.createServer }) {
    super();
    this.upstreamPort = upstreamPort;
    this.ensureStream = ensureStream;
    this.log = log;
    this.headerTimeoutMs = headerTimeoutMs;
    this.clients = new Set();
    this.sockets = new Set();
    this.connections = new Set();
    this.server = createServer((socket) => this.accept(socket));
    this.server.on("connection", (socket) => {
      this.connections.add(socket);
      socket.once("close", () => this.connections.delete(socket));
    });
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
    const requests = new ViewerRequests(this.headerTimeoutMs);
    requests.on("error", () => socket.destroy());
    socket.once("close", () => requests.destroy());
    requests.once("readable", async () => {
      if (!requests.readableLength || requests.destroyed || socket.destroyed) return;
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
      requests.pipe(upstream);
      upstream.pipe(socket);
    });
    socket.pipe(requests);
  }

  // Viewers of a stream that ended reconnect and get the new one.
  dropAll() {
    for (const socket of this.clients) socket.destroy();
  }

  close() {
    const closed = new Promise((resolve) => this.server.close(resolve));
    for (const socket of this.sockets) socket.destroy();
    for (const socket of this.connections) socket.destroy();
    return closed;
  }
}
