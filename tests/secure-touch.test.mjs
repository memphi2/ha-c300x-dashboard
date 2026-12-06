import assert from "node:assert/strict";
import test from "node:test";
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
