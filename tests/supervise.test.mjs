// Child restarts with stand-in children: backoff, reset after a stable run,
// deliberate restarts and a clean stop.

import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { EventEmitter } from "node:events";
import test from "node:test";

import { createLog } from "../src/log.js";
import { Supervised } from "../src/supervise.js";
import { sleep } from "./support.mjs";

// A child that ends when told to, or by itself with exit(code).
class StandIn extends EventEmitter {
  constructor() {
    super();
    this.signals = [];
    this.pid = 1;
  }

  kill(signal) {
    this.signals.push(signal);
    setImmediate(() => this.emit("exit", null, signal));
    return true;
  }

  exit(code) {
    this.emit("exit", code, null);
  }
}

// A clock whose time and timers move only when the test says so.
function fakeClock() {
  let now = 0;
  const timers = new Set();
  return {
    Date: { now: () => now },
    setTimeout(fn, ms) {
      const timer = { at: now + ms, fn };
      timers.add(timer);
      return timer;
    },
    clearTimeout(timer) {
      timers.delete(timer);
    },
    advance(ms) {
      now += ms;
      for (const timer of [...timers].sort((a, b) => a.at - b.at)) {
        if (timer.at <= now && timers.delete(timer)) timer.fn();
      }
    },
    pending: () => [...timers].map((timer) => timer.at - now),
  };
}

function supervised(options = {}) {
  const children = [];
  const lines = [];
  const clock = fakeClock();
  const process = new Supervised({
    name: "stand-in",
    log: createLog({ write: (line) => lines.push(line) }),
    spawn: () => {
      const child = new StandIn();
      children.push(child);
      return child;
    },
    minDelay: 1000,
    maxDelay: 8000,
    stableMs: 30000,
    clock,
    ...options,
  });
  return { process, children, lines, clock };
}

test("a child that keeps failing is started again with a doubling wait up to the maximum", () => {
  const { process, children, clock, lines } = supervised();
  process.start();
  assert.equal(children.length, 1);
  const waits = [];
  for (let i = 0; i < 6; i++) {
    children.at(-1).exit(1);
    assert.equal(process.running, false);
    waits.push(clock.pending()[0]);
    clock.advance(clock.pending()[0]);
  }
  assert.deepEqual(waits, [1000, 2000, 4000, 8000, 8000, 8000]);
  assert.equal(children.length, 7);
  assert.equal(process.restarts, 6);
  assert.match(lines[0], /WARNING Process: stand-in ended with code 1; next start in 1000 ms/);
});

test("after a stable run the wait starts small again", () => {
  const { process, children, clock } = supervised();
  process.start();
  children[0].exit(1);
  clock.advance(1000);
  children[1].exit(1);
  assert.deepEqual(clock.pending(), [2000]);
  clock.advance(2000);
  clock.advance(30000);
  children[2].exit(1);
  assert.deepEqual(clock.pending(), [1000]);
});

test("a child that cannot be started is tried again", () => {
  let fail = true;
  const { process, clock, lines } = supervised({
    spawn: () => {
      if (fail) throw new Error("ENOENT");
      return new StandIn();
    },
  });
  process.start();
  assert.equal(process.running, false);
  assert.match(lines[0], /cannot start \(ENOENT\); next start in 1000 ms/);
  fail = false;
  clock.advance(1000);
  assert.equal(process.running, true);
});

test("a spawn error event counts as a failed start", () => {
  const { process, children, clock } = supervised();
  process.start();
  children[0].emit("error", new Error("EACCES"));
  children[0].exit(null);
  assert.equal(process.restarts, 1);
  assert.deepEqual(clock.pending(), [1000]);
});

test("restart kills the child and starts the next one after the shortest wait", async () => {
  const { process, children, clock } = supervised();
  const events = [];
  process.on("up", () => events.push("up"));
  process.on("down", () => events.push("down"));
  process.start();
  children[0].exit(1);
  clock.advance(1000);
  process.restart("test");
  assert.deepEqual(children[1].signals, ["SIGKILL"]);
  await new Promise((resolve) => setImmediate(resolve));
  assert.deepEqual(clock.pending(), [1000]);
  clock.advance(1000);
  assert.equal(children.length, 3);
  assert.deepEqual(events, ["up", "down", "up", "down", "up"]);
});

test("stop ends the child, cancels a pending start and starts nothing more", async () => {
  const { process, children, clock } = supervised();
  process.start();
  await process.stop();
  assert.deepEqual(children[0].signals, ["SIGTERM"]);
  assert.equal(process.running, false);
  clock.advance(60000);
  assert.equal(children.length, 1);

  process.start();
  children[1].exit(1);
  assert.deepEqual(clock.pending(), [1000]);
  await process.stop();
  assert.deepEqual(clock.pending(), []);
  assert.equal(children.length, 2);
});

test("stop uses the given way to end a child and kills it when it does not end", async () => {
  const stubborn = new StandIn();
  stubborn.kill = (signal) => {
    stubborn.signals.push(signal);
    if (signal === "SIGKILL") setImmediate(() => stubborn.emit("exit", null, signal));
  };
  const ended = [];
  const { process } = supervised({
    spawn: () => stubborn,
    terminate: (child) => {
      ended.push("terminate");
      child.kill("SIGTERM");
    },
    killMs: 20,
    clock: globalThis,
  });
  process.start();
  await process.stop();
  assert.deepEqual(ended, ["terminate"]);
  assert.deepEqual(stubborn.signals, ["SIGTERM", "SIGKILL"]);
});

test("a real stand-in process is restarted after it ends and stopped by its PID", async () => {
  const pids = [];
  const process = new Supervised({
    name: "stand-in process",
    log: createLog({ write: () => {} }),
    spawn: () => {
      const child = spawn(globalThis.process.execPath, ["-e", "setTimeout(() => {}, 60000) /* renderer supervise stand-in */"], { stdio: "ignore" });
      pids.push(child.pid);
      return child;
    },
    minDelay: 20,
  });
  process.start();
  globalThis.process.kill(pids[0], "SIGTERM");
  for (let i = 0; i < 100 && pids.length < 2; i++) await sleep(20);
  assert.equal(pids.length, 2);
  assert.equal(process.restarts, 1);
  await process.stop();
  assert.equal(process.running, false);
  assert.throws(() => globalThis.process.kill(pids[1], 0), { code: "ESRCH" });
});
