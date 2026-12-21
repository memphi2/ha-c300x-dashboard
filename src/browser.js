// The headless browser with the dashboard: starts Chromium, signs the page
// in, keeps it loaded and current, and offers pictures and touch input.

import { EventEmitter } from "node:events";
import { spawn } from "node:child_process";

import { Cdp } from "./cdp.js";
import { leftDashboard, shortUrl } from "./dashboard.js";
import { atTopEdge, classifySwipe, controlExpression, heading, headingDown, isDownSwipe, nextIndex, showExpression } from "./gesture.js";
import { Supervised } from "./supervise.js";
import { treeMemoryMb } from "./procstat.js";
import { Fling, flickSpeed, releaseVelocity, SCROLL_FUNCTION, scrollerExpression, VELOCITY_WINDOW_MS } from "./momentum.js";
import { childEnv, ownedDir, removeDir } from "./workdir.js";

const WATCH_MS = 5000;
const LOAD_WATCH_MS = 500;
const MEMORY_WATCH_MS = 30000;
const STILL_CACHE_MS = 300;
const RETRY_MIN_MS = 2000;
const RETRY_MAX_MS = 30000;
const LOGIN_RETRY_MS = 60000;
const SILENT_PROBES_BEFORE_RESTART = 3;
const FAR_FUTURE_MS = 4102444800000;
// A page that leaves the dashboard again within this time is brought back
// with the growing retry wait instead of at once.
const RETURN_CALM_MS = 30000;
// Pages kept for the way back, the shown one included.
const HISTORY_MAX = 20;
const SYSTEM_CLOCK = {
  now: () => Date.now(),
  setTimeout: (fn, ms) => setTimeout(fn, ms),
  clearTimeout: (timer) => clearTimeout(timer),
};

export function chromiumArgs(config, { profileDir, noSandbox }) {
  const args = [
    "--headless=new",
    "--remote-debugging-pipe",
    `--user-data-dir=${profileDir}`,
    `--window-size=${config.cssWidth},${config.cssHeight}`,
    "--hide-scrollbars",
    "--mute-audio",
    "--no-first-run",
    "--no-default-browser-check",
    "--disable-gpu",
    "--disable-dev-shm-usage",
    "--disable-extensions",
    "--disable-sync",
    "--disable-background-networking",
    "--disable-component-update",
    "--disable-default-apps",
    "--disable-breakpad",
    // OverscrollHistoryNavigation: a horizontal swipe on the display would
    // go back or forward in the page history, away from the dashboard.
    "--disable-features=Translate,MediaRouter,OptimizationHints,AutofillServerCommunication,OverscrollHistoryNavigation",
    "--autoplay-policy=no-user-gesture-required",
    // Memory: one renderer, a small disk cache and a capped JavaScript heap.
    "--renderer-process-limit=1",
    "--disk-cache-size=33554432",
    `--js-flags=--max-old-space-size=${Math.floor(config.chromium_memory_mb / 2)}`,
  ];
  if (noSandbox) args.push("--no-sandbox", "--no-zygote");
  args.push("about:blank");
  return args;
}

