import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import test from "node:test";

import { freePort, ROOT } from "./support.mjs";

const socket = "/run/supervisor/api/supervisor.sock";
const uid = 12001;
const gid = 12002;

async function firstMediaSpawn(t, { userToken, supervisorSocket }) {
  const dir = mkdtempSync(path.join(os.tmpdir(), "renderer-cli-identity-"));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const file = path.join(dir, "options.json");
  writeFileSync(file, JSON.stringify({
    ha_url: "http://127.0.0.1:9", ...(userToken ? { access_token: "offline-user-access-token" } : {}),
    http_port: await freePort(), rtsp_port: await freePort(), touch_enabled: false,
  }), { mode: 0o600 });
  const result = spawnSync(process.execPath, [
    "--import", new URL("./fixtures/trace-entrypoint-identity.mjs", import.meta.url).href,
    path.join(ROOT, "src/main.js"), "--config", file,
  ], {
    env: { TMPDIR: dir, RENDERER_CHILD_UID: String(uid), RENDERER_CHILD_GID: String(gid),
      ...(supervisorSocket ? { SUPERVISOR_SOCKET: socket } : {}) },
    stdio: ["ignore", "pipe", "pipe", "pipe"], encoding: "utf8", timeout: 5000,
  });
  assert.ifError(result.error);
  assert.equal(result.status, 0, result.stdout + result.stderr);
  return JSON.parse(result.output[3]);
}

for (const supervisorSocket of [false, true]) {
  test(`CLI drops root before starting media with a user token (socket advertised: ${supervisorSocket})`, async t => {
    assert.deepEqual(await firstMediaSpawn(t, { userToken: true, supervisorSocket }), {
      calls: [["setgroups", []], ["setgid", gid], ["setuid", uid]],
      parent: [uid, gid], child: [null, null],
    });
  });
}

test("CLI keeps root for the Supervisor socket but passes non-root IDs to media", async t => {
  assert.deepEqual(await firstMediaSpawn(t, { userToken: false, supervisorSocket: true }), {
    calls: [["supervisor socket", 0]], parent: [0, 0], child: [uid, gid],
  });
});
