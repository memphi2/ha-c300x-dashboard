// The frontend needs a single origin. Serve its files from Core and route
// API and WebSocket requests via the app's Supervisor socket (legacy: TCP token).

import http from "node:http";
import { lstat, realpath } from "node:fs/promises";
import https from "node:https";
import { randomBytes } from "node:crypto";
import { relayLegacyAuth } from "./supervisor-ws-auth.js";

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

export async function startCoreProxy({ coreUrl, supervisorUrl, socketPath, token, log, port = 0, deadlineMs = 15000 }) {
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
  const browserToken = socketPath ? "socket" : randomBytes(32).toString("base64url");

  function outgoing(req, upgrade = false) {
    const url = new URL(req.url || "/", "http://proxy");
    const [upstream, path, signed] = route(url.pathname, url.search, core, supervisor);
    const headers = forwardHeaders(req.headers, upstream, signed && !upstream.socketPath && token);
    if (upgrade) {
      if (url.pathname === "/api/websocket") {
        delete headers.authorization; // Legacy WS authenticates in-band, never via this header.
        if (!upstream.socketPath) delete headers["sec-websocket-extensions"];
      }
      headers.connection = "Upgrade";
      headers.upgrade = req.headers.upgrade;
    }
    return (upstream.secure ? https : http).request({
      hostname: upstream.hostname,
      port: upstream.port,
      socketPath: upstream.socketPath,
      method: req.method,
      path,
      headers,
      // Core often has a certificate for another name or its own.
      rejectUnauthorized: false,
    });
  }

  const server = http.createServer((req, res) => {
    const request = outgoing(req);
    const fail = (status) => {
      clearTimeout(timer);
      if (res.destroyed || res.writableEnded) return;
      if (res.headersSent) res.destroy();
      else { res.writeHead(status, { "Content-Length": 0 }); res.end(); }
    };
    const timer = setTimeout(() => { fail(504); request.destroy(); }, deadlineMs);
    res.on("close", () => {
      clearTimeout(timer);
      if (!res.writableFinished) request.destroy();
    });
    request.on("response", (answer) => {
      const headers = { ...answer.headers };
      for (const name of HOP_HEADERS) delete headers[name];
      const start = () => {
        if (!res.headersSent && !res.destroyed) res.writeHead(answer.statusCode || 502, headers);
      };
      answer.once("data", () => {
        start();
        if (/^(text\/event-stream|multipart\/x-mixed-replace)(;|$)/i.test(headers["content-type"] || "")) clearTimeout(timer);
      });
      answer.once("end", () => { clearTimeout(timer); start(); });
      answer.once("aborted", () => fail(502));
      answer.once("error", () => fail(502));
      answer.pipe(res);
    });
    request.on("error", (error) => {
      log.debug("Proxy", `${req.method}: ${error.code || "upstream error"}`);
      fail(502);
    });
    req.pipe(request);
  });

  // The WebSocket upgrade is passed on as bytes once the request is rewritten.
  server.on("upgrade", (req, socket, head) => {
    socket.on("error", () => {});
    upgraded.add(socket);
    const request = outgoing(req, true);
    const timer = setTimeout(() => { request.destroy(); socket.destroy(); }, deadlineMs);
    socket.on("close", () => {
      clearTimeout(timer);
      upgraded.delete(socket);
      request.destroy();
    });
    request.on("error", () => socket.destroy());
    request.on("response", (answer) => {
      clearTimeout(timer);
      socket.end(`HTTP/1.1 ${answer.statusCode} ${http.STATUS_CODES[answer.statusCode] || ""}\r\nConnection: close\r\nContent-Length: 0\r\n\r\n`);
      answer.destroy();
    });
    request.on("upgrade", (answer, remote, initial) => {
      clearTimeout(timer);
      if (socket.destroyed) { remote.destroy(); return; }
      remote.on("error", () => socket.destroy());
      socket.on("close", () => remote.destroy());
      remote.on("close", () => socket.destroy());
      const lines = [`HTTP/1.1 ${answer.statusCode} Switching Protocols`];
      for (let i = 0; i < answer.rawHeaders.length; i += 2) {
        lines.push(`${answer.rawHeaders[i]}: ${answer.rawHeaders[i + 1]}`);
      }
      socket.write(`${lines.join("\r\n")}\r\n\r\n`);
      if (initial.length) socket.write(initial);
      remote.pipe(socket);
      if (!socketPath && new URL(req.url, "http://proxy").pathname === "/api/websocket") {
        relayLegacyAuth(socket, remote, head, browserToken, token);
      } else {
        if (head.length) remote.write(head);
        socket.pipe(remote);
      }
    });
    request.end();
  });
  server.on("clientError", (_error, socket) => socket.destroy());

  return new Promise((resolve, reject) => {
    server.once("error", reject);
    server.listen(port, "127.0.0.1", () => {
      server.off("error", reject);
      const origin = `http://127.0.0.1:${server.address().port}`;
      resolve({
        origin,
        browserToken,
        close: () => new Promise((done) => {
          server.close(() => done());
          server.closeAllConnections();
          for (const socket of upgraded) socket.destroy();
        }),
      });
    });
  });
}