// Runs before the page's own scripts on every load of the Home Assistant
// origin: the sign-in and the local preferences of this browser.
export function pageScript(config) {
  const origin = new URL(config.baseUrl).origin;
  const settings = {
    origin,
    tokens: {
      // The socket authenticates the app, but HA's frontend still needs a nonempty auth frame.
      access_token: config.authMode === "supervisor" ? (config.supervisorSocket ? "socket" : config.supervisorToken) : config.access_token,
      token_type: "Bearer",
      expires_in: 1800,
      // The frontend keeps tokens only for its own address.
      hassUrl: origin,
      clientId: `${origin}/`,
      expires: FAR_FUTURE_MS,
      refresh_token: "",
    },
    theme: config.theme === "configured" ? null : { theme: "default", dark: config.theme === "dark" },
    hideSidebar: config.hide_sidebar,
    language: config.language,
  };
  return `(() => {
  const s = ${JSON.stringify(settings)};
  if (location.origin !== s.origin) return;
  try {
    localStorage.setItem("hassTokens", JSON.stringify(s.tokens));
    if (s.language) localStorage.setItem("selectedLanguage", JSON.stringify(s.language));
    if (s.theme) localStorage.setItem("selectedTheme", JSON.stringify(s.theme));
    if (s.hideSidebar) localStorage.setItem("dockedSidebar", JSON.stringify("always_hidden"));
  } catch (error) {}
  if (s.theme && typeof WebSocket === "function") {
    // The frontend also loads a theme saved in the user's profile and
    // prefers it. Hide it from this browser only; the profile is not changed.
    const Native = WebSocket;
    const themeIds = new WeakMap();
    const wrapped = new WeakMap();
    const blank = (socket, event) => {
      const ids = themeIds.get(socket);
      if (!ids || typeof event.data !== "string") return event;
      let message;
      try { message = JSON.parse(event.data); } catch (error) { return event; }
      let changed = false;
      for (const item of [].concat(message)) {
        if (item && ids.has(item.id) && item.type === "event" && item.event && item.event.value != null) {
          item.event.value = null;
          changed = true;
        }
      }
      return changed ? new MessageEvent("message", { data: JSON.stringify(message) }) : event;
    };
    window.WebSocket = class extends Native {
      send(data) {
        try {
          for (const item of [].concat(JSON.parse(data))) {
            if (item && item.type === "frontend/subscribe_user_data" && item.key === "theme") {
              if (!themeIds.has(this)) themeIds.set(this, new Set());
              themeIds.get(this).add(item.id);
            }
          }
        } catch (error) {}
        return super.send(data);
      }
      addEventListener(type, listener, options) {
        if (type !== "message" || typeof listener !== "function") return super.addEventListener(type, listener, options);
        if (!wrapped.has(this)) wrapped.set(this, new WeakMap());
        let inner = wrapped.get(this).get(listener);
        if (!inner) {
          inner = (event) => listener.call(this, blank(this, event));
          wrapped.get(this).set(listener, inner);
        }
        return super.addEventListener(type, inner, options);
      }
      removeEventListener(type, listener, options) {
        return super.removeEventListener(type, (type === "message" && wrapped.get(this)?.get(listener)) || listener, options);
      }
      set onmessage(listener) {
        super.onmessage = typeof listener === "function" ? (event) => listener.call(this, blank(this, event)) : listener;
      }
      get onmessage() {
        return super.onmessage;
      }
    };
  }
})();`;
}

const PROBE = `(() => {
  const ha = document.querySelector("home-assistant");
  const hass = ha && ha.hass;
  return {
    protocol: location.protocol,
    path: location.pathname,
    ha: !!ha,
    connected: hass ? !!hass.connected : null,
    version: hass && hass.config ? hass.config.version || null : null,
    frontend: window.frontendVersion || null,
  };
})()`;

export class Browser extends EventEmitter {
  constructor({ config, log, executable, profileDir, noSandbox, spawnOptions = {}, identity = {}, clock = SYSTEM_CLOCK }) {
    super();
    this.clock = clock;
    this.config = config;
    this.log = log;
    this.profileDir = profileDir;
    this.cdp = null;
    this.session = null;
    this.state = "starting";
    this.detail = "";
    this.casting = false;
    this.wantCast = false;
    this.onFrame = null;
    this.stills = {};
    this.touchQueue = Promise.resolve();
    // The gesture the finger is in: it can still be a swipe between
    // dashboards or back, and its last moves give the speed of a flick.
    this.gesture = null;
    // The scroll that goes on after a flick, and touch starts not yet given
    // to the page: a flick waiting behind one does not start.
    this.fling = null;
    this.flingRun = 0;
    this.startsQueued = 0;
    this.retryMs = RETRY_MIN_MS;
    this.timers = new Set();
    this.mainFrameId = null;
    this.returns = { count: 0, last: null };
    this.returnedAt = -Infinity;
    // The dashboard shown, as index into the option dashboards.
    this.current = 0;
    this.beforeAlarm = 0;
    this.resetPage();
    this.process = new Supervised({
      name: "Chromium",
      log,
      spawn: () => {
        ownedDir(profileDir, identity, { fresh: true });
        const child = spawn(executable, chromiumArgs(config, { profileDir, noSandbox }), {
          ...spawnOptions,
          env: childEnv(spawnOptions.env),
          stdio: ["ignore", "ignore", "pipe", "pipe", "pipe"],
        });
        child.stderr.on("data", (chunk) => {
          for (const line of chunk.toString("utf8").split("\n")) {
            if (line.trim()) log.debug("Chromium", line.trim());
          }
        });
        return child;
      },
    });
    this.process.on("up", (child) => this.connect(child));
    this.process.on("down", () => this.disconnect());
  }

