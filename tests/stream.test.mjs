// The encoder command, the frame pacer and the RTSP gate, without the real
// programs.

import assert from "node:assert/strict";
import net from "node:net";
import test from "node:test";

import { ffmpegArgs, go2rtcConfig } from "../src/encoder.js";
import { Gate } from "../src/gate.js";
import { createLog } from "../src/log.js";
import { parseOptions } from "../src/options.js";
import { Pacer } from "../src/pacer.js";
import { sleep } from "./support.mjs";

const options = (extra = {}) => parseOptions({ ha_url: "http://ha:8123", access_token: "t".repeat(40), ...extra }).config;
const value = (args, flag) => args[args.indexOf(flag) + 1];

test("the stream is H.264 baseline without B-frames, low latency, with the set rate and key frame distance", () => {
  const args = ffmpegArgs(options(), "rtsp://127.0.0.1:1/dash");
  assert.equal(value(args, "-profile:v"), "baseline");
  assert.equal(value(args, "-tune"), "zerolatency");
  assert.equal(value(args, "-preset"), "medium");
  assert.equal(value(args, "-bf"), "0");
  assert.equal(value(args, "-g"), "7");
  assert.equal(value(args, "-keyint_min"), "7");
  assert.equal(value(args, "-b:v"), "3000k");
  assert.equal(value(args, "-maxrate"), "3000k");
  assert.equal(value(args, "-bufsize"), "3000k");
  assert.equal(value(args, "-probesize"), "32");
  assert.equal(value(args, "-vf"), "scale=800:536:flags=bilinear:in_range=pc:out_range=tv,crop=800:480:0:56,format=yuv420p");
  assert.equal(value(args, "-framerate"), "15");
  assert.equal(value(args, "-fps_mode"), "passthrough");
  assert.equal(args.at(-1), "rtsp://127.0.0.1:1/dash");
  assert.equal(value(args, "-rtsp_transport"), "tcp");
});

test("encoder options follow the app options", () => {
  const args = ffmpegArgs(options({ fps: 25, keyframe_interval: 2, bitrate: 1500, vbv_buffer: 500, x264_preset: "veryfast", hide_header: false }), "rtsp://x/y");
  assert.equal(value(args, "-g"), "50");
  assert.equal(value(args, "-b:v"), "1500k");
  assert.equal(value(args, "-bufsize"), "500k");
  assert.equal(value(args, "-preset"), "veryfast");
  assert.equal(value(args, "-vf"), "scale=800:480:flags=bilinear:in_range=pc:out_range=tv,format=yuv420p");
  assert.equal(value(args, "-framerate"), "25");
});

test("the local RTSP server listens on loopback only and offers the stream path", () => {
  const text = go2rtcConfig({ apiPort: 1, rtspPort: 2, path: "dash" });
  assert.match(text, /^api:\n {2}listen: "127\.0\.0\.1:1"$/m);
  assert.match(text, /^rtsp:\n {2}listen: "127\.0\.0\.1:2"$/m);
  assert.match(text, /^webrtc:\n {2}listen: ""$/m);
  assert.match(text, /^streams:\n {2}dash:$/m);
});

function manualClock() {
  let tick = null;
  let now = 0;
  return {
    Date: { now: () => now },
    setInterval: (fn) => { tick = fn; return 1; },
    clearInterval: () => { tick = null; },
    tick: () => { now += 66; tick?.(); },
    get running() { return tick !== null; },
  };
}

test("the pacer sends the newest picture each tick and repeats it while nothing changes", () => {
  const clock = manualClock();
  const written = [];
  const acks = [];
  const pacer = new Pacer({ fps: 15, write: (picture) => written.push(picture), clock });
  pacer.start();
  pacer.frame("a", () => acks.push("a"));
  // The first picture goes out at once.
  assert.deepEqual(written, ["a"]);
  assert.deepEqual(acks, ["a"]);
  clock.tick();
  clock.tick();
  assert.deepEqual(written, ["a", "a", "a"]);
  pacer.frame("b", () => acks.push("b"));
  pacer.frame("c", () => acks.push("c"));
  assert.deepEqual(acks, ["a"]);
  // The newest picture is shown; one picture is acknowledged per tick, so
  // the browser captures at the stream's rate.
  clock.tick();
  assert.deepEqual(written.slice(3), ["c"]);
  assert.deepEqual(acks, ["a", "b"]);
  pacer.frame("d", () => acks.push("d"));
  clock.tick();
  assert.deepEqual(written.slice(4), ["d"]);
  assert.deepEqual(acks, ["a", "b", "c"]);
  clock.tick();
  clock.tick();
  assert.deepEqual(written.slice(5), ["d", "d"]);
  assert.deepEqual(acks, ["a", "b", "c", "d"]);
  assert.equal(pacer.captured, 4);
});

