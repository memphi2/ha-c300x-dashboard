import assert from "node:assert/strict";
import { once } from "node:events";
import { mkdtemp, rm } from "node:fs/promises";
import http from "node:http";
import net from "node:net";
import test from "node:test";
import { setTimeout as delay } from "node:timers/promises";
import { startCoreProxy } from "../src/coreproxy.js";

async function setup(t, handler, upgrade, deadlineMs = 120) {
  const server = http.createServer(handler);
  const peers = new Set();
  server.on("connection", (peer) => {
    peers.add(peer);
    peer.once("close", () => peers.delete(peer));
  });
  if (upgrade) server.on("upgrade", upgrade);
  const dir = upgrade && await mkdtemp("/var/tmp/render-ws-lifetime-");
  const socketPath = dir ? dir + "/supervisor.sock" : undefined;
  if (dir) server.listen(socketPath);
  else server.listen(0, "127.0.0.1");
  await once(server, "listening");
  const url = dir ? "http://127.0.0.1:9" : "http://127.0.0.1:" + server.address().port;
  const proxy = await startCoreProxy({ coreUrl: url, supervisorUrl: url + "/core", socketPath,
    token: "fixture", log: { debug() {} }, deadlineMs });
  t.after(async () => {
    for (const peer of peers) peer.destroy();
    await proxy.close();
    await new Promise(resolve => server.close(resolve));
    if (dir) await rm(dir, { recursive: true, force: true });
  });
  return proxy.origin;
}

test("a truncated upstream chunked response aborts the browser body", async (t) => {
  let upstream;
  const origin = await setup(t, (_req, res) => { upstream = res; res.write("partial"); });
  const response = await fetch(origin, { signal: AbortSignal.timeout(1500) });
  upstream.destroy();
  await assert.rejects(response.text(), err => err.name !== "TimeoutError");
});

test("a browser disconnect closes an outstanding upstream request", async (t) => {
  const ready = Promise.withResolvers();
  const origin = await setup(t, (_req, res) => ready.resolve(res), undefined, 10000);
  const request = http.get(origin);
  request.on("error", () => {});
  const closed = once(await ready.promise, "close", { signal: AbortSignal.timeout(1000) });
  request.destroy();
  await closed;
});

test("silent HTTP upstream and stalled SSE before first event have a deadline", async (t) => {
  const origin = await setup(t, (req, res) => {
    if (req.url === "/events") { res.writeHead(200, { "Content-Type": "text/event-stream" }); res.flushHeaders(); }
  });
  for (const path of ["/", "/events"]) {
    const response = await fetch(origin + path, { signal: AbortSignal.timeout(1200) });
    assert.equal(response.status, 504);
  }
});

test("an established SSE stream can stay idle beyond the request deadline", async (t) => {
  let upstream;
  const origin = await setup(t, (_req, res) => {
    upstream = res; res.writeHead(200, { "Content-Type": "text/event-stream" }); res.write(": open\n\n");
  });
  const response = await fetch(origin, { signal: AbortSignal.timeout(1500) });
  await delay(240);
  upstream.end("data: live\n\n");
  assert.equal(await response.text(), ": open\n\ndata: live\n\n");
});

test("an ordinary response that stalls after one chunk cannot outlive its deadline", async (t) => {
  const origin = await setup(t, (_req, res) => res.write("partial"));
  const response = await fetch(origin, { signal: AbortSignal.timeout(1500) });
  await assert.rejects(response.text(), err => err.name !== "TimeoutError");
});

test("WS startup has a deadline; an established idle WS stays connected", async (t) => {
  let count = 0;
  const origin = await setup(t, () => {}, (_req, socket) => {
    if (count++ === 0) { socket.write("HTTP/1.1 101"); return; }
    socket.write("HTTP/1.1 101 Switching Protocols\r\nConnection: Upgrade\r\nUpgrade: websocket\r\n\r\n");
    socket.on("data", data => socket.write(data));
  });
  const connect = () => {
    const client = net.connect(Number(new URL(origin).port), "127.0.0.1");
    t.after(() => client.destroy());
    client.write("GET /api/websocket HTTP/1.1\r\nHost: local\r\nConnection: Upgrade\r\nUpgrade: websocket\r\n\r\n");
    return client;
  };
  await once(connect(), "close", { signal: AbortSignal.timeout(1000) });
  const active = connect();
  await once(active, "data", { signal: AbortSignal.timeout(1000) });
  await delay(240);
  active.write("after idle");
  const [echo] = await once(active, "data", { signal: AbortSignal.timeout(1000) });
  assert.equal(echo.toString(), "after idle");
});