  get pageUrl() {
    return this.current === null ? this.config.alarmUrl : this.config.pageUrls[this.current];
  }

  get dashboard() {
    return this.current === null ? this.config.alarm_dashboard : this.config.dashboards[this.current];
  }

  resetPage() {
    // The allowed pages shown since the dashboard was opened, the shown one
    // last: the way back.
    this.history = [];
    this.loadedAt = 0;
    this.loadedVersion = null;
    this.wasDisconnected = false;
    this.silentProbes = 0;
    this.loginLogged = false;
  }

  start() {
    this.process.start();
    this.memoryTimer = setInterval(() => this.checkMemory(), MEMORY_WATCH_MS);
  }

  async stop() {
    clearInterval(this.memoryTimer);
    this.clearTimers();
    await this.process.stop();
    try {
      removeDir(this.profileDir);
    } catch (error) {
      this.log.debug("Browser", `profile not removed (${error.message})`);
    }
  }

  later(fn, ms) {
    const timer = setTimeout(() => {
      this.timers.delete(timer);
      fn();
    }, ms);
    this.timers.add(timer);
  }

  clearTimers() {
    for (const timer of this.timers) clearTimeout(timer);
    this.timers.clear();
    this.stopFling("the page changes");
  }

  setState(state, detail = "") {
    if (state === this.state && detail === this.detail) return;
    this.stopFling(`the page is ${state}`);
    this.state = state;
    this.detail = detail;
    this.emit("state", state);
  }

  send(method, params) {
    if (!this.cdp || !this.session) return Promise.reject(new Error(`${method}: no page`));
    return this.cdp.send(method, params, this.session);
  }

  async connect(child) {
    const cdp = new Cdp(child.stdio[3], child.stdio[4]);
    this.cdp = cdp;
    cdp.on("Page.screencastFrame", (params, session) => {
      if (session !== this.session) return;
      const ack = () => cdp.send("Page.screencastFrameAck", { sessionId: params.sessionId }, session).catch(() => {});
      if (this.onFrame && this.casting) this.onFrame(Buffer.from(params.data, "base64"), ack);
      else ack();
    });
    cdp.on("Inspector.targetCrashed", (_params, session) => {
      if (session === this.session) this.process.restart("the page crashed");
    });
    cdp.on("Page.frameNavigated", ({ frame }, session) => {
      if (session !== this.session || !frame || frame.parentId) return;
      this.mainFrameId = frame.id;
      this.navigated(frame.url + (frame.urlFragment || ""));
    });
    cdp.on("Page.navigatedWithinDocument", ({ frameId, url }, session) => {
      if (session === this.session && frameId === this.mainFrameId) this.navigated(url);
    });
    try {
      const { targetId } = await cdp.send("Target.createTarget", { url: "about:blank" });
      const { sessionId } = await cdp.send("Target.attachToTarget", { targetId, flatten: true });
      if (this.cdp !== cdp) return;
      this.session = sessionId;
      // The main frame has the target's id.
      this.mainFrameId = targetId;
      await this.send("Page.enable");
      await this.send("Inspector.enable");
      await this.send("Emulation.setDeviceMetricsOverride", {
        width: this.config.cssWidth,
        height: this.config.cssHeight,
        deviceScaleFactor: this.config.zoom,
        mobile: false,
      });
      if (this.config.touch_enabled) {
        await this.send("Emulation.setTouchEmulationEnabled", { enabled: true, maxTouchPoints: 1 });
      }
      await this.send("Page.addScriptToEvaluateOnNewDocument", { source: pageScript(this.config) });
      this.log.info("Browser", "Chromium is running");
      await this.navigate();
    } catch (error) {
      if (this.cdp === cdp) this.process.restart(`setup failed: ${error.message}`);
    }
  }

  disconnect() {
    this.clearTimers();
    if (this.cdp) this.cdp.close();
    this.cdp = null;
    this.session = null;
    this.casting = false;
    this.setState("starting");
    this.emit("gone");
  }

