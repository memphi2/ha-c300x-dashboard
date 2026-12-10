// Shared by the tests and scripts/measure.mjs: a local page that reports its
// touches, a viewer that watches the stream's brightness, and a test clock.

import { spawn } from "node:child_process";
import http from "node:http";
import net from "node:net";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { childEnv } from "../src/workdir.js";

export const ROOT = path.dirname(path.dirname(fileURLToPath(import.meta.url)));

export const PAGE = `<!doctype html><meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<style>
html,body{margin:0;background:#000;color:#888;font:20px sans-serif}
header{height:56px;background:#c00}
section{height:300px;border-bottom:1px solid #444}
</style>
<header>header</header>
<main></main>
<script>
const main = document.querySelector("main");
for (let i = 0; i < 20; i++) { const s = document.createElement("section"); s.textContent = "row " + i; main.append(s); }
let white = false;
document.addEventListener("touchstart", (event) => {
  const t = event.touches[0];
  white = !white;
  document.body.style.background = white ? "#fff" : "#000";
  fetch("/report?x=" + Math.round(t.clientX) + "&y=" + Math.round(t.clientY) + "&scroll=" + Math.round(scrollY));
}, { passive: true });
let moves = 0;
document.addEventListener("touchmove", () => { moves += 1; }, { passive: true });
document.addEventListener("touchend", () => { fetch("/report?end=1&moves=" + moves + "&scroll=" + Math.round(scrollY)); moves = 0; }, { passive: true });
document.addEventListener("touchcancel", () => { fetch("/report?cancel=1&moves=" + moves); moves = 0; }, { passive: true });
</script>`;

// PAGE with a stand-in for Home Assistant's frontend: a connected
// home-assistant element and a router that follows "location-changed".
export const HA_PAGE = `${PAGE}
<home-assistant></home-assistant>
<script>
document.querySelector("home-assistant").hass = { connected: true, config: { version: "stand-in" } };
window.loadedAt = performance.timeOrigin;
window.addEventListener("location-changed", () => fetch("/report?routed=" + encodeURIComponent(location.pathname)));
</script>`;

export function freePort() {
  return new Promise((resolve, reject) => {
    const server = net.createServer();
    server.once("error", reject);
    server.listen(0, "127.0.0.1", () => {
      const { port } = server.address();
      server.close(() => resolve(port));
    });
  });
}

// Serves PAGE at /page, HA_PAGE below /ha/, and collects what the page
// reports.
export async function startPage() {
  const reports = [];
  const server = http.createServer((req, res) => {
    const url = new URL(req.url, "http://localhost");
    if (url.pathname === "/page" || url.pathname.startsWith("/ha/")) {
      res.writeHead(200, { "Content-Type": "text/html; charset=utf-8" });
      res.end(url.pathname === "/page" ? PAGE : HA_PAGE);
    } else if (url.pathname === "/report") {
      reports.push(Object.fromEntries(url.searchParams));
      res.writeHead(204);
      res.end();
    } else {
      res.writeHead(404);
      res.end();
    }
  });
  await new Promise((resolve) => server.listen(0, "127.0.0.1", resolve));
  return {
    url: `http://127.0.0.1:${server.address().port}`,
    reports,
    stop: () => new Promise((resolve) => {
      server.close(() => resolve());
      server.closeAllConnections();
    }),
  };
}

// Plays the stream and calls onFrame(meanBrightness, time) for each picture.
// prefix goes before ffmpeg's own arguments (for a wrapper such as taskset).
export function watchStream(ffmpeg, url, onFrame, prefix = []) {
  const startedAt = Date.now();
  const child = spawn(ffmpeg, [
    ...prefix,
    "-hide_banner", "-loglevel", "error", "-rtsp_transport", "tcp",
    "-fflags", "nobuffer", "-flags", "low_delay", "-analyzeduration", "0", "-probesize", "32",
    // Frame threads would hold one picture per thread: the station decodes
    // without that delay, so the viewer does too.
    "-threads", "1",
    "-i", url, "-vf", "scale=4:4,format=gray", "-fps_mode", "passthrough", "-f", "rawvideo", "-flush_packets", "1", "pipe:1",
  ], { env: childEnv(), stdio: ["ignore", "pipe", "ignore"] });
  let rest = Buffer.alloc(0);
  let frames = 0;
  let firstFrameMs = null;
  child.stdout.on("data", (chunk) => {
    rest = Buffer.concat([rest, chunk]);
    while (rest.length >= 16) {
      const frame = rest.subarray(0, 16);
      rest = rest.subarray(16);
      frames += 1;
      if (firstFrameMs === null) firstFrameMs = Date.now() - startedAt;
      onFrame(frame.reduce((sum, value) => sum + value, 0) / 16, Date.now());
    }
  });
  return {
    get frames() { return frames; },
    get firstFrameMs() { return firstFrameMs; },
    stop: () => new Promise((resolve) => {
      if (child.exitCode !== null) return resolve();
      child.once("exit", () => resolve());
      child.kill("SIGKILL");
      return undefined;
    }),
  };
}

export function post(url, body) {
  return new Promise((resolve, reject) => {
    const request = http.request(url, { method: "POST", timeout: 5000 }, (res) => {
      res.resume();
      res.on("end", () => resolve(res.statusCode));
    });
    request.on("error", reject);
    request.end(typeof body === "string" ? body : JSON.stringify(body));
  });
}

export const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

// A clock whose time only moves when the test says so.
export function fakeClock() {
  let now = 0;
  let timers = [];
  const clock = {
    now: () => now,
    setTimeout: (fn, ms) => {
      const timer = { fn, at: now + ms };
      timers.push(timer);
      return timer;
    },
    clearTimeout: (timer) => {
      timers = timers.filter((other) => other !== timer);
    },
    pending: () => timers.length,
    async advance(ms) {
      const until = now + ms;
      for (;;) {
        timers.sort((a, b) => a.at - b.at);
        const next = timers[0];
        if (!next || next.at > until) break;
        timers.shift();
        now = next.at;
        next.fn();
        for (let i = 0; i < 5; i++) await Promise.resolve();
      }
      now = until;
    },
  };
  return clock;
}
