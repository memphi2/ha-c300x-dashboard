// Process trees and their memory from /proc.

import assert from "node:assert/strict";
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
