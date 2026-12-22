// The option table against the app's config.yaml and translations, and the
// reading, checking and deriving of options.

import assert from "node:assert/strict";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import test from "node:test";

import { derive, pageAddress, parseOptions, readOptions, SPEC } from "../src/options.js";
import { ROOT } from "./support.mjs";
import { parseYaml } from "./yaml.mjs";

const APP = ROOT;
const config = parseYaml(readFileSync(path.join(APP, "config.yaml"), "utf8"));
const translations = Object.fromEntries(["en", "de"].map((language) => [
  language,
  parseYaml(readFileSync(path.join(APP, "translations", `${language}.yaml`), "utf8")),
]));
const appKeys = Object.keys(SPEC).filter((key) => SPEC[key].app !== false);
const TOKEN = "t".repeat(40);

// The Supervisor's regex is the table's, without JavaScript's escaped slashes.
const source = (pattern) => pattern.source.replace(/\\\//g, "/");

function expectedSchema(spec) {
  const optional = spec.optional ? "?" : "";
  if (spec.type === "bool") return "bool";
  if (spec.type === "int" || spec.type === "float") return `${spec.type}(${spec.min},${spec.max})`;
  if (spec.type === "list") return `list(${spec.values.join("|")})`;
  if (spec.secret) return `password${optional}`;
  // The Supervisor checks each entry; the count is the renderer's.
  if (spec.type === "paths") return [`match(${source(spec.pattern)})`];
  return `match(${source(spec.pattern)})${optional}`;
}

test("config.yaml offers every app option with the table's type, limits and default", () => {
  assert.deepEqual(Object.keys(config.schema).sort(), [...appKeys].sort());
  for (const key of appKeys) {
    const spec = SPEC[key];
    assert.deepEqual(config.schema[key], expectedSchema(spec), `schema of ${key}`);
    if (spec.optional) {
      assert.ok(!(key in config.options), `${key} is optional and has no default`);
    } else {
      assert.deepEqual(config.options[key], spec.default, `default of ${key}`);
    }
  }
  assert.deepEqual(Object.keys(config.options).filter((key) => !appKeys.includes(key)), []);
});

test("the alarm path is visible next to dashboards even when unset", () => {
  assert.deepEqual(Object.keys(config.schema).slice(0, 2), ["dashboards", "alarm_dashboard"]);
  assert.equal(config.options.alarm_dashboard, "");
  assert.ok(!config.schema.alarm_dashboard.endsWith("?"));
  assert.match("", SPEC.alarm_dashboard.pattern);
});

test("config.yaml publishes the image's own ports with the health check on the HTTP port", () => {
  const rtsp = `${SPEC.rtsp_port.default}/tcp`;
  const httpPort = `${SPEC.http_port.default}/tcp`;
  const ports = [rtsp, httpPort, `${SPEC.touch_https_port.default}/tcp`, `${SPEC.still_https_port.default}/tcp`].sort();
  assert.deepEqual(Object.keys(config.ports).sort(), ports);
  assert.deepEqual(Object.keys(config.ports_description).sort(), ports);
  assert.equal(config.watchdog, `http://[HOST]:[PORT:${SPEC.http_port.default}]/health`);
  assert.deepEqual(config.arch, ["aarch64", "amd64"]);
});

test("socket-only Supervisor sign-in has an AppArmor write rule for the socket alone", () => {
  const socket = "/run/supervisor/api/supervisor.sock";
  assert.equal(config.apparmor, true);
  assert.equal(config.homeassistant_api, true);
  assert.equal(config.supervisor_api_tcp, false);
  assert.equal(parseOptions({}, { supervisorSocket: socket }).config.supervisorSocket, socket);
  const rules = readFileSync(path.join(APP, "apparmor.txt"), "utf8").split("\n")
    .map(line => line.split("#", 1)[0].trim());
  const runWrites = rules.filter(rule => /^(?:owner\s+)?\/run\/\S*\s+\w*w\w*,$/.test(rule));
  assert.deepEqual(runWrites, [`${socket} rw,`]);
});

test("config.yaml, the package and the app changelog carry one version", () => {
  const pkg = JSON.parse(readFileSync(path.join(ROOT, "package.json"), "utf8"));
  assert.equal(config.version, pkg.version);
  const changes = readFileSync(path.join(APP, "CHANGELOG.md"), "utf8");
  assert.ok(changes.split(/\r?\n/).includes(`## ${config.version}`));
});

for (const [language, translation] of Object.entries(translations)) {
  test(`the ${language} translation names and describes every app option and port`, () => {
    assert.deepEqual(Object.keys(translation.configuration).sort(), [...appKeys].sort());
    for (const key of appKeys) {
      const entry = translation.configuration[key];
      assert.equal(typeof entry.name, "string", `${language} name of ${key}`);
      assert.ok(entry.name.length > 0 && entry.name.length <= 40, `${language} name of ${key}`);
      assert.equal(typeof entry.description, "string", `${language} description of ${key}`);
    }
    assert.deepEqual(Object.keys(translation.network).sort(), Object.keys(config.ports).sort());
  });
}

test("no options give the defaults; outside the app the address and token are needed", () => {
  const inApp = parseOptions({}, { supervisorToken: "supervisor" });
  assert.equal(inApp.errors, undefined);
  for (const [key, spec] of Object.entries(SPEC)) {
    assert.deepEqual(inApp.config[key], spec.optional ? "" : spec.default, key);
  }
  assert.equal(inApp.config.authMode, "supervisor");
  assert.equal(inApp.config.coreUrl, "http://homeassistant:8123");

  const outside = parseOptions({});
  assert.deepEqual(outside.errors, [
    "Option ha_url: needed when the renderer does not run as a Home Assistant app",
    "Option access_token: needed when the renderer does not run as a Home Assistant app",
  ]);
});

test("wrong values are refused with the option's name, a refused token is not echoed", () => {
  const { errors } = parseOptions({
    fps: 31,
    zoom: "big",
    width: 801,
    theme: "blue",
    dashboards: ["/lovelace/0", "lovelace"],
    access_token: "short secret",
    unknown: 1,
    touch_enabled: "maybe",
    header_height: 1.5,
  }, { supervisorToken: "s" });
  assert.deepEqual(errors, [
    "Option unknown: unknown option",
    "Option dashboards: expected a path like /dashboard-name/view in each entry, not \"lovelace\"",
    "Option access_token: expected a long-lived access token",
    "Option theme: expected one of dark, light, configured",
    "Option header_height: expected a whole number",
    "Option zoom: expected a number",
    "Option fps: 31 is not between 1 and 30",
    "Option touch_enabled: expected true or false",
  ]);
  assert.ok(!errors.join(" ").includes("short secret"));
  assert.deepEqual(parseOptions({ width: 801 }, { supervisorToken: "s" }).errors, ["Options width and height: H.264 needs even numbers"]);
});

test("environment variables are read, the options file wins, text is converted", () => {
  const dir = mkdtempSync(path.join(os.tmpdir(), "renderer-options-"));
  try {
    const file = path.join(dir, "options.json");
    writeFileSync(file, JSON.stringify({ fps: 10, theme: "light" }));
    const raw = readOptions({ file, env: { RENDERER_FPS: "20", RENDERER_HIDE_HEADER: "false", RENDERER_ZOOM: "1.25", RENDERER_ACCESS_TOKEN: "" } });
    assert.deepEqual(raw, { fps: 10, theme: "light", hide_header: "false", zoom: "1.25" });
    const { config: parsed } = parseOptions({ ...raw, ha_url: "http://ha.local:8123/", access_token: TOKEN });
    assert.equal(parsed.fps, 10);
    assert.equal(parsed.hide_header, false);
    assert.equal(parsed.zoom, 1.25);
    assert.equal(parsed.authMode, "token");
    assert.deepEqual(parsed.pageUrls, ["http://ha.local:8123/lovelace/0"]);
    assert.deepEqual(readOptions({ file: path.join(dir, "missing.json"), env: {} }), {});
    writeFileSync(file, "[1]");
    assert.throws(() => readOptions({ file, env: {} }), /does not hold a JSON object/);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("monitor touch requires its picture size, independent of crop and zoom", () => {
  const saved = { touch_station: "c300x-000000000001", touch_psk: "a".repeat(64), zoom: 1.25, header_height: 56 };
  const parse = options => parseOptions({ ...saved, ...options }, { supervisorToken: "test" });
  for (const [width, height] of [[640, 384], [800, 384], [640, 480], [1280, 720]]) {
    const { config, warnings } = parse({ width, height });
    assert.deepEqual([config.width, config.height, config.touch_enabled], [width, height, false]);
    assert.equal(config.touch_psk, saved.touch_psk);
    assert.match(warnings.join(" "), /view-only.*800x480/i);
  }
  assert.equal(parse({ width: 800, height: 480 }).config.touch_enabled, true);
  assert.deepEqual(parse({ width: 640, height: 384, touch_enabled: false }).warnings, []);
});

test("only malformed touch_psk degrades to view-only; other invalid options still fail", () => {
  const parse = raw => parseOptions(raw, { supervisorToken: "supervisor" });
  for (const psk of [false, 42, {}, ["a".repeat(64)], "a".repeat(63), "A".repeat(64), "a".repeat(65)]) {
    const result = parse({ touch_psk: psk });
    assert.equal(result.config?.touch_psk, "");
    assert.match(result.warnings.join(" "), /touch_psk.*view-only.*Page 0/i);
    for (const invalid of [{ touch_station: "bad" }, { access_token: "bad" }, { width: 801 }, { touch_enabled: "bad" }]) {
      assert.equal(parse({ touch_psk: psk, ...invalid }).config, undefined);
    }
  }
  assert.equal(parse({ touch_psk: "a".repeat(64) }).config.touch_psk, "a".repeat(64));
});

test("the header crop, the browser size, the key frame distance and the rate buffer follow the options", () => {
  const base = { ha_url: "http://ha:8123", access_token: TOKEN };
  const plain = parseOptions(base).config;
  assert.equal(plain.cropTop, 56);
  assert.deepEqual([plain.captureWidth, plain.captureHeight, plain.cssWidth, plain.cssHeight], [800, 536, 800, 536]);
  assert.equal(plain.gop, 7);
  assert.equal(plain.vbvBuffer, 3000);
  assert.deepEqual(plain.secrets, [TOKEN]);

  const zoomed = parseOptions({ ...base, zoom: 1.25, header_height: 57, fps: 30, keyframe_interval: 1, vbv_buffer: 600 }).config;
  // 57 px at 125 % is 71.25 picture pixels: rounded to an even crop.
  assert.equal(zoomed.cropTop, 72);
  assert.deepEqual([zoomed.cssWidth, zoomed.cssHeight], [640, 442]);
  assert.equal(zoomed.gop, 30);
  assert.equal(zoomed.vbvBuffer, 600);

  const noHeader = parseOptions({ ...base, hide_header: false }).config;
  assert.equal(noHeader.cropTop, 0);
  assert.equal(noHeader.captureHeight, 480);
  assert.equal(parseOptions({ ...base, fps: 1, keyframe_interval: 0.1 }).config.gop, 1);
});

test("the page address carries the query and can move to the sign-in proxy", () => {
  const { config: parsed } = parseOptions({ dashboards: ["/door/display", "/lovelace/0"], url_query: "kiosk&edit=0" }, { supervisorToken: "s" });
  assert.deepEqual(parsed.pageUrls, ["http://homeassistant:8123/door/display?kiosk&edit=0", "http://homeassistant:8123/lovelace/0?kiosk&edit=0"]);
  assert.deepEqual(pageAddress(parsed, "http://127.0.0.1:4000"), {
    baseUrl: "http://127.0.0.1:4000",
    pageUrls: ["http://127.0.0.1:4000/door/display?kiosk&edit=0", "http://127.0.0.1:4000/lovelace/0?kiosk&edit=0"],
  });
  assert.deepEqual(derive(parsed, "s").secrets, ["s"]);
});

test("dashboards: a list of 1 to 10 different paths, from the options file or a variable", () => {
  const parse = (dashboards) => parseOptions({ dashboards }, { supervisorToken: "s" });
  assert.deepEqual(parse(undefined).config.dashboards, ["/lovelace/0"]);
  assert.deepEqual(parse(["/dashboard-door/display", "/lovelace/0", "/lovelace/energy"]).config.dashboards,
    ["/dashboard-door/display", "/lovelace/0", "/lovelace/energy"]);
  const ten = Array.from({ length: 10 }, (_, i) => `/dashboard-door/${i}`);
  assert.equal(parse(ten).config.dashboards.length, 10);
  assert.deepEqual(parse([]).errors, ["Option dashboards: expected 1 to 10 paths, not 0"]);
  assert.deepEqual(parse([...ten, "/lovelace/0"]).errors, ["Option dashboards: expected 1 to 10 paths, not 11"]);
  assert.deepEqual(parse("/lovelace/0").config.dashboards, ["/lovelace/0"]);
  assert.deepEqual(parse({ path: "/lovelace/0" }).errors, ["Option dashboards: expected a list of paths"]);
  assert.deepEqual(parse(["/lovelace/0", 3, "/a b"]).errors, ["Option dashboards: expected a path like /dashboard-name/view in each entry, not 3, \"/a b\""]);
  assert.deepEqual(parse(["/a/0", "/b/0", "/a/0", "/a/0"]).errors, ["Option dashboards: /a/0 listed more than once"]);
  // The default list is not shared between parsed configurations.
  parse(undefined).config.dashboards.push("/x");
  assert.deepEqual(parse(undefined).config.dashboards, ["/lovelace/0"]);

  const raw = readOptions({ env: { RENDERER_DASHBOARDS: " /dashboard-door/display\n/lovelace/0  " } });
  assert.deepEqual(parse(raw.dashboards).config.dashboards, ["/dashboard-door/display", "/lovelace/0"]);
});
