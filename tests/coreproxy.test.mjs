// The sign-in proxy of the app with stand-ins for Core and the Supervisor.

import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import http from "node:http";
import https from "node:https";
import { mkdtemp, readFile, rm, symlink } from "node:fs/promises";
import net from "node:net";
import test from "node:test";

import { route, startCoreProxy } from "../src/coreproxy.js";
import { createLog } from "../src/log.js";
import { fetchBuffer } from "../src/selftest.js";
import { parseOptions } from "../src/options.js";
import { pageScript } from "../src/browser.js";

// Answers every request with what it received; upgrades echo their bytes.
async function standIn(name, socketPath) {
  const seen = [];
  const upgraded = new Set();
  const server = http.createServer((req, res) => {
    let body = "";
    req.on("data", (chunk) => { body += chunk; });
    req.on("end", () => {
      seen.push({ method: req.method, url: req.url, headers: req.headers, body });
      res.writeHead(req.url.endsWith("/denied") ? 403 : 200, { "Content-Type": "application/json", "X-From": name });
      res.end(JSON.stringify({ from: name, url: req.url }));
    });
  });
  server.on("upgrade", (req, socket) => {
    seen.push({ upgrade: true, url: req.url, headers: req.headers });
    upgraded.add(socket);
    if (req.headers["sec-websocket-protocol"] === "denied") {
      socket.end("HTTP/1.1 403 Forbidden\r\nConnection: close\r\nContent-Length: 0\r\n\r\n");
      return;
    }
    socket.write("HTTP/1.1 101 Switching Protocols\r\nUpgrade: websocket\r\nConnection: Upgrade\r\n\r\n");
    socket.on("data", (chunk) => socket.write(`${name}:${chunk}`));
  });
  await new Promise((resolve) => socketPath ? server.listen(socketPath, resolve) : server.listen(0, "127.0.0.1", resolve));
  return {
    url: socketPath ? null : `http://127.0.0.1:${server.address().port}`,
    seen,
    disconnect: () => server.closeAllConnections(),
    close: () => new Promise((resolve) => {
      server.close(resolve);
      server.closeAllConnections();
      for (const socket of upgraded) socket.destroy();
    }),
  };
}

async function setup(t, useSocket = false) {
  const dir = useSocket && await mkdtemp("/var/tmp/render-ws-");
  const socketPath = dir ? dir + "/supervisor.sock" : undefined;
  const core = await standIn("core");
  const supervisor = await standIn("supervisor", socketPath);
  const proxy = await startCoreProxy({
    coreUrl: core.url,
    supervisorUrl: `${supervisor.url || core.url}/core`, socketPath,
    token: "supervisor-token",
    log: createLog({ write: () => {} }),
  });
  t.after(async () => {
    await proxy.close();
    await core.close();
    await supervisor.close();
    if (dir) await rm(dir, { recursive: true, force: true });
  });
  return { core, supervisor, proxy };
}

test("the proxy rejects an untrusted HTTPS upstream before sending an HTTP request", async (t) => {
  const dir = await mkdtemp("/var/tmp/render-tls-");
  t.after(() => rm(dir, { recursive: true, force: true }));
  const cert = dir + "/cert.pem";
  const key = dir + "/key.pem";
  execFileSync("openssl", [
    "req", "-x509", "-newkey", "rsa:2048", "-nodes", "-days", "1", "-subj", "/CN=localhost",
    "-addext", "subjectAltName=IP:127.0.0.1", "-keyout", key, "-out", cert,
  ], { stdio: "ignore" });
  let requests = 0;
  const core = https.createServer({ cert: await readFile(cert), key: await readFile(key) }, (_req, res) => {
    requests++;
    res.end("OK");
  });
  await new Promise((resolve) => core.listen(0, "127.0.0.1", resolve));
  t.after(() => new Promise((resolve) => core.close(resolve)));
  const url = `https://127.0.0.1:${core.address().port}`;
  const proxy = await startCoreProxy({ coreUrl: url, supervisorUrl: url, token: "fixture-token", log: createLog({}) });
  t.after(() => proxy.close());
  for (const route of ["/lovelace/0", "/api/config"]) {
    assert.equal((await fetchBuffer(proxy.origin + route)).status, 502);
  }
  assert.equal(requests, 0);
});

test("routes: the frontend from Core, the API and the WebSocket through the Supervisor", () => {
  const core = { prefix: "" };
  const supervisor = { prefix: "/core" };
  assert.deepEqual(route("/dash/view", "?kiosk", core, supervisor), [core, "/dash/view?kiosk", false]);
  assert.deepEqual(route("/frontend_latest/app.js", "", core, supervisor), [core, "/frontend_latest/app.js", false]);
  assert.deepEqual(route("/apis", "", core, supervisor), [core, "/apis", false]);
  assert.deepEqual(route("/api/websocket", "", core, supervisor), [supervisor, "/core/websocket", true]);
  assert.deepEqual(route("/api/camera_proxy/camera.door", "?token=x", core, supervisor), [supervisor, "/core/api/camera_proxy/camera.door?token=x", true]);
  assert.deepEqual(route("/api", "", core, supervisor), [supervisor, "/core/api", true]);
});

test("pages come from Core without a token or forwarding header", async (t) => {
  const { core, proxy } = await setup(t);
  const answer = await fetchBuffer(`${proxy.origin}/dashboard-door/display?kiosk`, {});
  assert.equal(answer.status, 200);
  assert.equal(answer.headers["x-from"], "core");
  const [request] = core.seen;
  assert.equal(request.url, "/dashboard-door/display?kiosk");
  assert.equal(request.headers.authorization, undefined);
  assert.equal(request.headers["x-forwarded-for"], undefined);
  assert.equal(request.headers.host, new URL(core.url).host);
});

