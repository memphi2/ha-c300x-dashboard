import assert from "node:assert/strict";
import test from "node:test";
import https from "node:https";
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

// A keep-alive request of the station: status, headers and body.
function request(port, credentials, agent, body) {
  return new Promise((resolve, reject) => {
    const req = https.request({ host: "127.0.0.1", port, path: "/touch", method: "POST", agent,
      minVersion: "TLSv1.2", maxVersion: "TLSv1.2", ciphers: "PSK-AES128-GCM-SHA256",
      checkServerIdentity: () => undefined,
      pskCallback: () => ({ identity: credentials.touch_station, psk: Buffer.from(credentials.touch_psk, "hex") }),
      headers: { "Content-Type": "application/json" } },
    (res) => {
      const chunks = [];
      res.on("data", (chunk) => chunks.push(chunk));
      res.once("end", () => resolve({ status: res.statusCode, headers: res.headers, body: Buffer.concat(chunks).toString(), socket: req.socket }));
    });
    req.once("error", reject);
    req.end(JSON.stringify(body));
  });
}

test("back answers 204 after going back and an empty 409 on the same connection when there is nowhere to go", async (t) => {
  const config = { ...testStation(0).options, width: 800, height: 480 };
  const results = [true, false];
  const calls = [];
  const handlers = {
    config, log: { debug() {} }, touch() { calls.push("touch"); },
    back: () => new Promise((resolve) => setTimeout(() => { calls.push("back"); resolve(results.shift()); }, 30)),
  };
  const server = secureTouchServer(handlers);
  await new Promise(resolve => server.listen(0, "127.0.0.1", resolve));
  const agent = new https.Agent({ keepAlive: true, maxSockets: 1 });
  t.after(() => { agent.destroy(); server.close(); });
  const port = server.address().port;
  const went = await request(port, config, agent, { type: "back" });
  assert.deepEqual([went.status, went.body, calls], [204, "", ["back"]]);
  const none = await request(port, config, agent, { type: "back" });
  assert.deepEqual([none.status, none.body, none.headers["content-length"], calls], [409, "", "0", ["back", "back"]]);
  assert.notEqual(none.headers.connection, "close");
  assert.equal(none.socket, went.socket);
});
