// Renders a built-in page through the whole pipeline and checks the result.
// Used by the image smoke test and as a quick check on a new host.

import { testStation } from "./selftest-touch.js";
import { execFile } from "node:child_process";
import http from "node:http";
import net from "node:net";

import { startRenderer } from "./app.js";
import { createLog } from "./log.js";
import { derive, parseOptions } from "./options.js";
import { childEnv } from "./workdir.js";

const PAGE = `<!doctype html><meta charset="utf-8"><style>
html,body{margin:0;height:100%;background:#123;color:#fff;font:32px sans-serif}
div{position:absolute;top:120px;width:80px;height:80px;background:#f80;animation:m 2s linear infinite alternate}
@keyframes m{from{left:0}to{left:720px}}</style><p>C300X dashboard renderer self-test</p><div></div>`;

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

export function fetchBuffer(url, { method = "GET", body } = {}) {
  return new Promise((resolve, reject) => {
    const request = http.request(url, { method, timeout: 10000 }, (res) => {
      const chunks = [];
      res.on("data", (chunk) => chunks.push(chunk));
      res.on("end", () => resolve({ status: res.statusCode, headers: res.headers, body: Buffer.concat(chunks) }));
    });
    request.on("timeout", () => request.destroy(new Error("timeout")));
    request.on("error", reject);
    request.end(body);
  });
}

export function pngSize(buffer) {
  if (buffer.length < 24 || buffer.toString("latin1", 1, 4) !== "PNG") return null;
  return { width: buffer.readUInt32BE(16), height: buffer.readUInt32BE(20) };
}

// The first video stream as ffprobe reads it over RTSP.
export function probeStream(ffprobe, url, spawnOptions = {}) {
  return new Promise((resolve, reject) => {
    execFile(ffprobe, [
      "-v", "error", "-rtsp_transport", "tcp", "-select_streams", "v:0",
      "-show_entries", "stream=codec_name,profile,width,height,r_frame_rate,avg_frame_rate,has_b_frames,pix_fmt",
      "-of", "json", url,
    ], { ...spawnOptions, env: childEnv(spawnOptions.env), timeout: 30000 }, (error, stdout, stderr) => {
      if (error) return reject(new Error(stderr.trim() || error.message));
      try {
        const stream = JSON.parse(stdout).streams[0];
        if (!stream) throw new Error("no video stream");
        resolve(stream);
      } catch (parseError) {
        reject(parseError);
      }
      return undefined;
    });
  });
}

export async function waitFor(check, { timeoutMs, stepMs = 100, what }) {
  const deadline = Date.now() + timeoutMs;
  for (;;) {
    const value = await check();
    if (value) return value;
    if (Date.now() > deadline) throw new Error(`${what} did not happen within ${timeoutMs} ms`);
    await new Promise((resolve) => setTimeout(resolve, stepMs));
  }
}

export async function selfTest(common) {
  const log = createLog({ level: "warning" });
  const out = (text) => process.stdout.write(`${text}\n`);
  const { config: parsed, errors } = parseOptions({
    touch_enabled: true, touch_https_port: await freePort(),
    ha_url: "http://127.0.0.1:9",
    access_token: "self-test-no-real-token",
    hide_header: false,
    rtsp_port: await freePort(),
    http_port: await freePort(),
    idle_stop_seconds: 1,
  });
  if (errors) throw new Error(errors.join("; "));
  const config = { ...derive(parsed), pageUrls: [`data:text/html,${encodeURIComponent(PAGE)}`] };
  const station = testStation(config.touch_https_port);
  Object.assign(config, station.options);
  const renderer = await startRenderer({ ...common, config, log });
  const failures = [];
  const expect = (name, ok, got) => {
    out(`${ok ? "ok  " : "FAIL"} ${name}${got === undefined ? "" : `: ${got}`}`);
    if (!ok) failures.push(name);
  };
  try {
    const startedAt = Date.now();
    await waitFor(() => renderer.browser.state === "ready", { timeoutMs: 60000, what: "page ready" });
    expect("page shown", true, `${Date.now() - startedAt} ms after start`);

    const still = await fetchBuffer(`http://127.0.0.1:${config.http_port}/still.png`);
    const size = pngSize(still.body);
    expect("still picture", still.status === 200 && size?.width === config.width && size?.height === config.height,
      size ? `${size.width}x${size.height} PNG` : `HTTP ${still.status}`);

    const probeAt = Date.now();
    const stream = await probeStream(common.executables.ffprobe, `rtsp://127.0.0.1:${config.rtsp_port}/${config.rtsp_path}`, common.spawnOptions);
    expect("stream codec", stream.codec_name === "h264" && /Baseline/.test(stream.profile), `${stream.codec_name} ${stream.profile}`);
    expect("stream size", stream.width === config.width && stream.height === config.height, `${stream.width}x${stream.height}`);
    expect("stream rate", stream.r_frame_rate === `${config.fps}/1`, stream.r_frame_rate);
    expect("no B-frames", stream.has_b_frames === 0, String(stream.has_b_frames));
    out(`info probe took ${Date.now() - probeAt} ms from a stopped encoder`);

    const status = await station.post({ type: "down", x: 10, y: 10 });
    expect("authenticated HTTPS touch accepted", status === 204, `HTTPS ${status}`);
    await station.post({ type: "up", x: 10, y: 10 });

    await waitFor(() => !renderer.encoder.running, { timeoutMs: 15000, what: "encoder stop after the last viewer" });
    expect("encoder stops when idle", true);

    const health = await fetchBuffer(`http://127.0.0.1:${config.http_port}/health`);
    expect("health", health.status === 200 && JSON.parse(health.body.toString("utf8")).ok === true, `HTTP ${health.status}`);
  } catch (error) {
    expect("self-test", false, error.message);
  } finally {
    await renderer.stop();
  }
  out(failures.length ? `self-test failed: ${failures.join(", ")}` : "self-test passed");
  return failures.length === 0;
}