  // Opens the dashboard, or with url another allowed page that keeps the
  // pages before it (history) for the way back.
  async navigate(detail = "", { url = this.pageUrl, history = [] } = {}) {
    this.resetPage();
    this.history = history;
    this.setState("loading", detail);
    let failure;
    try {
      const result = await this.send("Page.navigate", { url });
      failure = result.errorText || "";
    } catch (error) {
      failure = error.message;
    }
    if (failure) {
      this.retryLater(`cannot open the dashboard (${failure})`);
      return false;
    }
    if (this.wantCast) await this.applyCast();
    this.later(() => this.watch(), LOAD_WATCH_MS);
    return true;
  }

  // The main frame went somewhere: a shown dashboard that is left for a page
  // outside the allowed views is opened again. While loading, the page
  // watch decides.
  navigated(url) {
    this.stopFling("the page went to another address");
    const where = leftDashboard(url, this.config);
    if (!where) this.remember(url);
    if (this.state !== "ready" || !where) return;
    const now = Date.now();
    const again = now - this.returnedAt < RETURN_CALM_MS;
    this.returnedAt = now;
    this.returns = { count: this.returns.count + 1, last: where };
    if (again) {
      this.retryLater(`the page keeps leaving the dashboard (${where})`);
      return;
    }
    this.log.warning("Browser", `the page left the dashboard for ${where}; it is opened again`);
    this.clearTimers();
    this.navigate(`left the dashboard for ${where}`);
  }

  // An allowed page in the history. The same page (another query or
  // fragment) or one below the shown page replaces the shown one: the
  // frontend redirects /lovelace to /lovelace/0 and keeps the History
  // panel's dates in the address, and back must not lead into them again.
  // Sign-in and error pages are not kept.
  remember(url) {
    if (!URL.canParse(url)) return;
    const parsed = new URL(url);
    if (parsed.origin !== new URL(this.pageUrl).origin || parsed.pathname.startsWith("/auth/")) return;
    const shown = this.history.at(-1);
    const path = shown && new URL(shown).pathname.replace(/\/+$/, "");
    if (shown && (parsed.pathname.replace(/\/+$/, "") === path || parsed.pathname.startsWith(`${path}/`))) {
      this.history[this.history.length - 1] = parsed.href;
      return;
    }
    this.history.push(parsed.href);
    if (this.history.length > HISTORY_MAX) this.history.shift();
  }

  // Shows the page before the shown one: true, or false where there is none
  // and the monitor leaves the dashboard itself.
  async back() {
    this.stopFling("back");
    if (this.state !== "ready") return false;
    if (this.history.length < 2) {
      if (this.current !== null) return false;
      return this.selectDashboard(this.beforeAlarm);
    }
    this.history.pop();
    const url = this.history.at(-1);
    this.log.info("Touch", `back to ${shortUrl(url)}`);
    // The navigation this causes is the same page and replaces, not adds.
    if (await this.showInPage(url)) return true;
    this.clearTimers();
    await this.navigate(`back to ${shortUrl(url)}`, { url, history: this.history.slice(0, -1) });
    return true;
  }

  // back() for the monitor's back button, after the touches before it.
  queueBack() {
    this.stopFling("back");
    const result = this.touchQueue.then(() => this.back());
    this.touchQueue = result.catch((error) => this.log.debug("Touch", `back failed (${error.message})`));
    return result.catch(() => false);
  }

  queueAlarm() {
    this.stopFling("alarm dashboard");
    const result = this.touchQueue.then(async () => {
      if (!this.config.alarmUrl || this.gesture) return false;
      if (this.current !== null) this.beforeAlarm = this.current;
      return this.selectDashboard(null);
    }).catch(() => false);
    this.touchQueue = result;
    return result;
  }

  retryLater(reason, wait = this.retryMs) {
    this.setState("error", reason);
    this.log.warning("Browser", `${reason}; next try in ${Math.round(wait / 1000)} s`);
    this.retryMs = Math.min(this.retryMs * 2, RETRY_MAX_MS);
    this.clearTimers();
    this.later(() => this.navigate(), wait);
  }

  async reload(reason) {
    this.log.info("Browser", `dashboard is loaded again (${reason})`);
    this.clearTimers();
    await this.navigate();
  }

