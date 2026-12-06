// Sign-in with the app's own Supervisor token. Core does not know that token,
// and the Supervisor's Core proxy serves only /api and the WebSocket, not the
// frontend; the frontend also keeps tokens only for its own address. This
// local proxy gives the page one address that serves both: the frontend files
// from Core, and /api and the WebSocket through the Supervisor, which checks
// the token and passes the requests on as its own Home Assistant user.

import http from "node:http";
import { lstat, realpath } from "node:fs/promises";
import https from "node:https";
import net from "node:net";
import tls from "node:tls";

const HOP_HEADERS = ["connection", "keep-alive", "proxy-connection", "transfer-encoding", "upgrade", "te", "trailer"];

function target(url) {
  const parsed = new URL(url);
  const secure = parsed.protocol === "https:";
  return {
    secure,
    hostname: parsed.hostname,
    port: Number(parsed.port) || (secure ? 443 : 80),
    host: parsed.host,
    prefix: parsed.pathname.replace(/\/$/, ""),
  };
}

// Where a request of the page goes: [upstream, path, needs the token].
export function route(pathname, search, core, supervisor) {
  if (pathname === "/api/websocket") return [supervisor, `${supervisor.prefix}/websocket${search}`, true];
  if (pathname === "/api" || pathname.startsWith("/api/")) return [supervisor, `${supervisor.prefix}${pathname}${search}`, true];
  return [core, `${core.prefix}${pathname}${search}`, false];
}

function forwardHeaders(headers, upstream, token) {
  const out = { ...headers, host: upstream.host };
  for (const name of HOP_HEADERS) delete out[name];
  // Core refuses forwarded requests unless it trusts this proxy.
  delete out["x-forwarded-for"];
  delete out.authorization;
  if (token) out.authorization = `Bearer ${token}`;
  return out;
}

export async function startCoreProxy({ coreUrl, supervisorUrl, socketPath, token, log, port = 0 }) {
  const core = target(coreUrl);
  const supervisor = target(socketPath ? "http://supervisor/core" : supervisorUrl);
  if (socketPath !== undefined) {
    if (await realpath(socketPath) !== socketPath || !(await lstat(socketPath)).isSocket()) {
      throw new Error("Invalid Supervisor socket");
    }
    supervisor.socketPath = socketPath;
  } else if (!token) {
    throw new Error("Supervisor TCP requires an app token");
  }
  const upgraded = new Set();

  const server = http.createServer((req, res) => {
    const url = new URL(req.url || "/", "http://proxy");
    const [upstream, path, signed] = route(url.pathname, url.search, core, supervisor);
    const request = (upstream.secure ? https : http).request({
      hostname: upstream.hostname,
      port: upstream.port,
      socketPath: upstream.socketPath,
      method: req.method,
      path,
      headers: forwardHeaders(req.headers, upstream, signed && !upstream.socketPath && token),
      // Core often has a certificate for another name or its own.
      rejectUnauthorized: false,
    }, (answer) => {
      const headers = { ...answer.headers };
      for (const name of HOP_HEADERS) delete headers[name];
      res.writeHead(answer.statusCode || 502, headers);
      answer.pipe(res);
    });
    request.on("error", (error) => {
      log.debug("Proxy", `${req.method} ${url.pathname}: ${error.message}`);
      if (!res.headersSent) res.writeHead(502, { "Content-Type": "text/plain" });
      res.end();
    });
    req.pipe(request);
  });

  // The WebSocket upgrade is passed on as bytes once the request is rewritten.
  server.on("upgrade", (req, socket, head) => {
    socket.on("error", () => {});
    upgraded.add(socket);
    socket.on("close", () => upgraded.delete(socket));
    const url = new URL(req.url || "/", "http://proxy");
    const [upstream, path, signed] = route(url.pathname, url.search, core, supervisor);
    const options = upstream.socketPath ? { path: upstream.socketPath } : { host: upstream.hostname, port: upstream.port };
    const remote = upstream.secure
      ? tls.connect({ ...options, servername: upstream.hostname, rejectUnauthorized: false })
      : net.connect(options);
    remote.on("error", (error) => {
      log.debug("Proxy", `WebSocket ${url.pathname}: ${error.message}`);
      socket.destroy();
    });
    remote.once(upstream.secure ? "secureConnect" : "connect", () => {
      const headers = forwardHeaders(req.headers, upstream, signed && !upstream.socketPath && token);
      headers.connection = "Upgrade";
      headers.upgrade = req.headers.upgrade || "websocket";
      const lines = [`${req.method} ${path} HTTP/1.1`];
      for (const [name, value] of Object.entries(headers)) {
        for (const one of Array.isArray(value) ? value : [value]) lines.push(`${name}: ${one}`);
      }
      remote.write(`${lines.join("\r\n")}\r\n\r\n`);
      if (head?.length) remote.write(head);
      remote.pipe(socket);
      socket.pipe(remote);
    });
    socket.on("close", () => remote.destroy());
    remote.on("close", () => socket.destroy());
  });
  server.on("clientError", (_error, socket) => socket.destroy());

  return new Promise((resolve, reject) => {
    server.once("error", reject);
    server.listen(port, "127.0.0.1", () => {
      server.off("error", reject);
      const origin = `http://127.0.0.1:${server.address().port}`;
      resolve({
        origin,
        close: () => new Promise((done) => {
          server.close(() => done());
          server.closeAllConnections();
          for (const socket of upgraded) socket.destroy();
        }),
      });
    });
  });
}
