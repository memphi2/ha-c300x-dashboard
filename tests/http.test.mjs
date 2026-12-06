// The HTTP port with stand-ins for the browser: still, touch and health.

import assert from "node:assert/strict";
import http from "node:http";
import test from "node:test";

import { createHandler } from "../src/http.js";
import { createLog } from "../src/log.js";
import { parseOptions } from "../src/options.js";
import { fetchBuffer } from "../src/selftest.js";

async function serve(extra = {}, overrides = {}) {
  const config = parseOptions({ ha_url: "http://ha:8123", access_token: "t".repeat(40), ...extra }).config;
  const touches = [];
  const stills = [];
  const lines = [];
  let healthy = true;
  const handler = createHandler({
    config,
    log: createLog({ level: "debug", write: (line) => lines.push(line) }),
    still: async (format) => {
      stills.push(format);
      return Buffer.from(`${format}-picture`);
    },
    touch: (steps) => touches.push(steps),
    health: () => ({ ok: healthy, page: "ready" }),
    ...overrides,
  });
  const server = http.createServer(handler);
  await new Promise((resolve) => server.listen(0, "127.0.0.1", resolve));
  const base = `http://127.0.0.1:${server.address().port}`;
  return {
    base,
    touches,
    stills,
    lines,
    setHealthy: (value) => { healthy = value; },
    close: () => new Promise((resolve) => {
      server.close(resolve);
      server.closeAllConnections();
    }),
  };
}

const post = (url, body) => fetchBuffer(url, { method: "POST", body: typeof body === "string" ? body : JSON.stringify(body) });

test("the still comes in the configured format or the one its name asks for", async (t) => {
  const server = await serve({ still_format: "jpeg" });
  t.after(server.close);
  const plain = await fetchBuffer(`${server.base}/still`);
  assert.equal(plain.status, 200);
  assert.equal(plain.headers["content-type"], "image/jpeg");
  assert.equal(plain.headers["cache-control"], "no-store");
  assert.equal(plain.body.toString(), "jpeg-picture");
  assert.equal((await fetchBuffer(`${server.base}/still.png?t=1`)).headers["content-type"], "image/png");
  assert.equal((await fetchBuffer(`${server.base}/still.jpg`)).headers["content-type"], "image/jpeg");
  const head = await fetchBuffer(`${server.base}/still.png`, { method: "HEAD" });
  assert.equal(head.status, 200);
  assert.equal(head.body.length, 0);
  assert.equal((await post(`${server.base}/still`, "")).status, 405);
  assert.deepEqual(server.stills, ["jpeg", "png", "jpeg", "png"]);
});

test("without any picture yet the still answers 503", async (t) => {
  const server = await serve({}, { still: async () => { throw new Error("no page"); } });
  t.after(server.close);
  const answer = await fetchBuffer(`${server.base}/still`);
  assert.equal(answer.status, 503);
});

test("HTTP never dispatches a touch, even when touch is enabled", async (t) => {
  const server = await serve({ touch_enabled: true });
  t.after(server.close);
  const res = await post(server.base + "/touch", { type: "down", x: 1, y: 1 });
  assert.equal(res.status, 404);
  assert.deepEqual(server.touches, []);
});

test("with touch turned off the touch address answers 404", async (t) => {
  const server = await serve({ touch_enabled: false });
  t.after(server.close);
  assert.equal((await post(`${server.base}/touch`, { type: "down", x: 1, y: 2 })).status, 404);
  assert.deepEqual(server.touches, []);
});

test("health answers 200 or 503 with the state; other paths 404", async (t) => {
  const server = await serve();
  t.after(server.close);
  const good = await fetchBuffer(`${server.base}/health`);
  assert.equal(good.status, 200);
  assert.deepEqual(JSON.parse(good.body.toString()), { ok: true, page: "ready" });
  server.setHealthy(false);
  assert.equal((await fetchBuffer(`${server.base}/health`)).status, 503);
  assert.equal((await fetchBuffer(`${server.base}/`)).status, 404);
  assert.equal((await fetchBuffer(`${server.base}/still.gif`)).status, 404);
});
