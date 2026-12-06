#!/usr/bin/env node
// Measures the renderer on this host: stream start, CPU and memory of
// Chromium and ffmpeg while the page rests and while it scrolls, and the time
// from a touch to the changed picture at a viewer.
//
//   RENDERER_GO2RTC=/path/to/go2rtc node scripts/measure.mjs [options]
//
//   --seconds N        length of the idle and the scroll window (10)
//   --always           encode all the time (start time without encoder start)
//   --ha               a real dashboard: RENDERER_HA_URL, RENDERER_ACCESS_TOKEN
//                      and RENDERER_DASHBOARDS; no touch-to-picture test
//   --scroll-x X       x of the scroll gestures; keep it on empty background (12)
//   --viewer-cpus L    CPU list for the viewer (taskset), when this script
//                      itself runs pinned with taskset -c

import { testStation } from "../src/selftest-touch.js";
import { mkdtempSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import { parseArgs } from "node:util";

import { startRenderer } from "../src/app.js";
import { createLog } from "../src/log.js";
import { executables } from "../src/main.js";
import { parseOptions } from "../src/options.js";
import { removeDir } from "../src/workdir.js";
import { treeCpuTicks, treeMemoryMb } from "../src/procstat.js";
import { fetchBuffer, waitFor } from "../src/selftest.js";
import { freePort, sleep, startPage, watchStream } from "../tests/support.mjs";

const { values: args } = parseArgs({
  options: {
    seconds: { type: "string", default: "10" },
    always: { type: "boolean", default: false },
    ha: { type: "boolean", default: false },
    "scroll-x": { type: "string", default: "12" },
    "viewer-cpus": { type: "string" },
  },
});
const seconds = Number(args.seconds);
const TICKS_PER_SECOND = 100;
const out = (line) => process.stdout.write(`${line}\n`);

function viewerTools(tools) {
  if (!args["viewer-cpus"]) return tools.ffmpeg;
  return { command: "taskset", prefix: ["-c", args["viewer-cpus"], tools.ffmpeg] };
}

function watch(tools, url, onFrame) {
  const viewer = viewerTools(tools);
  if (typeof viewer === "string") return watchStream(viewer, url, onFrame);
  return watchStream(viewer.command, url, onFrame, viewer.prefix);
}

// CPU in % of one core and memory in MB of a process tree over a window.
// Memory is read at the ends only: reading smaps blocks this process, which
// also runs the renderer's pacer.
async function sample(pid, ms) {
  const cpuBefore = treeCpuTicks(pid);
  const memoryBefore = treeMemoryMb(pid);
  const started = Date.now();
  await sleep(ms);
  const cpu = ((treeCpuTicks(pid) - cpuBefore) / TICKS_PER_SECOND) / ((Date.now() - started) / 1000) * 100;
  return { cpu: Math.round(cpu), memory: Math.round(Math.max(memoryBefore, treeMemoryMb(pid))) };
}

async function window(renderer, label, during) {
  const chromium = renderer.browser.process.child.pid;
  const ffmpeg = renderer.encoder.child?.pid;
  let stop = false;
  const work = during ? (async () => { while (!stop) await during(); })() : Promise.resolve();
  const framesBefore = renderer.pacer.captured;
  const [browser, encoder] = await Promise.all([
    sample(chromium, seconds * 1000),
    ffmpeg ? sample(ffmpeg, seconds * 1000) : Promise.resolve(null),
  ]);
  stop = true;
  await work;
  const captured = (renderer.pacer.captured - framesBefore) / seconds;
  out(`${label}: Chromium ${browser.cpu} % CPU, ${browser.memory} MB; ffmpeg ${encoder ? `${encoder.cpu} % CPU, ${encoder.memory} MB` : "not running"}; browser pictures ${captured.toFixed(1)}/s`);
}

async function main() {
  const tools = executables();
  const page = args.ha ? null : await startPage();
  const workDir = mkdtempSync(path.join(os.tmpdir(), "renderer-measure-"));
  const raw = args.ha
    ? { ha_url: process.env.RENDERER_HA_URL, access_token: process.env.RENDERER_ACCESS_TOKEN, dashboards: process.env.RENDERER_DASHBOARDS }
    : { ha_url: page.url, access_token: "measure-no-real-token", dashboards: ["/page"] };
  const { config, errors } = parseOptions({
    touch_enabled: true, touch_https_port: await freePort(),
    ...raw,
    rtsp_port: await freePort(),
    http_port: await freePort(),
    idle_stop_seconds: 1,
    always_encode: args.always,
  });
  if (errors) throw new Error(errors.join("; "));
  const log = createLog({ level: "warning", secrets: config.secrets, write: (line) => process.stderr.write(line) });
  const station = testStation(config.touch_https_port);
  Object.assign(config, station.options);
  const renderer = await startRenderer({ config, log, executables: tools, workDir, noSandbox: process.env.RENDERER_NO_SANDBOX === "1" });
  const httpBase = `http://127.0.0.1:${config.http_port}`;
  const rtspUrl = `rtsp://127.0.0.1:${config.rtsp_port}/${config.rtsp_path}`;
  out(`host: ${os.cpus().length} CPUs (${os.cpus()[0].model}); affinity of this run: ${process.env.MEASURE_CPUS ?? "all"}; ${args.always ? "encoder always on" : "encoder on demand"}`);
  try {
    const startedAt = Date.now();
    await waitFor(() => renderer.browser.state === "ready", { timeoutMs: 60000, what: "page ready" });
    out(`page shown ${Date.now() - startedAt} ms after the start`);
    await sleep(3000);

    const stillAt = Date.now();
    const still = await fetchBuffer(`${httpBase}/still.png`);
    out(`still picture: HTTP ${still.status}, ${still.body.length} bytes PNG in ${Date.now() - stillAt} ms`);

    const starts = [];
    for (let i = 0; i < 3; i++) {
      if (!args.always) await waitFor(() => !renderer.encoder.running, { timeoutMs: 15000, what: "encoder stop" });
      else await waitFor(() => renderer.encoder.running, { timeoutMs: 15000, what: "encoder run" });
      await sleep(500);
      const viewer = watch(tools, rtspUrl, () => {});
      await waitFor(() => viewer.frames > 0, { timeoutMs: 20000, stepMs: 5, what: "first picture" });
      starts.push(viewer.firstFrameMs);
      await viewer.stop();
    }
    out(`stream start to the first decoded picture: ${starts.join(", ")} ms`);

    const frames = [];
    const viewer = watch(tools, rtspUrl, (brightness, at) => frames.push({ brightness, at }));
    await waitFor(() => frames.length > 15, { timeoutMs: 20000, what: "stream pictures" });
    await sleep(1000);
    await window(renderer, "idle", null);

    const x = Number(args["scroll-x"]);
    let upward = true;
    const frameCount = frames.length;
    const scrollStart = Date.now();
    await window(renderer, `scrolling at x=${x}`, async () => {
      const [from, to] = upward ? [440, 60] : [60, 440];
      upward = !upward;
      await station.post({ type: "down", x, y: from });
      for (let step = 1; step <= 10; step++) {
        await sleep(40);
        await station.post({ type: "move", x, y: from + ((to - from) * step) / 10 });
      }
      await station.post({ type: "up", x, y: to });
      await sleep(300);
    });
    out(`viewer pictures while scrolling: ${((frames.length - frameCount) / ((Date.now() - scrollStart) / 1000)).toFixed(1)}/s`);

    if (!args.ha) {
      const delays = [];
      for (let i = 0; i < 6; i++) {
        await sleep(700);
        const dark = frames.at(-1).brightness < 128;
        const sentAt = Date.now();
        await station.post({ type: "down", x: 400, y: 240 });
        const changed = await waitFor(() => frames.find((frame) => frame.at >= sentAt && (dark ? frame.brightness > 180 : frame.brightness < 60)), { timeoutMs: 5000, stepMs: 2, what: "changed picture" });
        delays.push(changed.at - sentAt);
        await station.post({ type: "up", x: 400, y: 240 });
      }
      delays.sort((a, b) => a - b);
      out(`touch to changed picture at the viewer: ${delays.join(", ")} ms (median ${delays[Math.floor(delays.length / 2)]} ms)`);
    }
    await viewer.stop();
  } finally {
    await renderer.stop();
    if (page) await page.stop();
    removeDir(workDir);
  }
}

main().catch((error) => {
  process.stderr.write(`measure failed: ${error.message}\n`);
  process.exit(1);
});
