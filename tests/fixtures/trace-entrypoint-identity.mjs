// Preloaded in the CLI subprocess only. Observe the first media spawn without
// changing any OS credentials, touching the host Supervisor socket, or launching media.
import childProcess from "node:child_process";
import fs from "node:fs";
import fsPromises from "node:fs/promises";
import { syncBuiltinESMExports } from "node:module";

const calls = [];
let uid = 0;
let gid = 0;
process.getuid = () => uid;
process.setgroups = groups => { calls.push(["setgroups", groups]); };
process.setgid = id => { calls.push(["setgid", id]); gid = id; };
process.setuid = id => { calls.push(["setuid", id]); uid = id; };
fs.chownSync = () => {};

const socket = "/run/supervisor/api/supervisor.sock";
const { realpath, lstat } = fsPromises;
fsPromises.realpath = async (file, ...args) => {
  if (file !== socket) return realpath(file, ...args);
  calls.push(["supervisor socket", uid]);
  return socket;
};
fsPromises.lstat = async (file, ...args) => file === socket ? { isSocket: () => true } : lstat(file, ...args);

childProcess.spawn = (_command, _args, options) => {
  fs.writeFileSync(3, JSON.stringify({ calls, parent: [uid, gid], child: [options.uid ?? null, options.gid ?? null] }));
  process.exit(0);
};
syncBuiltinESMExports();