  // Looks at the page and decides whether it is fine, loading, or has to be
  // opened again.
  async watch() {
    let probe;
    try {
      const result = await this.send("Runtime.evaluate", { expression: PROBE, returnByValue: true });
      probe = result.result.value;
    } catch (error) {
      if (!this.session) return;
      this.silentProbes += 1;
      if (this.silentProbes >= SILENT_PROBES_BEFORE_RESTART) {
        this.process.restart(`the page does not answer: ${error.message}`);
        return;
      }
      this.later(() => this.watch(), WATCH_MS);
      return;
    }
    this.silentProbes = 0;
    const now = Date.now();
    const config = this.config;

    if (probe.protocol === "chrome-error:") {
      this.retryLater("the dashboard address cannot be reached");
      return;
    }
    if (probe.path.startsWith("/auth/")) {
      if (!this.loginLogged) {
        this.loginLogged = true;
        this.log.error("Browser", config.authMode === "supervisor"
          ? "Home Assistant asks for a login; set the options ha_url and access_token"
          : "Home Assistant refused the access token; check the option access_token");
      }
      this.setState("login", "Home Assistant asks for a login");
      this.clearTimers();
      this.later(() => this.navigate(), LOGIN_RETRY_MS);
      return;
    }

    if (probe.ha && probe.connected !== true) {
      // Still starting, or Home Assistant is away. The page reconnects by
      // itself; it is loaded again once the connection is back.
      if (this.state === "ready") {
        this.wasDisconnected = true;
        this.setState("loading", "no connection to Home Assistant");
        this.log.warning("Browser", "connection to Home Assistant lost");
      }
      this.later(() => this.watch(), this.wasDisconnected ? WATCH_MS : LOAD_WATCH_MS);
      return;
    }
    if (this.wasDisconnected) {
      await this.reload("Home Assistant is back");
      return;
    }
    if (this.state !== "ready") {
      this.loadedAt = now;
      this.loadedVersion = probe.version;
      this.retryMs = RETRY_MIN_MS;
      this.setState("ready");
      this.log.info("Browser", probe.ha
        ? `dashboard ${this.dashboard} is shown (Home Assistant ${probe.version ?? "?"})`
        : "page is shown");
      // A screencast asked for during the navigation is refused by Chromium
      // ("Not attached to an active page"); the loaded page takes it.
      if (this.wantCast) await this.applyCast();
      // Only the dashboard in the history, for the same reason not earlier:
      // back leads nowhere else.
      await this.send("Page.resetNavigationHistory").catch((error) => this.log.debug("Browser", `history kept (${error.message})`));
    } else if (config.reload_on_update && probe.version && this.loadedVersion && probe.version !== this.loadedVersion) {
      await this.reload(`Home Assistant ${probe.version}`);
      return;
    } else if (config.reload_interval_minutes && now - this.loadedAt >= config.reload_interval_minutes * 60000) {
      await this.reload("reload interval");
      return;
    }
    this.later(() => this.watch(), WATCH_MS);
  }

  checkMemory() {
    const pid = this.process.child?.pid;
    if (!pid) return;
    const used = treeMemoryMb(pid);
    this.memoryMb = used;
    if (used > this.config.chromium_memory_mb) {
      this.process.restart(`uses ${Math.round(used)} MiB anonymous RSS, limit ${this.config.chromium_memory_mb} MiB`);
    }
  }

  async applyCast() {
    try {
      if (this.wantCast) {
        await this.send("Page.startScreencast", {
          format: "jpeg",
          quality: this.config.jpeg_quality,
          maxWidth: this.config.captureWidth,
          maxHeight: this.config.captureHeight,
          everyNthFrame: 1,
        });
        this.casting = true;
      } else if (this.casting) {
        this.casting = false;
        await this.send("Page.stopScreencast");
      }
    } catch (error) {
      this.log.debug("Browser", `screencast: ${error.message}`);
    }
  }

  // Pictures for the encoder: onFrame(jpeg, ack) until stopCast().
  startCast(onFrame) {
    this.onFrame = onFrame;
    this.wantCast = true;
    return this.applyCast();
  }

  stopCast() {
    this.wantCast = false;
    return this.applyCast();
  }