test("a stopped pacer acknowledges everything and forgets the pictures", () => {
  const clock = manualClock();
  const written = [];
  const acks = [];
  const pacer = new Pacer({ fps: 15, write: (picture) => written.push(picture), clock });
  pacer.start();
  pacer.frame("a", () => {});
  clock.tick();
  pacer.frame("b", () => acks.push("b"));
  pacer.frame("c", () => acks.push("c"));
  pacer.stop();
  assert.deepEqual(acks, ["b", "c"]);
  assert.equal(clock.running, false);
  pacer.frame("d", () => acks.push("d"));
  assert.deepEqual(acks, ["b", "c", "d"]);
  pacer.start();
  clock.tick();
  assert.deepEqual(written, ["a", "a"]);
});

test("after the page is gone its last unshown picture is not shown", () => {
  const clock = manualClock();
  const written = [];
  const pacer = new Pacer({ fps: 15, write: (picture) => written.push(picture), clock });
  pacer.start();
  pacer.frame("a", () => {});
  pacer.frame("old page", () => {});
  pacer.release();
  clock.tick();
  assert.deepEqual(written, ["a", "a"]);
});

async function gateWith(ensureStream) {
  const received = [];
  const upstream = net.createServer((socket) => {
    socket.on("data", (chunk) => {
      received.push(chunk.toString());
      socket.write(`echo ${chunk}`);
    });
  });
  await new Promise((resolve) => upstream.listen(0, "127.0.0.1", resolve));
  const gate = new Gate({ upstreamPort: upstream.address().port, ensureStream, log: createLog({ write: () => {} }) });
  await gate.listen(0, "127.0.0.1");
  const counts = [];
  gate.on("clients", (count) => counts.push(count));
  return {
    gate,
    counts,
    received,
    port: gate.server.address().port,
    close: async () => {
      await gate.close();
      await new Promise((resolve) => upstream.close(resolve));
    },
  };
}

function connect(port) {
  const socket = net.connect(port, "127.0.0.1");
  const data = [];
  socket.on("data", (chunk) => data.push(chunk.toString()));
  const closed = new Promise((resolve) => socket.on("close", resolve));
  return { socket, data, closed };
}

test("shutdown closes silent peers without counting them or waiting for their first request", async () => {
  const setup = await gateWith(() => assert.fail("unexpected viewer"));
  const accepted = new Promise((resolve) => setup.gate.server.once("connection", resolve));
  const peer = connect(setup.port);
  await accepted;
  const closing = setup.close();
  try {
    assert.equal(await Promise.race([closing.then(() => true), sleep(300).then(() => false)]), true);
    await peer.closed;
    assert.deepEqual(setup.counts, []);
  } finally {
    peer.socket.destroy();
    await closing;
  }
});

test("the gate starts the stream on the first request, passes it on and counts viewers", async (t) => {
  let ensured = 0;
  const setup = await gateWith(async () => {
    ensured += 1;
    await sleep(30);
  });
  t.after(setup.close);
  const bare = connect(setup.port);
  await sleep(50);
  assert.equal(ensured, 0, "a bare connection starts nothing");
  bare.socket.destroy();

  const viewer = connect(setup.port);
  viewer.socket.write("OPTIONS rtsp://x/dash RTSP/1.0\r\n\r\n");
  for (let i = 0; i < 50 && viewer.data.length === 0; i++) await sleep(10);
  assert.equal(ensured, 1);
  assert.deepEqual(setup.received, ["OPTIONS rtsp://x/dash RTSP/1.0\r\n\r\n"]);
  assert.equal(viewer.data.join(""), "echo OPTIONS rtsp://x/dash RTSP/1.0\r\n\r\n");
  assert.equal(setup.gate.clients.size, 1);
  viewer.socket.destroy();
  for (let i = 0; i < 50 && setup.gate.clients.size; i++) await sleep(10);
  assert.deepEqual(setup.counts, [1, 0]);
});

test("the gate closes a viewer when the stream cannot start, and drops all on request", async (t) => {
  const failing = await gateWith(async () => { throw new Error("no stream"); });
  t.after(failing.close);
  const refused = connect(failing.port);
  refused.socket.write("DESCRIBE rtsp://x/dash RTSP/1.0\r\n\r\n");
  await refused.closed;
  assert.deepEqual(failing.received, []);

  const working = await gateWith(async () => {});
  t.after(working.close);
  const viewer = connect(working.port);
  viewer.socket.write("PLAY rtsp://x/dash RTSP/1.0\r\n\r\n");
  for (let i = 0; i < 50 && viewer.data.length === 0; i++) await sleep(10);
  working.gate.dropAll();
  await viewer.closed;
});
