import assert from "node:assert/strict";
import { once } from "node:events";
import net from "node:net";
import test from "node:test";
import { setTimeout as sleep } from "node:timers/promises";

import { Gate } from "../src/gate.js";

const request = (method) => Buffer.from(`${method} rtsp://localhost/dash RTSP/1.0\r\nCSeq: 1\r\n\r\n`);

async function localViewer(t) {
  const received = [];
  let starts = 0;
  const upstream = net.createServer((peer) => peer.on("data", (chunk) => {
    received.push(chunk);
    peer.write(chunk);
  }));
  upstream.listen(0, "127.0.0.1");
  await once(upstream, "listening");
  const gate = new Gate({ upstreamPort: upstream.address().port, ensureStream: async () => { starts++; },
    headerTimeoutMs: 200, log: { warning() {} } });
  await gate.listen(0, "127.0.0.1");
  const viewer = net.connect(gate.server.address().port, "127.0.0.1");
  await once(viewer, "connect");
  viewer.resume();
  const closed = once(viewer, "close");
  t.after(async () => {
    viewer.destroy();
    await gate.close();
    await new Promise((resolve) => upstream.close(resolve));
  });
  return { viewer, gate, received, starts: () => starts, closed };
}

async function assertClosed(closed) {
  assert.equal(await Promise.race([closed.then(() => true), sleep(800).then(() => false)]), true);
}

test("the header deadline runs from accept, not from the last byte", async (t) => {
  const { viewer, closed, starts } = await localViewer(t);
  const interval = setInterval(() => viewer.write("O"), 30);
  try {
    await assertClosed(closed);
    assert.equal(starts(), 0);
  } finally {
    clearInterval(interval);
  }
});

for (const method of ["ANNOUNCE", "RECORD"]) {
  test(`the public gate does not start a publisher for ${method}`, async (t) => {
    const { viewer, closed, starts, received } = await localViewer(t);
    viewer.write(request(method));
    await assertClosed(closed);
    assert.equal(starts(), 0);
    assert.deepEqual(received, []);
  });
}

test("viewer commands and fragmented interleaved media survive; later publisher commands do not", async (t) => {
  const { viewer, received, closed, starts } = await localViewer(t);
  const played = Buffer.concat([request("OPTIONS"), request("DESCRIBE"), request("SETUP"), request("PLAY")]);
  const media = Buffer.from([36, 1, 0, 7, 0, 13, 10, 13, 10, 36, 255]);
  const keepalive = request("GET_PARAMETER");
  const expected = Buffer.concat([played, media, keepalive]);
  const echoed = [];
  viewer.on("data", (chunk) => echoed.push(chunk));
  viewer.write(played.subarray(0, 7));
  await sleep(20);
  assert.equal(starts(), 0);
  viewer.write(Buffer.concat([played.subarray(7), media.subarray(0, 2)]));
  viewer.write(Buffer.concat([media.subarray(2), keepalive]));
  for (let i = 0; i < 80 && Buffer.concat(echoed).length < expected.length; i++) await sleep(10);
  assert.deepEqual(Buffer.concat(echoed), expected);
  await sleep(250);
  assert.equal(viewer.destroyed, false, "idle playback is not an incomplete header");
  viewer.write(request("RECORD"));
  await assertClosed(closed);
  assert.deepEqual(Buffer.concat(received), expected);
});

test("an incomplete subsequent request times out without reaching the local server", async (t) => {
  const { viewer, received, closed } = await localViewer(t);
  const options = request("OPTIONS");
  viewer.write(options);
  await once(viewer, "data");
  viewer.write("DESCRIBE ");
  await assertClosed(closed);
  assert.deepEqual(Buffer.concat(received), options);
});

for (const [label, field] of [
  ["oversized header", "X-Test: " + "x".repeat(8192)],
  ["nonempty request body", "Content-Length: 8"],
  ["ambiguous framing", "Transfer-Encoding: chunked"],
]) {
  test(`reject ${label} before admitting a viewer`, async (t) => {
    const { viewer, received, starts, closed } = await localViewer(t);
    viewer.write(`OPTIONS * RTSP/1.0\r\n${field}\r\n\r\n`);
    await assertClosed(closed);
    assert.equal(starts(), 0);
    assert.deepEqual(received, []);
  });
}