  // The current picture without the header, also while nothing is encoded.
  still(format) {
    const cached = this.stills[format];
    const now = Date.now();
    if (cached?.pending) return cached.pending;
    if (cached?.image && now - cached.at < STILL_CACHE_MS) return Promise.resolve(cached.image);
    const config = this.config;
    const pending = this.send("Page.captureScreenshot", {
      format,
      ...(format === "jpeg" ? { quality: config.still_quality } : {}),
      clip: {
        x: 0,
        y: config.cropTop / config.zoom,
        width: config.width / config.zoom,
        height: config.height / config.zoom,
        scale: 1,
      },
      optimizeForSpeed: true,
    }).then(
      (result) => {
        const image = Buffer.from(result.data, "base64");
        this.stills[format] = { image, at: Date.now() };
        return image;
      },
      (error) => {
        // While the browser restarts the display still gets the last picture.
        this.stills[format] = { image: cached?.image, at: 0 };
        if (cached?.image) return cached.image;
        throw error;
      },
    );
    this.stills[format] = { image: cached?.image, at: cached?.at ?? 0, pending };
    return pending;
  }

  // Only the display's own touches (one per request) fling; a tap, hold or
  // swipe request is a fixed gesture. Those count from their arrival: the
  // speed of a flick must not grow while they wait here.
  touch(steps) {
    const arrived = steps.length === 1 ? this.clock.now() : null;
    const starts = steps.filter((step) => step.type === "touchStart").length;
    if (starts) this.stopFling("a new touch");
    this.startsQueued += starts;
    this.touchQueue = this.touchQueue.then(async () => {
      for (const step of steps) {
        if (step.wait) await new Promise((resolve) => setTimeout(resolve, step.wait));
        if (step.type === "touchStart") this.startsQueued -= 1;
        const gesture = this.gesture;
        if (await this.forPage(step, arrived ?? this.clock.now())) {
          await this.dispatch(step.type, step);
          if (step.type === "touchEnd" && steps.length === 1 && gesture?.mode === "page") this.flick(gesture);
        }
      }
    }).catch((error) => this.log.debug("Touch", `not delivered (${error.message})`));
    return this.touchQueue;
  }

  dispatch(type, point) {
    return this.send("Input.dispatchTouchEvent", {
      type,
      touchPoints: type === "touchEnd" || type === "touchCancel" ? [] : [{ x: point.x, y: point.y }],
    });
  }

  // Give touches to the page unless a direction is recognized as navigation.
  async forPage(step, now = this.clock.now()) {
    const { zoom } = this.config;
    const sideways = this.current === null || this.config.pageUrls.length > 1;
    if (step.type === "touchStart") {
      this.stopFling("a new touch");
      const from = this.state === "ready" && this.history.length > 1 && atTopEdge(step, this.config) ? this.history.at(-1) : null;
      this.gesture = { start: step, at: now, maxDy: 0, maxDx: 0, mode: "open", control: this.controlAt(step), from, samples: [{ t: now, x: step.x, y: step.y }] };
      return true;
    }
    const gesture = this.gesture;
    if (!gesture) return true;
    gesture.samples.push({ t: now, x: step.x, y: step.y });
    while (now - gesture.samples[0].t > 2 * VELOCITY_WINDOW_MS && gesture.samples.length > 2) gesture.samples.shift();
    gesture.maxDy = Math.max(gesture.maxDy, Math.abs(step.y - gesture.start.y));
    gesture.maxDx = Math.max(gesture.maxDx, Math.abs(step.x - gesture.start.x));
    if (step.type === "touchEnd") {
      this.gesture = null;
      if (gesture.mode === "back") {
        if (this.history.at(-1) === gesture.from && isDownSwipe({ ...gesture, end: step, ms: now - gesture.at }, zoom)) {
          await this.back();
        }
        return false;
      }
      if (gesture.mode !== "swipe") return true;
      const direction = classifySwipe({ start: gesture.start, end: step, maxDy: gesture.maxDy, ms: now - gesture.at }, this.config.zoom);
      if (direction) await this.switchDashboard(direction);
      else this.log.debug("Touch", "sideways gesture too short, too slow or not straight: the dashboard stays");
      return false;
    }
    if (gesture.mode !== "open") return gesture.mode === "page";
    const way = heading(gesture.start, step, zoom);
    if (way === null) return true;
    const back = gesture.from && headingDown(gesture.start, step, zoom);
    if (back || (sideways && way === "sideways")) {
      const control = await gesture.control;
      if (!control) {
        gesture.mode = back ? "back" : "swipe";
        await this.dispatch("touchCancel");
        return false;
      }
      this.log.debug("Touch", `${back ? "top-edge swipe" : "sideways"} on ${control}: given to the page`);
    }
    gesture.mode = "page";
    return true;
  }

