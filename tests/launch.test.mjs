import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { once } from "node:events";
import { chmodSync, chownSync, existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import os from "node:os";
import net from "node:net";
import path from "node:path";
import test from "node:test";

import { waitFor } from "../src/selftest.js";
import { freePort, ROOT } from "./support.mjs";

async function launch(t, options = {}) {
  const dir = mkdtempSync(path.join(os.tmpdir(), "renderer-launch-"));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const runtime = path.join(dir, "runtime");
  mkdirSync(runtime, { mode: 0o700 });
  if (process.getuid?.() === 0) {
    // Match the image: the main process reads root's options and then drops privileges.
    chmodSync(dir, 0o711);
    chownSync(runtime, 10001, 10001);
  }
  const env = {
    PATH: process.env.PATH, TMPDIR: runtime, HASSIO_TOKEN: "legacy", SUPERVISOR_TOKEN: "current",
    RENDERER_ACCESS_TOKEN: "offline-access-token-in-env", RENDERER_TOUCH_PSK: "a".repeat(64),
  };
  // Report names only, never credential values.
  const probe = '#!/bin/sh\nprintf "checked:%s\\n" "${HASSIO_TOKEN+legacy}${SUPERVISOR_TOKEN+supervisor}${RENDERER_ACCESS_TOKEN+access}${RENDERER_TOUCH_PSK+touch}" > "$0.env"\nexec sleep 60\n';
  for (const tool of ["chromium", "ffmpeg", "go2rtc"]) {
    const file = path.join(runtime, tool);
    writeFileSync(file, probe, { mode: 0o755 });
    env[`RENDERER_${tool.toUpperCase()}`] = file;
  }
  const config = {
    ha_url: "http://127.0.0.1:9", access_token: "fixture-token-for-offline-tests",
    http_port: await freePort(), rtsp_port: await freePort(), touch_https_port: await freePort(),
    still_https_port: await freePort(), always_encode: true, ...options,
  };
  const file = path.join(dir, "options.json");
  writeFileSync(file, JSON.stringify(config), { mode: 0o600 });
  const child = spawn(process.execPath, [path.join(ROOT, "src/main.js"), "--config", file], { env, stdio: ["ignore", "pipe", "pipe"] });
  let output = "";
  for (const stream of [child.stdout, child.stderr]) stream.on("data", chunk => { output += chunk; });
  const closed = once(child, "close");
  t.after(async () => { child.kill("SIGTERM"); await closed; });
  await waitFor(async () => {
    assert.equal(child.exitCode, null, output);
    try { return await fetch(`http://127.0.0.1:${config.http_port}/health`); } catch { return false; }
  }, { timeoutMs: 5000, what: "renderer HTTP startup" });
  return { dir: runtime, config, output: () => output };
}

for (const [mode, options] of [["user token", {}], ["legacy Supervisor", { access_token: "" }]]) {
  test(`${mode} sign-in keeps credentials out of every media child's environment`, async t => {
    const { dir } = await launch(t, options);
    for (const tool of ["chromium", "ffmpeg", "go2rtc"]) {
      const file = path.join(dir, tool + ".env");
      const report = await waitFor(() => existsSync(file) && readFileSync(file, "utf8"), { timeoutMs: 2000, what: tool });
      assert.equal(report, "checked:\n", tool);
    }
  });
}

test("resizing an already paired monitor disables only touch and restoring its size re-enables it", async t => {
  const pairing = { touch_station: "c300x-000000000001", touch_psk: "a".repeat(64) };
  for (const [width, height, expected] of [[640, 384, "off"], [800, 480, "listening"]]) {
    await t.test(`${width}x${height}`, async step => {
      const { config } = await launch(step, { ...pairing, width, height });
      const health = await (await fetch(`http://127.0.0.1:${config.http_port}/health`)).json();
      assert.equal(health.touch_state, expected);
      assert.equal(health.encoding, true);
      if (expected === "off") {
        const socket = net.connect(config.touch_https_port, "127.0.0.1");
        step.after(() => socket.destroy());
        await assert.rejects(once(socket, "connect"), { code: "ECONNREFUSED" });
      }
    });
  }
});

test("paired media keeps HTTP health but serves no plaintext picture", async t => {
  const { config } = await launch(t, { touch_station: "c300x-000000000001", media_psk: "b".repeat(64) });
  const base = `http://127.0.0.1:${config.http_port}`;
  for (const path of ["/still", "/still.jpg", "/still.jpeg", "/still.png?refresh=1"]) {
    assert.equal((await fetch(base + path)).status, 404);
  }
  assert.equal(typeof (await (await fetch(base + "/health")).json()).ok, "boolean");
});

test("malformed touch credential leaves media running without a gesture or proof listener", async t => {
  const secret = "not-a-valid-secret-do-not-log";
  const { config, output, dir } = await launch(t, { touch_station: "c300x-000000000001", touch_psk: secret });
  const base = `http://127.0.0.1:${config.http_port}`;
  const health = await (await fetch(base + "/health")).json();
  assert.equal(health.touch_state, "setup_required");
  assert.equal(health.encoding, true);
  await waitFor(() => existsSync(path.join(dir, "go2rtc.env")), { timeoutMs: 2000, what: "go2rtc startup" });
  const socket = net.connect(config.touch_https_port, "127.0.0.1");
  t.after(() => socket.destroy());
  await assert.rejects(once(socket, "connect"), { code: "ECONNREFUSED" });
  for (const type of ["down", "pair_check"]) {
    const res = await fetch(base + "/touch", { method: "POST", body: JSON.stringify({ type }) });
    assert.equal(res.status, 404);
  }
  assert.match(output(), /view-only.*Page 0/i);
  assert.ok(!output().includes(secret));
});
