// Wires the parts together: the browser, the encoder that runs while someone
// watches, the local RTSP server behind the public gate, and the HTTP port.

import { spawn } from "node:child_process";
import { mkdirSync, writeFileSync } from "node:fs";
import http from "node:http";
import net from "node:net";
import path from "node:path";

import { Browser } from "./browser.js";
import { startCoreProxy } from "./coreproxy.js";
import { ffmpegArgs, go2rtcConfig } from "./encoder.js";
import { Gate } from "./gate.js";
import { createHandler } from "./http.js";
import { pageAddress, SUPERVISOR_URL } from "./options.js";
import { Pacer } from "./pacer.js";
import { Supervised } from "./supervise.js";
import { secureTouchServer } from "./secure-touch.js";
import { secureMediaGate, secureStillServer } from "./secure-media.js";
import { childEnv } from "./workdir.js";

const PUBLISH_WAIT_MS = 10000;
const PUBLISH_POLL_MS = 25;
const STDIN_LIMIT = 4 * 1024 * 1024;

function freePort() {
  return new Promise((resolve, reject) => {
    const server = net.createServer();
    server.once("error", reject);
    server.listen(0, "127.0.0.1", () => {
      const { port } = server.address();
      server.close(() => resolve(port));
    });
  });
}

function getJson(url) {
  return new Promise((resolve, reject) => {
    const request = http.get(url, { timeout: 2000 }, (res) => {
      const chunks = [];
      res.on("data", (chunk) => chunks.push(chunk));
      res.on("end", () => {
        try {
          resolve(JSON.parse(Buffer.concat(chunks).toString("utf8")));
        } catch (error) {
          reject(error);
        }
      });
    });
    request.on("timeout", () => request.destroy(new Error("timeout")));
    request.on("error", reject);
  });
}

function logLines(stream, log, level, area) {
  stream.on("data", (chunk) => {
    for (const line of chunk.toString("utf8").split("\n")) {
      if (line.trim()) log[level](area, line.trim());
    }
  });
}

export async function homeAssistantLanguage(config, request = fetch) {
  try {
    const response = await request(`${config.baseUrl}/api/config`, {
      headers: config.authMode === "token" ? { Authorization: `Bearer ${config.access_token}` } : {},
      redirect: "error",
      signal: AbortSignal.timeout(2000),
    });
    if (!response.ok) return null;
    const { language } = await response.json();
    return typeof language === "string" && Intl.getCanonicalLocales(language).length ? language : null;
  } catch {
    // Language discovery must not prevent the dashboard from opening.
    return null;
  }
}