  // After a scroll that went to the page: a flick goes on scrolling what the
  // finger scrolled, unless the gesture started on a control.
  async flick(gesture) {
    const speed = flickSpeed(releaseVelocity(gesture.samples));
    if (!speed || this.startsQueued > 0 || this.state !== "ready") return;
    const run = ++this.flingRun;
    const control = await gesture.control;
    if (run !== this.flingRun) return;
    if (control) {
      this.log.debug("Touch", `flick on ${control}: no momentum`);
      return;
    }
    const end = gesture.samples.at(-1);
    const group = `momentum-${run}`;
    let scroller;
    try {
      const result = await this.send("Runtime.evaluate", { expression: scrollerExpression(end, speed > 0), objectGroup: group });
      scroller = result.exceptionDetails ? null : result.result.objectId;
    } catch (error) {
      this.log.debug("Touch", `flick without a scroller (${error.message})`);
      return;
    }
    if (!scroller) return;
    if (run !== this.flingRun) {
      this.send("Runtime.releaseObjectGroup", { objectGroup: group }).catch(() => {});
      return;
    }
    this.log.debug("Touch", `flick: ${speed.toFixed(2)} px/ms`);
    this.fling = new Fling({
      speed,
      clock: this.clock,
      scroll: async (dy) => {
        const result = await this.send("Runtime.callFunctionOn", { objectId: scroller, functionDeclaration: SCROLL_FUNCTION, arguments: [{ value: dy }], returnByValue: true });
        if (result.exceptionDetails) throw new Error("the scroller is gone");
        return result.result.value === true;
      },
      done: (reason) => {
        this.log.debug("Touch", `flick ended: ${reason}`);
        if (run === this.flingRun) this.fling = null;
        this.send("Runtime.releaseObjectGroup", { objectGroup: group }).catch(() => {});
      },
    });
  }

  stopFling(reason) {
    this.flingRun += 1;
    if (this.fling) this.fling.stop(reason);
    this.fling = null;
  }

  // Asked before the page gets the touch, answered while the finger moves.
  controlAt(point) {
    return this.send("Runtime.evaluate", { expression: controlExpression(point), returnByValue: true }).then(
      (result) => (result.exceptionDetails ? "an unknown element" : result.result.value),
      () => "an unknown element",
    );
  }

  async showInPage(url) {
    if (!url || this.state !== "ready") return false;
    try {
      const result = await this.send("Runtime.evaluate", { expression: showExpression(url), returnByValue: true });
      return !result.exceptionDetails && result.result.value === true;
    } catch (error) {
      this.log.debug("Touch", `switch in the page failed (${error.message})`);
      return false;
    }
  }

  // Shows the next or the previous dashboard, after the last the first.
  // Within Home Assistant's frontend the page switches like its own links do,
  // without loading again; otherwise the dashboard is opened. The stream
  // goes on either way.
  async switchDashboard(direction) {
    this.stopFling("another dashboard");
    const count = this.config.pageUrls.length;
    await this.selectDashboard(this.current === null ? this.beforeAlarm : nextIndex(this.current, direction, count));
  }

  async selectDashboard(index) {
    const previous = this.current;
    this.current = index;
    this.log.info("Touch", index === null ? "alarm dashboard" : `dashboard ${index + 1} of ${this.config.pageUrls.length}, ${this.dashboard}`);
    this.history = [this.pageUrl];
    if (await this.showInPage(this.pageUrl)) {
      await this.send("Page.resetNavigationHistory").catch((error) => this.log.debug("Browser", `history kept (${error.message})`));
      return true;
    }
    this.clearTimers();
    const accepted = await this.navigate(`switched to ${this.dashboard}`);
    if (!accepted) this.current = previous;
    return accepted;
  }
}
