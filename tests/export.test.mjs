// The folder for a local app install builds this checkout.

import assert from "node:assert/strict";
import { existsSync, mkdtempSync, readFileSync, rmSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import test from "node:test";

import { exportApp } from "../scripts/export-local-app.mjs";
import { ROOT } from "./support.mjs";
import { parseYaml } from "./yaml.mjs";

test("the exported app has the build files and no image to pull", (t) => {
  const dir = mkdtempSync(path.join(os.tmpdir(), "renderer-export-"));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const target = path.join(dir, "c300x_dashboard");
  exportApp(target);
  for (const name of ["Dockerfile", "package.json", "LICENSE", "NOTICE", "src/main.js", "apparmor.txt", "DOCS.md", "translations/de.yaml"]) {
    assert.ok(existsSync(path.join(target, name)), name);
  }
  const exported = parseYaml(readFileSync(path.join(target, "config.yaml"), "utf8"));
  const original = parseYaml(readFileSync(path.join(ROOT, "config.yaml"), "utf8"));
  assert.ok(!("image" in original));
  assert.ok(existsSync(path.join(ROOT, "Dockerfile")));
  assert.deepEqual(exported, original);
  assert.throws(() => exportApp(target), /exists/);
});
