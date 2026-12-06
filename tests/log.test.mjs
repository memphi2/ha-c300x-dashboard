// Log lines and their redaction; the children's environment.

import assert from "node:assert/strict";
import test from "node:test";

import { createLog, redact } from "../src/log.js";
import { childEnv } from "../src/workdir.js";

test("known secrets and token-like values never reach the log", () => {
  const secret = "abcdefghijklmnopqrstuvwxyz0123456789";
  assert.equal(redact(`token ${secret} in a line`, [secret]), "token *** in a line");
  assert.equal(redact("ws://h/api?access_token=eyJhbGciOiJIUzI1NiJ9.payload.signature", []), "ws://h/api?access_token=***");
  assert.equal(redact("Authorization: Bearer 0123456789abcdef0123456789", []), "Authorization: Bearer ***");
  assert.equal(redact("short token=abc", []), "short token=abc");
});

test("lines have a time, a level and an area; lower levels are left out", () => {
  const lines = [];
  const log = createLog({ level: "warning", secrets: ["s3cr3t-value"], write: (line) => lines.push(line) });
  log.debug("A", "no");
  log.info("A", "no");
  log.warning("Browser", "uses s3cr3t-value");
  log.error("Options", "bad");
  assert.equal(lines.length, 2);
  assert.match(lines[0], /^\d{4}-\d\d-\d\dT[\d:.]+Z WARNING Browser: uses \*\*\*\n$/);
  assert.match(lines[1], / ERROR {3}Options: bad\n$/);
});

test("children get no tokens and a home of their own", () => {
  const env = childEnv({ PATH: "/bin", SUPERVISOR_TOKEN: "x", RENDERER_ACCESS_TOKEN: "y", HOME: "/root" }, "/work");
  assert.deepEqual(env, { PATH: "/bin", HOME: "/work", XDG_CONFIG_HOME: "/work/.config", XDG_CACHE_HOME: "/work/.cache" });
});