export async function startRenderer({ config: given, log, executables, workDir, noSandbox = false, spawnOptions: provided = {}, identity = {}, version = "", supervisorUrl = SUPERVISOR_URL }) {
  const spawnOptions = { ...provided, env: childEnv(provided.env, workDir) };
  mkdirSync(workDir, { recursive: true });
  let config = given;
  let coreProxy = null;
  if (config.authMode === "supervisor") {
    coreProxy = await startCoreProxy({ coreUrl: config.coreUrl, supervisorUrl, socketPath: config.supervisorSocket, token: config.legacySupervisorToken, log });
    // The browser sees a local bootstrap value, not the credential used upstream.
    config = { ...config, ...pageAddress(config, coreProxy.origin), legacySupervisorToken: undefined, supervisorToken: coreProxy.browserToken };
  }
  config = { ...config, language: await homeAssistantLanguage(config) };
  const apiPort = await freePort();
  const innerRtspPort = await freePort();
  const configFile = path.join(workDir, "go2rtc.yaml");
  writeFileSync(configFile, go2rtcConfig({ apiPort, rtspPort: innerRtspPort, path: config.rtsp_path }));
  const publishUrl = `rtsp://127.0.0.1:${innerRtspPort}/${config.rtsp_path}`;

  const rtspServer = new Supervised({
    name: "go2rtc",
    log,
    spawn: () => {
      const child = spawn(executables.go2rtc, ["-config", configFile], { ...spawnOptions, cwd: workDir, stdio: ["ignore", "pipe", "pipe"] });
      logLines(child.stdout, log, "debug", "go2rtc");
      logLines(child.stderr, log, "debug", "go2rtc");
      return child;
    },
  });

  const browser = new Browser({
    config,
    log,
    executable: executables.chromium,
    profileDir: path.join(workDir, "profile"),
    noSandbox,
    spawnOptions,
    identity,
  });

  let encoderInput = null;
  let published = false;
  let idleTimer = null;
  const pacer = new Pacer({
    fps: config.fps,
    write: (jpeg) => {
      if (encoderInput && encoderInput.writable && encoderInput.writableLength < STDIN_LIMIT) encoderInput.write(jpeg);
    },
  });

  const encoder = new Supervised({
    name: "ffmpeg",
    log,
    spawn: () => {
      const child = spawn(executables.ffmpeg, ffmpegArgs(config, publishUrl), { ...spawnOptions, stdio: ["pipe", "ignore", "pipe"] });
      child.stdin.on("error", () => {});
      logLines(child.stderr, log, "warning", "ffmpeg");
      return child;
    },
    // ffmpeg waits in its read of the pipe and ends cleanly at its end.
    terminate: (child) => {
      child.stdin.end();
      child.kill("SIGTERM");
    },
  });
  encoder.on("up", (child) => {
    encoderInput = child.stdin;
    pacer.start();
    browser.startCast((jpeg, ack) => pacer.frame(jpeg, ack));
    log.info("Stream", "encoder started");
  });
  encoder.on("down", () => {
    encoderInput = null;
    published = false;
    pacer.stop();
    browser.stopCast();
    // Viewers of the ended stream connect again and get the next one.
    gate.dropAll();
    log.info("Stream", "encoder stopped");
  });
  browser.on("gone", () => pacer.release());

  async function ensureStream() {
    if (published) return;
    if (!encoder.wanted) encoder.start();
    const deadline = Date.now() + PUBLISH_WAIT_MS;
    while (Date.now() < deadline) {
      try {
        const streams = await getJson(`http://127.0.0.1:${apiPort}/api/streams`);
        if (streams?.[config.rtsp_path]?.producers?.length) {
          published = encoder.running;
          if (published) return;
        }
      } catch {
        // The local server is still starting.
      }
      await new Promise((resolve) => setTimeout(resolve, PUBLISH_POLL_MS));
    }
    throw new Error(`no stream after ${PUBLISH_WAIT_MS / 1000} s; page is ${browser.state}`);
  }

  const media = config.media_psk ? { identity: config.touch_station, psk: config.media_psk } : null;
  const gateOptions = { upstreamPort: innerRtspPort, ensureStream, log };
  const gate = media ? secureMediaGate(media, gateOptions) : new Gate(gateOptions);
  gate.on("clients", (count) => {
    clearTimeout(idleTimer);
    idleTimer = null;
    log.debug("Stream", `${count} viewer(s)`);
    if (count > 0 || config.always_encode) return;
    idleTimer = setTimeout(() => {
      if (gate.clients.size === 0) encoder.stop();
    }, config.idle_stop_seconds * 1000);
  });

  let touchState = "off";
  const health = () => ({
    touch_state: touchState,
    ok: browser.process.running && browser.session !== null && rtspServer.running,
    version,
    page: browser.state,
    detail: browser.detail,
    encoding: encoder.running,
    viewers: gate.clients.size,
    captured_frames: pacer.captured,
    // The dashboard shown: its place in the option dashboards (from 0, null for the separate alarm view) and
    // its path.
    dashboard_index: browser.current,
    dashboard_path: browser.dashboard,
    // Times the page left the dashboards (a link, another site) and was
    // brought back, and where it went the last time.
    dashboard_returns: browser.returns.count,
    last_left_to: browser.returns.last,
    browser_memory_mb: Math.round(browser.memoryMb ?? 0),
    restarts: { chromium: browser.process.restarts, ffmpeg: encoder.restarts, go2rtc: rtspServer.restarts },
  });

  const handlers = {
    config,
    log,
    health,
    still: (format) => browser.still(format),
    touch: (steps) => browser.touch(steps),
    back: () => browser.queueBack(),
    alarm: () => browser.queueAlarm(),
  };
  const handle = createHandler(handlers);
  const server = http.createServer((req, res) => {
    if (media && req.url !== "/health") return res.writeHead(404).end();
    return handle(req, res);
  });
  const mediaStill = media && secureStillServer(media, handle);
  let secureServer;
  server.on("clientError", (_error, socket) => socket.destroy());

  // The ports first: a port in use stops the start before any child runs.
  try {
    await new Promise((resolve, reject) => {
      server.once("error", reject);
      server.listen(config.http_port, "0.0.0.0", resolve);
    });
    if (mediaStill) await new Promise((resolve, reject) => {
      mediaStill.once("error", reject);
      mediaStill.listen(config.still_https_port, "0.0.0.0", resolve);
    });
    if (config.touch_enabled) {
      try {
        if (config.touch_psk && config.touch_station) {
          secureServer = secureTouchServer(handlers);
          await new Promise((resolve, reject) => {
            secureServer.once("error", reject);
            secureServer.listen(config.touch_https_port, "0.0.0.0", resolve);
          });
          touchState = "listening";
        } else {
          touchState = "setup_required";
          log.info("Touch", "View-only until Page 0 is enabled in Home Assistant.");
        }
      } catch {
        secureServer?.close();
        secureServer = undefined;
        touchState = "unavailable";
        log.error("Touch", "View-only: check the touch configuration and HTTPS port. HTTP touch is not available.");
      }
    }
    await gate.listen(config.rtsp_port);
  } catch (error) {
    if (mediaStill) mediaStill.close();
    server.close();
    secureServer?.close();
    secureServer?.closeAllConnections();
    if (coreProxy) await coreProxy.close();
    throw error;
  }
  rtspServer.start();
  browser.start();
  if (config.always_encode) encoder.start();
  log.info("Renderer", `stream ${media ? "rtsps" : "rtsp"}://<this host>:${config.rtsp_port}/${config.rtsp_path}, still on ${media ? config.still_https_port : config.http_port}, touch ${secureServer ? `HTTPS on ${config.touch_https_port}` : "off"}`);

  return {
    config,
    browser,
    encoder,
    gate,
    pacer,
    health,
    async stop() {
      clearTimeout(idleTimer);
      if (mediaStill) await new Promise((resolve) => {
        mediaStill.close(resolve);
        mediaStill.closeAllConnections();
      });
      if (secureServer) {
        const closed = new Promise((resolve) => secureServer.close(resolve));
        secureServer.closeAllConnections();
        await closed;
      }
      await gate.close();
      await new Promise((resolve) => {
        server.close(() => resolve());
        server.closeAllConnections();
      });
      // The encoder first, so it does not report the RTSP server's end.
      await encoder.stop();
      await Promise.allSettled([browser.stop(), rtspServer.stop()]);
      if (coreProxy) await coreProxy.close();
    },
  };
}
