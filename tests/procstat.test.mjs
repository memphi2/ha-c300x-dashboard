// Process trees and their memory from /proc.

import assert from "node:assert/strict";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import test from "node:test";

import { treeCpuTicks, treeMemoryMb, treePids } from "../src/procstat.js";

test("a tree holds the root and all its descendants that still exist", () => {
  const table = new Map([
    [10, { ppid: 1 }],
    [11, { ppid: 10 }],
    [12, { ppid: 11 }],
    [13, { ppid: 1 }],
    [14, { ppid: 12 }],
  ]);
  assert.deepEqual(treePids(10, table).sort(), [10, 11, 12, 14]);
  assert.deepEqual(treePids(99, table), []);
});

test("this process has memory and CPU time", () => {
  assert.ok(treeMemoryMb(process.pid) > 1);
  assert.ok(treeCpuTicks(process.pid) >= 0);
});

test("the browser budget counts its descendants equally with or without readable PSS", (t) => {
  const proc = mkdtempSync(path.join(os.tmpdir(), "renderer-proc-"));
  t.after(() => rmSync(proc, { recursive: true, force: true }));
  const status = (pid, anonMiB) => writeFileSync(`${proc}/${pid}/status`,
    `VmRSS:\t${(anonMiB + 100) * 1024} kB\nRssAnon:\t${anonMiB * 1024} kB\nRssFile:\t102400 kB\n`);
  for (const [pid, ppid, name, mib] of [
    [10, 1, "node", 32], [20, 10, "chromium", 8], [21, 20, "zygote", 4], [22, 21, "renderer", 2],
    [30, 10, "ffmpeg", 64], [31, 10, "go2rtc", 32],
  ]) {
    mkdirSync(`${proc}/${pid}`);
    writeFileSync(`${proc}/${pid}/stat`, `${pid} (${name}) S ${ppid} 0 0 0 0 0 0 0 0 0 0 0\n`);
    status(pid, mib);
  }
  const browser = () => treeMemoryMb(20, proc);
  const withoutPss = browser();
  assert.equal(withoutPss, 14); // Browser, zygote and renderer, not their siblings or parent.
  for (const pid of [20, 21, 22]) {
    writeFileSync(`${proc}/${pid}/smaps_rollup`, "Pss:\t20480 kB\n");
    assert.equal(browser(), withoutPss);
  }
  status(22, 12);
  assert.equal(browser() - withoutPss, 10, "growth in a renderer counts against Chromium's budget");
  status(30, 500);
  assert.equal(browser(), 24, "encoder growth does not");
});