test("API requests go to the Supervisor with its token, also when the page sends none", async (t) => {
  const { supervisor, proxy } = await setup(t);
  const image = await fetchBuffer(`${proxy.origin}/api/camera_proxy/camera.door?token=abc`);
  assert.equal(image.headers["x-from"], "supervisor");
  const posted = await fetchBuffer(`${proxy.origin}/api/services/light/turn_on`, { method: "POST", body: "{}" });
  assert.equal(posted.status, 200);
  assert.deepEqual(supervisor.seen.map((request) => [request.method, request.url, request.headers.authorization, request.body]), [
    ["GET", "/core/api/camera_proxy/camera.door?token=abc", "Bearer supervisor-token", ""],
    ["POST", "/core/api/services/light/turn_on", "Bearer supervisor-token", "{}"],
  ]);
});

test("the WebSocket upgrade reaches the Supervisor's /core/websocket and passes bytes both ways", async (t) => {
  const { supervisor, proxy } = await setup(t, true);
  const port = Number(new URL(proxy.origin).port);
  const socket = net.connect(port, "127.0.0.1");
  const received = [];
  socket.on("data", (chunk) => received.push(chunk.toString()));
  socket.write("GET /api/websocket HTTP/1.1\r\nHost: x\r\nUpgrade: websocket\r\nConnection: Upgrade\r\nSec-WebSocket-Key: a2V5\r\nSec-WebSocket-Version: 13\r\n\r\n");
  for (let i = 0; i < 100 && !received.join("").includes("101"); i++) await new Promise((resolve) => setTimeout(resolve, 10));
  socket.write("hello");
  for (let i = 0; i < 100 && !received.join("").includes("supervisor:hello"); i++) await new Promise((resolve) => setTimeout(resolve, 10));
  socket.destroy();
  assert.match(received.join(""), /101 Switching Protocols[\s\S]*supervisor:hello/);
  const [upgrade] = supervisor.seen;
  assert.equal(upgrade.url, "/core/websocket");
  assert.equal(upgrade.headers.authorization, undefined);
  assert.equal(upgrade.headers.upgrade, "websocket");
  assert.equal(upgrade.headers["sec-websocket-key"], "a2V5");
});

test("an unreachable upstream answers 502", async (t) => {
  const proxy = await startCoreProxy({
    coreUrl: "http://127.0.0.1:9",
    supervisorUrl: "http://127.0.0.1:9/core",
    token: "x",
    log: createLog({ write: () => {} }),
  });
  t.after(proxy.close);
  assert.equal((await fetchBuffer(`${proxy.origin}/`)).status, 502);
  assert.equal((await fetchBuffer(`${proxy.origin}/api/states`)).status, 502);
});

test("socket-only sign-in and invalid advertised paths never select legacy auth", () => {
  const parsed = parseOptions({}, { supervisorSocket: "/run/supervisor/api/supervisor.sock" });
  assert.equal(parsed.config?.authMode, "supervisor");
  assert.match(pageScript(parsed.config), /"access_token":"socket"/);
  const both = parseOptions({}, { supervisorToken: "secret-legacy", supervisorSocket: parsed.config.supervisorSocket });
  assert.ok(!pageScript(both.config).includes("secret-legacy"));
  for (const supervisorSocket of ["", "supervisor.sock", "/run/docker.sock", "/run/supervisor/api/../other"]) {
    assert.ok(parseOptions({}, { supervisorToken: "legacy", supervisorSocket }).errors);
  }
});

test("per-app socket carries REST and WS without bearer; refusals and disconnect never use TCP", async (t) => {
  const dir = await mkdtemp("/var/tmp/render-socket-");
  const socketPath = dir + "/supervisor.sock";
  const unix = await standIn("unix", socketPath);
  const tcp = await standIn("legacy");
  const opts = { coreUrl: tcp.url, supervisorUrl: tcp.url + "/core", socketPath, token: "legacy", log: createLog({}) };
  const proxy = await startCoreProxy(opts);
  t.after(async () => { await proxy.close(); await unix.close(); await tcp.close(); await rm(dir, { recursive: true, force: true }); });
  const reply = await fetch(proxy.origin + "/api/states", { headers: { authorization: "Bearer client" } });
  assert.equal(reply.headers.get("x-from"), "unix");
  await reply.text();
  assert.equal(unix.seen[0].headers.authorization, undefined);
  assert.equal((await fetchBuffer(proxy.origin + "/api/denied")).status, 403);
  await new Promise((resolve, reject) => {
    const request = http.get(proxy.origin + "/api/websocket", { headers: { Upgrade: "websocket", Connection: "Upgrade" } });
    request.on("error", reject);
    request.on("upgrade", (_res, sock) => { sock.destroy(); resolve(); });
  });
  assert.deepEqual(unix.seen.map(r => [r.url, r.headers.authorization]), [
    ["/core/api/states", undefined], ["/core/api/denied", undefined], ["/core/websocket", undefined],
  ]);
  await new Promise((resolve, reject) => {
    const request = http.get(proxy.origin + "/api/websocket", { headers: {
      Upgrade: "websocket", Connection: "Upgrade", "Sec-WebSocket-Protocol": "denied",
    } }, res => { res.resume(); resolve(res.statusCode); });
    request.on("error", reject);
  }).then(status => assert.equal(status, 403));
  await symlink(socketPath, dir + "/other");
  await assert.rejects(startCoreProxy({ ...opts, socketPath: dir + "/other" }));
  await rm(socketPath);
  unix.disconnect();
  assert.equal((await fetchBuffer(proxy.origin + "/api/states")).status, 502);
  assert.equal(tcp.seen.length, 0);
});
