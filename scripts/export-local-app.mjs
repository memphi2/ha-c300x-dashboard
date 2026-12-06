#!/usr/bin/env node
// Writes a folder for a local app install (/addons on Home Assistant OS):
// the app files with the Dockerfile and the sources, as built by the Supervisor.
//
//   node scripts/export-local-app.mjs DIRECTORY

import { cpSync, existsSync, mkdirSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

const ROOT = path.dirname(path.dirname(fileURLToPath(import.meta.url)));

export function exportApp(destination) {
  if (existsSync(destination)) throw new Error(`${destination} exists; give a new directory`);
  mkdirSync(destination, { recursive: true });
  for (const name of ["config.yaml", "apparmor.txt", "DOCS.md", "README.md", "CHANGELOG.md", "docs", "SECURITY.md", "SUPPORT.md", "CONTRIBUTING.md", "translations", "Dockerfile", "package.json", "LICENSE", "NOTICE", "src"]) {
    cpSync(path.join(ROOT, name), path.join(destination, name), { recursive: true });
  }
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const destination = process.argv[2];
  if (!destination) {
    process.stderr.write("usage: node scripts/export-local-app.mjs DIRECTORY\n");
    process.exit(2);
  }
  exportApp(path.resolve(destination));
  process.stdout.write(`app written to ${path.resolve(destination)}\n`);
}
