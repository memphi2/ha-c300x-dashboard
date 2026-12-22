// Every renderer option, its default and its limits. The app's config.yaml
// and translations are checked against this table by tests/options.test.mjs.
// Options with app: false are not offered in the app: there the ports are
// the image's own and the host ports are set in the app's Network section.

import { existsSync, readFileSync } from "node:fs";

export const PRESETS = ["ultrafast", "superfast", "veryfast", "faster", "fast", "medium", "slow"];
export const THEMES = ["dark", "light", "configured"];
export const STILL_FORMATS = ["png", "jpeg"];
export const LOG_LEVELS = ["debug", "info", "warning", "error"];
export const DASHBOARDS_MAX = 10;
const MONITOR_WIDTH = 800;
const MONITOR_HEIGHT = 480;

export const SPEC = {
  alarm_dashboard: { type: "str", default: "", pattern: /^$|^\/[^/\\\s?#][^\\\s?#]*$/, hint: "a path like /lovelace/alarm" },
  // The first is shown at the start; a sideways swipe on the display moves
  // to the next or the previous one.
  dashboards: { type: "paths", default: ["/lovelace/0"], min: 1, max: DASHBOARDS_MAX, pattern: /^\/[^\s?#]*$/, hint: "a path like /dashboard-name/view" },
  ha_url: { type: "str", optional: true, pattern: /^https?:\/\/[^\s/?#]+(:\d+)?\/?$/, hint: "http(s)://host[:port] without a path" },
  access_token: { type: "str", optional: true, secret: true, pattern: /^\S{20,}$/, hint: "a long-lived access token" },
  theme: { type: "list", default: "dark", values: THEMES },
  url_query: { type: "str", optional: true, pattern: /^[^\s?#]{1,200}$/, hint: "a query string without the leading ?" },
  hide_sidebar: { type: "bool", default: true },
  hide_header: { type: "bool", default: true },
  header_height: { type: "int", default: 56, min: 0, max: 200 },
  width: { type: "int", default: MONITOR_WIDTH, min: 320, max: 1920 },
  height: { type: "int", default: MONITOR_HEIGHT, min: 240, max: 1080 },
  zoom: { type: "float", default: 1, min: 0.5, max: 3 },
  fps: { type: "int", default: 15, min: 1, max: 30 },
  bitrate: { type: "int", default: 3000, min: 250, max: 20000 },
  vbv_buffer: { type: "int", default: 0, min: 0, max: 40000 },
  keyframe_interval: { type: "float", default: 0.5, min: 0.1, max: 10 },
  x264_preset: { type: "list", default: "medium", values: PRESETS },
  jpeg_quality: { type: "int", default: 92, min: 30, max: 100 },
  still_format: { type: "list", default: "png", values: STILL_FORMATS },
  still_quality: { type: "int", default: 90, min: 30, max: 100 },
  touch_enabled: { type: "bool", default: true },
  touch_station: { type: "str", optional: true, pattern: /^c300x-[0-9a-f]{12}$/, hint: "station ID set by Home Assistant" },
  touch_psk: { type: "str", optional: true, secret: true, pattern: /^[0-9a-f]{64}$/, hint: "touch credential set by Home Assistant" },
  touch_https_port: { type: "int", default: 8566, min: 1024, max: 65535, app: false },
  media_psk: { type: "str", optional: true, secret: true, pattern: /^[0-9a-f]{64}$/, hint: "media credential set by Home Assistant" },
  still_https_port: { type: "int", default: 8567, min: 1024, max: 65535, app: false },
  always_encode: { type: "bool", default: false },
  idle_stop_seconds: { type: "int", default: 30, min: 0, max: 3600 },
  reload_on_update: { type: "bool", default: true },
  reload_interval_minutes: { type: "int", default: 0, min: 0, max: 10080 },
  chromium_memory_mb: { type: "int", default: 1024, min: 256, max: 8192 },
  rtsp_port: { type: "int", default: 8564, min: 1024, max: 65535, app: false },
  rtsp_path: { type: "str", default: "dash", pattern: /^[A-Za-z0-9_-]{1,32}$/, hint: "letters, digits, - and _ only" },
  http_port: { type: "int", default: 8565, min: 1024, max: 65535, app: false },
  log_level: { type: "list", default: "info", values: LOG_LEVELS },
};

export const SUPERVISOR_CORE_URL = "http://homeassistant:8123";
export const SUPERVISOR_URL = "http://supervisor/core";

function convert(key, spec, raw, errors) {
  if (spec.type === "bool") {
    if (typeof raw === "boolean") return raw;
    if (raw === "true" || raw === "1") return true;
    if (raw === "false" || raw === "0") return false;
    errors.push(`Option ${key}: expected true or false`);
    return undefined;
  }
  if (spec.type === "int" || spec.type === "float") {
    const value = typeof raw === "number" ? raw : typeof raw === "string" && raw.trim() !== "" ? Number(raw) : NaN;
    if (!Number.isFinite(value) || (spec.type === "int" && !Number.isInteger(value))) {
      errors.push(`Option ${key}: expected ${spec.type === "int" ? "a whole number" : "a number"}`);
      return undefined;
    }
    if (value < spec.min || value > spec.max) {
      errors.push(`Option ${key}: ${value} is not between ${spec.min} and ${spec.max}`);
      return undefined;
    }
    return value;
  }
  if (spec.type === "paths") return convertPaths(key, spec, raw, errors);
  if (typeof raw !== "string") {
    errors.push(`Option ${key}: expected text`);
    return undefined;
  }
  if (spec.type === "list") {
    if (!spec.values.includes(raw)) {
      errors.push(`Option ${key}: expected one of ${spec.values.join(", ")}`);
      return undefined;
    }
    return raw;
  }
  if (!spec.pattern.test(raw)) {
    // A refused secret is never echoed.
    errors.push(`Option ${key}: expected ${spec.hint}`);
    return undefined;
  }
  return raw;
}

// A list from the options file, or from a variable with the paths separated
// by spaces (a path has none).
function convertPaths(key, spec, raw, errors) {
  const list = typeof raw === "string" ? raw.split(/\s+/).filter(Boolean) : raw;
  if (!Array.isArray(list)) {
    errors.push(`Option ${key}: expected a list of paths`);
    return undefined;
  }
  if (list.length < spec.min || list.length > spec.max) {
    errors.push(`Option ${key}: expected ${spec.min} to ${spec.max} paths, not ${list.length}`);
    return undefined;
  }
  const wrong = list.filter((entry) => typeof entry !== "string" || !spec.pattern.test(entry));
  if (wrong.length) {
    errors.push(`Option ${key}: expected ${spec.hint} in each entry, not ${wrong.map((entry) => JSON.stringify(entry)).join(", ")}`);
    return undefined;
  }
  const twice = list.filter((entry, index) => list.indexOf(entry) !== index);
  if (twice.length) {
    errors.push(`Option ${key}: ${[...new Set(twice)].join(", ")} listed more than once`);
    return undefined;
  }
  return list;
}

// Options come from a JSON file (the app's /data/options.json) and from
// RENDERER_<OPTION> environment variables; the file wins.
export function readOptions({ file, env = process.env } = {}) {
  const raw = {};
  for (const key of Object.keys(SPEC)) {
    const value = env[`RENDERER_${key.toUpperCase()}`];
    if (value !== undefined && value !== "") raw[key] = value;
  }
  if (file && existsSync(file)) {
    const parsed = JSON.parse(readFileSync(file, "utf8"));
    if (parsed === null || typeof parsed !== "object" || Array.isArray(parsed)) {
      throw new Error(`${file} does not hold a JSON object`);
    }
    Object.assign(raw, parsed);
  }
  return raw;
}

export function parseOptions(raw, { supervisorToken = "", supervisorSocket } = {}) {
  const errors = [];
  const warnings = [];
  const options = {};
  for (const key of Object.keys(raw)) {
    if (!(key in SPEC)) errors.push(`Option ${key}: unknown option`);
  }
  for (const [key, spec] of Object.entries(SPEC)) {
    const value = raw[key];
    if (value === undefined || value === null || (spec.optional && value === "")) {
      options[key] = spec.optional ? "" : structuredClone(spec.default);
      continue;
    }
    if (key === "touch_psk" && (typeof value !== "string" || !spec.pattern.test(value))) {
      options[key] = "";
      warnings.push("Invalid touch_psk. View-only: save Page 0 again in Home Assistant to configure encrypted touch.");
      continue;
    }
    const converted = convert(key, spec, value, errors);
    if (converted !== undefined) options[key] = converted;
  }
  if (errors.length) return { errors };

  if (options.media_psk && (!options.touch_station || options.touch_psk === options.media_psk)) {
    errors.push("Encrypted media needs a station identity and a separate media credential");
  }
  if (options.width % 2 || options.height % 2) {
    errors.push("Options width and height: H.264 needs even numbers");
  }
  if (supervisorSocket !== undefined && supervisorSocket !== "/run/supervisor/api/supervisor.sock") {
    errors.push("Invalid Supervisor socket path");
  }
  if (!options.ha_url && !supervisorToken && !supervisorSocket) {
    errors.push("Option ha_url: needed when the renderer does not run as a Home Assistant app");
  }
  if (!options.access_token && !supervisorToken && !supervisorSocket) {
    errors.push("Option access_token: needed when the renderer does not run as a Home Assistant app");
  }
  if (errors.length) return { errors };
  if (options.touch_enabled && (options.width !== MONITOR_WIDTH || options.height !== MONITOR_HEIGHT)) {
    options.touch_enabled = false;
    warnings.push("View-only: set the picture size to 800x480 to use touch on the monitor.");
  }
  return { config: { ...derive(options, supervisorSocket ? "" : supervisorToken), supervisorSocket }, warnings };
}

// The addresses the browser opens, one for each dashboard in the order of the
// option, on the origin that serves the frontend.
export function pageAddress(options, origin) {
  const query = options.url_query ? `?${options.url_query}` : "";
  return {
    baseUrl: origin,
    ...(options.alarm_dashboard && { alarmUrl: origin + options.alarm_dashboard + query }),
    pageUrls: options.dashboards.map((dashboard) => origin + dashboard + query),
  };
}

// The browser draws width x height picture pixels below the cropped header.
// With a zoom the page gets fewer CSS pixels and a matching scale factor.
export function derive(options, supervisorToken = "") {
  const zoom = options.zoom;
  const cropTop = options.hide_header ? 2 * Math.round((options.header_height * zoom) / 2) : 0;
  const gop = Math.max(1, Math.floor(options.fps * options.keyframe_interval + 1e-9));
  const coreUrl = (options.ha_url || SUPERVISOR_CORE_URL).replace(/\/$/, "");
  return {
    ...pageAddress(options, coreUrl),
    ...options,
    legacySupervisorToken: supervisorToken,
    // Without a token of its own the page signs in through the Supervisor,
    // behind a local proxy (coreproxy.js) whose address the page then has.
    authMode: options.access_token ? "token" : "supervisor",
    coreUrl,
    cropTop,
    captureWidth: options.width,
    captureHeight: options.height + cropTop,
    cssWidth: Math.round(options.width / zoom),
    cssHeight: Math.round((options.height + cropTop) / zoom),
    gop,
    vbvBuffer: options.vbv_buffer || options.bitrate,
    secrets: [options.access_token, options.touch_psk, options.media_psk, supervisorToken].filter(Boolean),
  };
}
