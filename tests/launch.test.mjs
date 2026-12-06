import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { once } from "node:events";
import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import test from "node:test";

import { waitFor } from "../src/selftest.js";
import { freePort, ROOT } from "./support.mjs";

async function launch(t, options = {}) {
  const dir = mkdtempSync(path.join(os.tmpdir(), "renderer-launch-"));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const env = { PATH: process.env.PATH, TMPDIR: dir, HASSIO_TOKEN: "legacy", SUPERVISOR_TOKEN: "current" };
  for (const tool of ["chromium", "ffmpeg", "go2rtc"]) {
    const file = path.join(dir, tool);
    writeFileSync(file, '#!/bin/sh\nprintf "%s%s" "${HASSIO_TOKEN+legacy}" "${SUPERVISOR_TOKEN+current}" > "$0.env"\nexec sleep 60\n', { mode: 0o700 });
    env[`RENDERER_${tool.toUpperCase()}`] = file;
  }
  const config = {
    ha_url: "http://127.0.0.1:9", access_token: "fixture-token-for-offline-tests",
    http_port: await freePort(), rtsp_port: await freePort(), touch_https_port: await freePort(),
    always_encode: true, ...options,
  };
  const file = path.join(dir, "options.json");
  writeFileSync(file, JSON.stringify(config));
  const child = spawn(process.execPath, [path.join(ROOT, "src/main.js"), "--config", file], { env, stdio: ["ignore", "pipe", "pipe"] });
  let output = "";
  for (const stream of [child.stdout, child.stderr]) stream.on("data", chunk => { output += chunk; });
  const closed = once(child, "close");
  t.after(async () => { child.kill("SIGTERM"); await closed; });
  await waitFor(async () => {
    assert.equal(child.exitCode, null, output);
    try { return await fetch(`http://127.0.0.1:${config.http_port}/health`); } catch { return false; }
  }, { timeoutMs: 5000, what: "renderer HTTP startup" });
  return { dir, config, output: () => output };
}

test("image entrypoint strips both Supervisor credentials from every renderer child", async t => {
  const { dir } = await launch(t);
  for (const tool of ["chromium", "ffmpeg", "go2rtc"]) {
    const file = path.join(dir, tool + ".env");
    await waitFor(() => existsSync(file), { timeoutMs: 2000, what: tool });
    assert.equal(readFileSync(file, "utf8"), "", tool);
  }
});
