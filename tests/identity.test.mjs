import assert from "node:assert/strict";
import test from "node:test";

import { applyRuntimeIdentity, childIdentity } from "../src/main.js";
import { parseOptions } from "../src/options.js";

const socket = { supervisorSocket: "/run/supervisor/api/supervisor.sock" };
const token = { ha_url: "http://127.0.0.1:9", access_token: "offline-user-access-token" };
const ids = { RENDERER_CHILD_UID: "12001", RENDERER_CHILD_GID: "12002" };
const drop = [["setgroups", []], ["setgid", 12002], ["setuid", 12001]];

function parsed(options, supervisor) {
  const { config, errors } = parseOptions(options, supervisor);
  assert.equal(errors, undefined);
  return config;
}

function credentials(uid, denied) {
  const calls = [];
  function record(name, arg) {
    calls.push([name, arg]);
    if (name === denied) throw new Error(`${name} denied`);
  }
  return {
    calls, getuid: () => uid,
    setgroups: groups => record("setgroups", groups),
    setgid: gid => record("setgid", gid),
    setuid: id => record("setuid", id),
  };
}

for (const [mode, config] of [
  ["standalone token", parsed(token)],
  ["user token with a Supervisor socket present", parsed(token, socket)],
  ["legacy Supervisor TCP token", parsed({}, { supervisorToken: "offline-app-token" })],
  ["self-test", undefined],
]) {
  test(`${mode}: drop supplementary groups, GID and UID before running as the image user`, () => {
    const sys = credentials(0);
    const runtime = applyRuntimeIdentity(childIdentity(ids, sys), config, sys);
    assert.deepEqual(sys.calls, drop);
    assert.deepEqual(runtime, { identity: {}, spawnOptions: {} }, "children inherit the dropped identity");
  });
}

test("Supervisor socket sign-in keeps the root parent but assigns the image UID and GID to children", () => {
  const sys = credentials(0);
  const runtime = applyRuntimeIdentity(childIdentity({}, sys), parsed({}, socket), sys);
  assert.deepEqual(sys.calls, []);
  assert.deepEqual(runtime.identity, { uid: 10001, gid: 10001 });
  assert.deepEqual(runtime.spawnOptions, { uid: 10001, gid: 10001 });
});

test("an already unprivileged parent never switches identity, even for socket sign-in", () => {
  const sys = credentials(17001);
  const identity = childIdentity(ids, sys);
  for (const config of [parsed(token), parsed({}, socket)]) {
    assert.deepEqual(applyRuntimeIdentity(identity, config, sys), { identity: {}, spawnOptions: {} });
  }
  assert.deepEqual(sys.calls, []);
});

test("an unsuccessful privilege drop aborts the transition at the failed call", () => {
  for (const [index, [denied]] of drop.entries()) {
    const sys = credentials(0, denied);
    assert.throws(() => applyRuntimeIdentity(childIdentity(ids, sys), parsed(token), sys), { message: `${denied} denied` });
    assert.deepEqual(sys.calls, drop.slice(0, index + 1));
  }
});

test("root cannot select a root UID or GID for its media children", () => {
  for (const key of Object.keys(ids)) {
    assert.throws(() => childIdentity({ ...ids, [key]: "0" }, credentials(0)), /positive non-root IDs/);
  }
});
