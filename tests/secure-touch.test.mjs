import assert from "node:assert/strict";
import test from "node:test";
import tls from "node:tls";
import { secureTouchServer } from "../src/secure-touch.js";
import { testStation } from "../src/selftest-touch.js";

test("only the configured station and touch key can send gestures", async (t) => {
  const config = {};
  let count = 0;
  const handlers = { config, log: { debug() {} }, touch() { count++; } };
  assert.throws(() => secureTouchServer(handlers), /not configured/);
  Object.assign(config, testStation(0).options, { width: 800, height: 480 });
  const server = secureTouchServer(handlers);
  await new Promise(resolve => server.listen(0, "127.0.0.1", resolve));
  t.after(() => server.close());
  const { post, options: other } = testStation(server.address().port);
  const event = { type: "down", x: 10, y: 20 };
  await assert.rejects(post(event, { ...config, touch_station: "c300x-000000000002" }));
  await assert.rejects(post(event, { ...config, touch_psk: other.touch_psk }));
  assert.equal(await post({ type: "pair_check" }, config), 204);
  assert.equal(await post(event, config, "/pair"), 404);
  assert.equal(await post({}, config), 400);
  assert.equal(count, 0);
  assert.equal(await post(event, config), 204);
  assert.equal(count, 1);
});

test("back answers 204 after going back and an empty 409 on the same connection when there is nowhere to go", async (t) => {
  const config = { ...testStation(0).options, width: 800, height: 480 };
  const results = [true, false];
  const calls = [];
  const handlers = {
    alarm: async () => true,
    config, log: { debug() {} }, touch() { calls.push("touch"); },
    back: () => new Promise((resolve) => setTimeout(() => { calls.push("back"); resolve(results.shift()); }, 30)),
  };
  const server = secureTouchServer(handlers);
  await new Promise(resolve => server.listen(0, "127.0.0.1", resolve));
  let connections = 0;
  server.on("secureConnection", () => connections++);
  // One connection, as the station keeps it: both answers must arrive on it.
  const socket = await new Promise((resolve, reject) => {
    const s = tls.connect({ host: "127.0.0.1", port: server.address().port,
      minVersion: "TLSv1.2", maxVersion: "TLSv1.2", ciphers: "PSK-AES128-GCM-SHA256",
      checkServerIdentity: () => undefined,
      pskCallback: () => ({ identity: config.touch_station, psk: Buffer.from(config.touch_psk, "hex") }) },
    () => resolve(s));
    s.once("error", reject);
  });
  t.after(() => { socket.destroy(); server.close(); });
  let ended = false;
  socket.on("end", () => { ended = true; });
  const went = await exchange(socket, { type: "back" });
  assert.match(went, /^HTTP\/1\.1 204 /);
  assert.deepEqual(calls, ["back"]);
  const none = await exchange(socket, { type: "back" });
  assert.match(none, /^HTTP\/1\.1 409 /);
  assert.match(none, /\r\nContent-Length: 0\r\n/i);
  assert.doesNotMatch(none, /\r\nConnection: close\r\n/i);
  assert.ok(none.endsWith("\r\n\r\n"));
  assert.deepEqual(calls, ["back", "back"]);
  assert.match(await exchange(socket, { type: "alarm" }), /^HTTP\/1\.1 204 /);
  assert.equal(ended, false);
  assert.equal(connections, 1);
});

// Sends one request on an open connection and returns the answer's head
// (both answers here have an empty body).
function exchange(socket, body) {
  return new Promise((resolve, reject) => {
    let text = "";
    const data = (chunk) => {
      text += chunk.toString("latin1");
      if (text.includes("\r\n\r\n")) { socket.off("data", data); socket.off("close", closed); resolve(text); }
    };
    const closed = () => { socket.off("data", data); reject(new Error("connection closed")); };
    socket.on("data", data);
    socket.once("close", closed);
    const json = JSON.stringify(body);
    socket.write(`POST /touch HTTP/1.1\r\nHost: renderer\r\nContent-Type: application/json\r\nContent-Length: ${Buffer.byteLength(json)}\r\n\r\n${json}`);
  });
}
