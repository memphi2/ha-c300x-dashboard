// Memory and CPU time of a process and everything it started, from /proc.

import { readdirSync, readFileSync } from "node:fs";

function read(path) {
  try {
    return readFileSync(path, "utf8");
  } catch {
    return "";
  }
}

// pid -> { ppid, name, ticks } for every process that can be read.
export function processTable() {
  const table = new Map();
  for (const entry of readdirSync("/proc")) {
    if (!/^\d+$/.test(entry)) continue;
    const stat = read(`/proc/${entry}/stat`);
    const close = stat.lastIndexOf(")");
    if (close === -1) continue;
    const fields = stat.slice(close + 2).split(" ");
    table.set(Number(entry), {
      ppid: Number(fields[1]),
      name: stat.slice(stat.indexOf("(") + 1, close),
      ticks: Number(fields[11]) + Number(fields[12]),
    });
  }
  return table;
}

export function treePids(root, table = processTable()) {
  const pids = [root];
  for (let i = 0; i < pids.length; i++) {
    for (const [pid, info] of table) {
      if (info.ppid === pids[i]) pids.push(pid);
    }
  }
  return pids.filter((pid) => table.has(pid));
}

// Proportional memory (shared pages counted once), in MB. Without access to
// another user's smaps (the children of the app run as the image's user and
// the container has no CAP_SYS_PTRACE) the process's own anonymous memory is
// used: resident size would count Chromium's shared libraries in every one
// of its processes.
export function treeMemoryMb(root) {
  let kb = 0;
  for (const pid of treePids(root)) {
    const pss = /^Pss:\s+(\d+) kB/m.exec(read(`/proc/${pid}/smaps_rollup`));
    if (pss) {
      kb += Number(pss[1]);
      continue;
    }
    const anon = /^RssAnon:\s+(\d+) kB/m.exec(read(`/proc/${pid}/status`));
    if (anon) kb += Number(anon[1]);
  }
  return kb / 1024;
}

export function treeCpuTicks(root) {
  const table = processTable();
  let ticks = 0;
  for (const pid of treePids(root, table)) ticks += table.get(pid).ticks;
  return ticks;
}
