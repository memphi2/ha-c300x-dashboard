// The real pipeline against a local page: Chromium, ffmpeg and the RTSP
// server. Opt-in, because it needs those three programs:
//
//   RENDERER_INTEGRATION=1 RENDERER_GO2RTC=/path/to/go2rtc node --test tests/integration.test.mjs

import { testStation } from "../src/selftest-touch.js";
import assert from "node:assert/strict";
import { mkdtempSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import test from "node:test";

import { startRenderer } from "../src/app.js";
import { createLog } from "../src/log.js";
import { executables } from "../src/main.js";
import { parseOptions } from "../src/options.js";
import { removeDir } from "../src/workdir.js";
import { fetchBuffer, pngSize, probeStream, waitFor } from "../src/selftest.js";
import { freePort, sleep, startPage, watchStream } from "./support.mjs";

const enabled = process.env.RENDERER_INTEGRATION === "1";

test("pipeline: stream, still, touch and idle stop", { skip: !enabled && "set RENDERER_INTEGRATION=1", timeout: 120000 }, async (t) => {
  const page = await startPage();
  const workDir = mkdtempSync(path.join(os.tmpdir(), "renderer-it-"));
  const lines = [];
  const { config, errors } = parseOptions({
    touch_enabled: true, touch_https_port: await freePort(),
    ha_url: page.url,
    access_token: "integration-test-no-real-token",
    dashboards: ["/page"],
    rtsp_port: Number(process.env.RENDERER_TEST_RTSP_PORT) || await freePort(),
    http_port: Number(process.env.RENDERER_TEST_HTTP_PORT) || await freePort(),
    idle_stop_seconds: 2,
  });
  assert.equal(errors, undefined);
  const tools = executables();
  const station = testStation(config.touch_https_port);
  Object.assign(config, station.options);
  const renderer = await startRenderer({
    config,
    log: createLog({ level: "debug", secrets: config.secrets, write: (line) => lines.push(line) }),
    executables: tools,
    workDir,
    noSandbox: process.env.RENDERER_NO_SANDBOX === "1",
  });
  const httpBase = `http://127.0.0.1:${config.http_port}`;
  const rtspUrl = `rtsp://127.0.0.1:${config.rtsp_port}/${config.rtsp_path}`;
  t.after(async () => {
    await renderer.stop();
    await page.stop();
    removeDir(workDir);
    if (process.env.RENDERER_TEST_LOG) process.stderr.write(lines.join(""));
  });

  await waitFor(() => renderer.browser.state === "ready", { timeoutMs: 60000, what: "page ready" });

  await t.test("the still is the picture without the header while nothing is encoded", async () => {
    assert.equal(renderer.encoder.running, false);
    const still = await fetchBuffer(`${httpBase}/still.png`);
    assert.equal(still.status, 200);
    assert.deepEqual(pngSize(still.body), { width: 800, height: 480 });
    const jpeg = await fetchBuffer(`${httpBase}/still.jpg`);
    assert.equal(jpeg.body.readUInt16BE(0), 0xffd8);
  });

  await t.test("the stream is H.264 baseline 800x480 at 15 fps without B-frames", async () => {
    const stream = await probeStream(tools.ffprobe, rtspUrl);
    assert.equal(stream.codec_name, "h264");
    assert.match(stream.profile, /Baseline/);
    assert.equal(stream.width, 800);
    assert.equal(stream.height, 480);
    assert.equal(stream.r_frame_rate, "15/1");
    assert.equal(stream.has_b_frames, 0);
    assert.equal(stream.pix_fmt, "yuv420p");
  });

  await t.test("a touch reaches the page below the header and shows in the stream", async () => {
    const seen = [];
    const viewer = watchStream(tools.ffmpeg, rtspUrl, (brightness, at) => seen.push({ brightness, at }));
    await waitFor(() => viewer.frames >= 15, { timeoutMs: 20000, what: "stream pictures" });
    assert.ok(seen.at(-1).brightness < 60, "the page starts dark");

    const sentAt = Date.now();
    assert.equal(await station.post({ type: "down", x: 100, y: 50 }), 204);
    const changed = await waitFor(() => seen.find((frame) => frame.at >= sentAt && frame.brightness > 180), { timeoutMs: 5000, stepMs: 5, what: "a bright picture" });
    const delay = changed.at - sentAt;
    assert.equal(await station.post({ type: "up", x: 100, y: 50 }), 204);
    await viewer.stop();
    t.diagnostic(`touch to changed picture at the viewer: ${delay} ms`);
    assert.ok(delay < 1500, `touch took ${delay} ms`);

    await waitFor(() => page.reports.some((report) => report.end), { timeoutMs: 3000, what: "touch end at the page" });
    const down = page.reports.find((report) => report.x !== undefined);
    assert.deepEqual({ x: down.x, y: down.y }, { x: "100", y: "106" });
  });

  await t.test("a finger moving up scrolls the page", async () => {
    page.reports.length = 0;
    await station.post({ type: "down", x: 400, y: 400 });
    for (let y = 380; y >= 100; y -= 20) {
      await station.post({ type: "move", x: 400, y });
      await sleep(20);
    }
    await station.post({ type: "up", x: 400, y: 100 });
    const end = await waitFor(() => page.reports.find((report) => report.end), { timeoutMs: 3000, what: "touch end at the page" });
    assert.ok(Number(end.scroll) > 100, `scrolled ${end.scroll} px`);
  });

  await t.test("a horizontal swipe keeps the dashboard: no history entry to go back to", async () => {
    const href = async () => (await renderer.browser.send("Runtime.evaluate", { expression: "[location.href, history.length]", returnByValue: true })).result.value;
    assert.deepEqual(await href(), [config.pageUrls[0], 1]);
    for (const [from, to] of [[50, 750], [750, 50]]) {
      await station.post({ type: "down", x: from, y: 300 });
      for (let i = 1; i <= 15; i++) {
        await station.post({ type: "move", x: from + ((to - from) * i) / 15, y: 300 });
        await sleep(15);
      }
      await station.post({ type: "up", x: to, y: 300 });
      await sleep(1200);
      assert.deepEqual(await href(), [config.pageUrls[0], 1]);
    }
    assert.equal(renderer.browser.state, "ready");
    assert.equal(renderer.browser.returns.count, 0);
  });

  await t.test("a page that leaves the dashboard is opened again", async () => {
    await renderer.browser.send("Runtime.evaluate", { expression: "location.href = 'about:blank'" });
    await waitFor(() => renderer.browser.returns.count === 1, { timeoutMs: 5000, what: "the guard" });
    await waitFor(() => renderer.browser.state === "ready", { timeoutMs: 30000, what: "page ready again" });
    const href = (await renderer.browser.send("Runtime.evaluate", { expression: "[location.href, history.length]", returnByValue: true })).result.value;
    assert.deepEqual(href, [config.pageUrls[0], 1]);
    const health = JSON.parse((await fetchBuffer(`${httpBase}/health`)).body.toString("utf8"));
    assert.equal(health.dashboard_returns, 1);
    assert.equal(health.last_left_to, "about:blank");
  });

  await t.test("the encoder stops after the last viewer and starts for the next one", async () => {
    await waitFor(() => !renderer.encoder.running, { timeoutMs: 15000, what: "encoder stop" });
    const viewer = watchStream(tools.ffmpeg, rtspUrl, () => {});
    await waitFor(() => viewer.frames > 0, { timeoutMs: 15000, stepMs: 10, what: "first picture" });
    t.diagnostic(`first picture from a stopped encoder: ${viewer.firstFrameMs} ms`);
    await viewer.stop();
    assert.ok(viewer.firstFrameMs < 5000);
  });

  await t.test("the log holds no token", () => {
    assert.ok(!lines.join("").includes(config.access_token));
  });
});

test("always encoding: the stream is ready at the start and keeps going after a reload", { skip: !enabled && "set RENDERER_INTEGRATION=1", timeout: 120000 }, async (t) => {
  const page = await startPage();
  const workDir = mkdtempSync(path.join(os.tmpdir(), "renderer-it-"));
  const { config } = parseOptions({
    touch_enabled: true, touch_https_port: await freePort(),
    ha_url: page.url,
    access_token: "integration-test-no-real-token",
    dashboards: ["/page"],
    rtsp_port: await freePort(),
    http_port: await freePort(),
    always_encode: true,
  });
  const tools = executables();
  const station = testStation(config.touch_https_port);
  Object.assign(config, station.options);
  const renderer = await startRenderer({
    config,
    log: createLog({ level: "warning", write: () => {} }),
    executables: tools,
    workDir,
    noSandbox: process.env.RENDERER_NO_SANDBOX === "1",
  });
  t.after(async () => {
    await renderer.stop();
    await page.stop();
    removeDir(workDir);
  });
  await waitFor(() => renderer.browser.state === "ready" && renderer.pacer.captured > 0, { timeoutMs: 60000, what: "pictures without a viewer" });
  const seen = [];
  const viewer = watchStream(tools.ffmpeg, `rtsp://127.0.0.1:${config.rtsp_port}/${config.rtsp_path}`, (_brightness, at) => seen.push(at));
  t.after(() => viewer.stop());
  await waitFor(() => viewer.frames > 0, { timeoutMs: 15000, stepMs: 10, what: "first picture" });
  t.diagnostic(`first picture with the encoder running: ${viewer.firstFrameMs} ms`);

  const capturedBefore = renderer.pacer.captured;
  await renderer.browser.reload("test");
  await waitFor(() => renderer.browser.state === "ready" && renderer.pacer.captured > capturedBefore, { timeoutMs: 30000, what: "pictures after the reload" });
  const count = seen.length;
  await sleep(1000);
  assert.ok(seen.length - count >= 12, `${seen.length - count} pictures in the second after the reload`);
  assert.equal(renderer.encoder.restarts, 0);
});

test("several dashboards: a sideways swipe switches them while the stream goes on", { skip: !enabled && "set RENDERER_INTEGRATION=1", timeout: 120000 }, async (t) => {
  const page = await startPage();
  const workDir = mkdtempSync(path.join(os.tmpdir(), "renderer-it-"));
  const lines = [];
  const { config, errors } = parseOptions({
    touch_enabled: true, touch_https_port: await freePort(),
    ha_url: page.url,
    access_token: "integration-test-no-real-token",
    dashboards: ["/ha/one", "/ha/two", "/page"],
    url_query: "kiosk",
    rtsp_port: await freePort(),
    http_port: await freePort(),
    idle_stop_seconds: 1,
  });
  assert.equal(errors, undefined);
  const tools = executables();
  const station = testStation(config.touch_https_port);
  Object.assign(config, station.options);
  const renderer = await startRenderer({
    config,
    log: createLog({ level: "debug", write: (line) => lines.push(line) }),
    executables: tools,
    workDir,
    noSandbox: process.env.RENDERER_NO_SANDBOX === "1",
  });
  const httpBase = `http://127.0.0.1:${config.http_port}`;
  let viewer = null;
  t.after(async () => {
    if (viewer) await viewer.stop();
    await renderer.stop();
    await page.stop();
    removeDir(workDir);
    if (process.env.RENDERER_TEST_LOG) process.stderr.write(lines.join(""));
  });
  const where = async () => (await renderer.browser.send("Runtime.evaluate", {
    expression: "({ href: location.href, history: history.length, loadedAt: window.loadedAt ?? null })",
    returnByValue: true,
  })).result.value;
  const health = async () => JSON.parse((await fetchBuffer(`${httpBase}/health`)).body.toString("utf8"));
  const drag = async (from, to, moves = 15) => {
    await station.post({ type: "down", x: from.x, y: from.y });
    for (let i = 1; i <= moves; i++) {
      await station.post({ type: "move", x: from.x + ((to.x - from.x) * i) / moves, y: from.y + ((to.y - from.y) * i) / moves });
      await sleep(15);
    }
    await station.post({ type: "up", x: to.x, y: to.y });
  };
  const left = () => drag({ x: 700, y: 300 }, { x: 100, y: 300 });
  const right = () => drag({ x: 100, y: 300 }, { x: 700, y: 300 });
  const shown = (url) => waitFor(async () => renderer.browser.state === "ready" && (await where()).href === url, { timeoutMs: 30000, stepMs: 10, what: `${url} shown` });

  await waitFor(() => renderer.browser.state === "ready", { timeoutMs: 60000, what: "page ready" });
  viewer = watchStream(tools.ffmpeg, `rtsp://127.0.0.1:${config.rtsp_port}/${config.rtsp_path}`, () => {});
  await waitFor(() => viewer.frames >= 5, { timeoutMs: 20000, what: "stream pictures" });
  const first = await where();
  assert.equal(first.href, `${page.url}/ha/one?kiosk`);
  assert.equal((await health()).dashboard_index, 0);

  await t.test("swipe left: the next dashboard, in the page, without the page getting the drag", async () => {
    page.reports.length = 0;
    const sentAt = Date.now();
    await left();
    await shown(`${page.url}/ha/two?kiosk`);
    t.diagnostic(`swipe up to the next dashboard in the page: ${Date.now() - sentAt} ms`);
    const now = await where();
    assert.equal(now.loadedAt, first.loadedAt, "not loaded again");
    assert.equal(now.history, 1);
    assert.deepEqual(await health().then((state) => [state.dashboard_index, state.dashboard_path]), [1, "/ha/two"]);
    await waitFor(() => page.reports.some((report) => report.routed), { timeoutMs: 3000, what: "the stand-in router" });
    const cancel = await waitFor(() => page.reports.find((report) => report.cancel), { timeoutMs: 3000, what: "touch cancel at the page" });
    assert.ok(Number(cancel.moves) <= 1, `${cancel.moves} moves reached the page`);
    assert.ok(!page.reports.some((report) => report.end), "no touch end at the page");
  });

  await t.test("the swipe request does the same; after the last comes the first", async () => {
    await station.post({ type: "swipe", x1: 700, y1: 300, x2: 100, y2: 300 });
    await shown(`${page.url}/page?kiosk`);
    // Load the plain page: it has no frontend to switch in, so the next
    // swipe opens the dashboard.
    await renderer.browser.reload("test");
    await shown(`${page.url}/page?kiosk`);
    await left();
    await shown(`${page.url}/ha/one?kiosk`);
    const now = await where();
    assert.notEqual(now.loadedAt, first.loadedAt, "loaded");
    assert.equal(now.history, 1);
    assert.equal((await health()).dashboard_index, 0);
  });

  await t.test("swipe right: the previous dashboard, before the first the last", async () => {
    await right();
    await shown(`${page.url}/page?kiosk`);
    assert.equal((await health()).dashboard_index, 2);
    await right();
    await shown(`${page.url}/ha/two?kiosk`);
  });

  await t.test("a vertical scroll and a tap still reach the page", async () => {
    page.reports.length = 0;
    await drag({ x: 400, y: 400 }, { x: 400, y: 100 });
    const end = await waitFor(() => page.reports.find((report) => report.end), { timeoutMs: 3000, what: "touch end at the page" });
    assert.ok(Number(end.scroll) > 100, `scrolled ${end.scroll} px`);
    // Chromium may coalesce moves. Check the completed scroll on the same
    // dashboard; the gesture unit test checks every dispatched move.
    assert.ok(!page.reports.some((report) => report.cancel), "scroll was not cancelled");
    assert.equal((await where()).href, `${page.url}/ha/two?kiosk`);
    page.reports.length = 0;
    await station.post({ type: "tap", x: 300, y: 200 });
    await waitFor(() => page.reports.some((report) => report.end), { timeoutMs: 3000, what: "tap end at the page" });
    assert.ok(!page.reports.some((report) => report.cancel));
    assert.equal((await health()).dashboard_index, 1);
  });

  await t.test("the stream ran through every switch with one encoder", async () => {
    const frames = viewer.frames;
    await sleep(1000);
    assert.ok(viewer.frames - frames >= 10, `${viewer.frames - frames} pictures in a second`);
    assert.equal(renderer.encoder.restarts, 0);
    assert.equal(renderer.browser.returns.count, 0);
  });
});
