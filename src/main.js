#!/usr/bin/env node
// Entry point of the C300X dashboard renderer.

import { existsSync, mkdtempSync, readFileSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";

import { startRenderer } from "./app.js";
import { createLog } from "./log.js";
import { parseOptions, readOptions } from "./options.js";
import { selfTest } from "./selftest.js";
import { ownedDir, removeDir } from "./workdir.js";

const ROOT = path.dirname(path.dirname(fileURLToPath(import.meta.url)));
const VERSION = JSON.parse(readFileSync(path.join(ROOT, "package.json"), "utf8")).version;
const APP_OPTIONS = "/data/options.json";
const CHROMIUM_PATHS = ["/usr/bin/chromium", "/usr/bin/chromium-browser", "/usr/bin/google-chrome"];

function usage() {
  process.stdout.write(`c300x-dashboard-renderer ${VERSION}

  node src/main.js [--config FILE]   run; options from FILE and RENDERER_* variables
  node src/main.js --check-config    read the options, report mistakes, exit
  node src/main.js --selftest        render a built-in page and check the stream
  node src/main.js --version
`);
}

export function executables(env = process.env) {
  return {
    chromium: env.RENDERER_CHROMIUM || CHROMIUM_PATHS.find((candidate) => existsSync(candidate)) || "chromium",
    ffmpeg: env.RENDERER_FFMPEG || "ffmpeg",
    ffprobe: env.RENDERER_FFPROBE || "ffprobe",
    go2rtc: env.RENDERER_GO2RTC || "go2rtc",
  };
}

// The image user is also the default when started outside Supervisor as root.
export function childIdentity(env = process.env, credentials = process) {
  if (credentials.getuid?.() !== 0) return {};
  const uid = Number(env.RENDERER_CHILD_UID ?? 10001);
  const gid = Number(env.RENDERER_CHILD_GID ?? uid);
  if (![uid, gid].every((id) => Number.isInteger(id) && id > 0 && id <= 0x7fffffff)) {
    throw new Error("Renderer UID and GID must be positive non-root IDs");
  }
  return { uid, gid };
}

export function applyRuntimeIdentity(identity, config, credentials = process) {
  // Only Supervisor socket sign-in needs root in the parent, never in the children.
  if (!identity.uid || (config?.authMode === "supervisor" && config.supervisorSocket)) {
    return { identity, spawnOptions: identity };
  }
  credentials.setgroups([]);
  credentials.setgid(identity.gid);
  credentials.setuid(identity.uid);
  return { identity: {}, spawnOptions: {} };
}

async function main(argv) {
  const args = argv.slice(2);
  if (args.includes("--help") || args.includes("-h")) return usage();
  if (args.includes("--version")) return void process.stdout.write(`${VERSION}\n`);

  const env = process.env;
  const identity = childIdentity(env);
  const base = mkdtempSync(path.join(os.tmpdir(), "c300x-dashboard-"));
  const workDir = ownedDir(base, identity);
  const common = {
    executables: executables(env),
    workDir,
    // Containers offer no user namespaces for Chromium's sandbox.
    noSandbox: env.RENDERER_NO_SANDBOX === "1" || (typeof process.getuid === "function" && process.getuid() === 0),
    version: VERSION,
  };

  if (args.includes("--selftest")) {
    const ok = await selfTest({ ...common, ...applyRuntimeIdentity(identity) });
    removeDir(base);
    process.exit(ok ? 0 : 1);
  }

  const configIndex = args.indexOf("--config");
  const file = configIndex !== -1 ? args[configIndex + 1] : APP_OPTIONS;
  const bootLog = createLog({});
  let parsed;
  try {
    parsed = parseOptions(readOptions({ file, env }), {
      supervisorToken: env.SUPERVISOR_TOKEN || "", supervisorSocket: env.SUPERVISOR_SOCKET,
    });
  } catch (error) {
    parsed = { errors: [`Options cannot be read (${error.message})`] };
  }
  if (parsed.errors) {
    for (const message of parsed.errors) bootLog.error("Options", message);
    bootLog.error("Options", "not started: correct the options above");
    removeDir(base);
    process.exit(2);
  }
  const config = parsed.config;
  for (const warning of parsed.warnings) bootLog.warning("Options", warning);
  if (args.includes("--check-config")) {
    bootLog.info("Options", "valid");
    removeDir(base);
    return undefined;
  }

  const log = createLog({ level: config.log_level, secrets: config.secrets });
  log.info("Renderer", `version ${VERSION}; ${config.width}x${config.height} at ${config.fps} fps, ${config.bitrate} kbit/s; sign-in by ${config.authMode === "token" ? "access token" : "Supervisor"}`);
  const renderer = await startRenderer({ ...common, ...applyRuntimeIdentity(identity, config), config, log });

  let stopping = false;
  const stop = async (signal) => {
    if (stopping) return;
    stopping = true;
    log.info("Renderer", `stopping (${signal})`);
    await renderer.stop();
    removeDir(base);
    process.exit(0);
  };
  process.on("SIGTERM", () => stop("SIGTERM"));
  process.on("SIGINT", () => stop("SIGINT"));
  return undefined;
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  main(process.argv).catch((error) => {
    createLog({}).error("Renderer", `not started (${error.message})`);
    process.exit(1);
  });
}
