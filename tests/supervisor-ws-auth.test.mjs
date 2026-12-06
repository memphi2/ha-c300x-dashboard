import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { once } from "node:events";
import http from "node:http";
import test from "node:test";
import vm from "node:vm";
import { pageScript } from "../src/browser.js";
import { startCoreProxy } from "../src/coreproxy.js";
import { parseOptions } from "../src/options.js";

const secret = "real-supervisor-credential";
function browserTokens(config) {
  const data = new Map();
  vm.runInNewContext(pageScript(config), {
    location: { origin: config.baseUrl }, localStorage: { setItem: (k, v) => data.set(k, v) },
  });
  return JSON.parse(data.get("hassTokens"));
}

test("legacy credentials are never serialized by the browser bootstrap", () => {
  const { config } = parseOptions({}, { supervisorToken: secret });
  assert.ok(!pageScript(config).includes(secret));
});

test("legacy proxy substitutes the actual credential only in the first authenticated WS message", async (t) => {
  const server = http.createServer();
  const peers = new Set();
  const received = [];
  server.on("upgrade", (req, socket) => {
    assert.equal(req.headers.authorization, undefined);
    assert.equal(req.headers["sec-websocket-extensions"], undefined);
    peers.add(socket);
    socket.once("close", () => peers.delete(socket));
    socket.on("end", () => socket.destroy());
    const accept = createHash("sha1").update(req.headers["sec-websocket-key"] + "258EAFA5-E914-47DA-95CA-C5AB0DC85B11").digest("base64");
    socket.write("HTTP/1.1 101 Switching Protocols\r\nConnection: Upgrade\r\nUpgrade: websocket\r\nSec-WebSocket-Accept: " + accept + "\r\n\r\n");
    const send = type => {
      const body = Buffer.from(JSON.stringify({ type }));
      socket.write(Buffer.concat([Buffer.from([129, body.length]), body]));
    };
    send("auth_required");
    let pending = Buffer.alloc(0);
    socket.on("data", chunk => {
      pending = Buffer.concat([pending, chunk]);
      if (pending.length < 6 || pending.length < 6 + (pending[1] & 127)) return;
      const bytes = pending;
      // This fixture's known credential makes the auth response a short masked text frame.
      assert.equal(bytes[0], 129);
      assert.ok(bytes[1] & 128);
      const payload = bytes.subarray(6, 6 + (bytes[1] & 127));
      pending = bytes.subarray(6 + payload.length);
      received.push(JSON.parse(Buffer.from(payload.map((b, i) => b ^ bytes[2 + i % 4])).toString()));
      if (received.length === 1) send("auth_ok");
      else socket.end();
    });
  });
  server.listen(0, "127.0.0.1");
  await once(server, "listening");
  const url = "http://127.0.0.1:" + server.address().port;
  const proxy = await startCoreProxy({ coreUrl: url, supervisorUrl: url + "/core", token: secret, log: { debug() {} } });
  t.after(async () => {
    await proxy.close();
    for (const peer of peers) peer.destroy();
    await new Promise(resolve => server.close(resolve));
  });
  const config = parseOptions({}, { supervisorToken: secret }).config;
  const local = browserTokens({ ...config, baseUrl: proxy.origin, supervisorToken: proxy.browserToken }).access_token;
  assert.ok(local && local !== secret);
  for (const token of ["not-the-local-credential", local]) {
    const client = new WebSocket(proxy.origin.replace("http:", "ws:") + "/api/websocket");
    const done = once(client, "close", { signal: AbortSignal.timeout(2000) });
    client.addEventListener("message", event => {
      const type = JSON.parse(event.data).type;
      if (type === "auth_required") client.send(JSON.stringify({ type: "auth", access_token: token }));
      else {
        assert.equal(type, "auth_ok");
        client.send(JSON.stringify({ id: 1, type: "ping" }));
      }
    });
    await done;
    if (token !== local) assert.deepEqual(received, []);
  }
  assert.deepEqual(received, [{ type: "auth", access_token: secret }, { id: 1, type: "ping" }]);
});
