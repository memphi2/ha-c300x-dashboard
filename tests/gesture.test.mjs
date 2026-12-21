// With several dashboards a sideways swipe shows the next or the previous
// one and is not given to the page; everything else reaches the page as it
// comes.

import assert from "node:assert/strict";
import test from "node:test";

import { Browser } from "../src/browser.js";
import { BACK_MAX_MS, BACK_MIN_PX, classifySwipe, DECIDE_PX, heading, isDownSwipe, nextIndex, sidewaysControl, SWIPE_MAX_MS, SWIPE_MIN_PX, TOP_EDGE_PX } from "../src/gesture.js";
import { createLog } from "../src/log.js";
import { parseOptions } from "../src/options.js";
import { touchSteps } from "../src/touch.js";

const THREE = ["/dashboard-door/display", "/lovelace/0", "/dashboard-garden/0"];
const options = (extra = {}) => parseOptions({ ha_url: "http://ha:8123", access_token: "t".repeat(40), ...extra }).config;
const swipe = (x1, y1, x2, y2, extra = {}) => ({ start: { x: x1, y: y1 }, end: { x: x2, y: y2 }, ms: 300, ...extra });

test("a finger from right to left is the next dashboard, left to right the previous one", () => {
  assert.equal(classifySwipe(swipe(600, 300, 200, 300)), "next");
  assert.equal(classifySwipe(swipe(200, 300, 600, 300)), "previous");
});

test("a swipe needs 120 picture pixels sideways", () => {
  assert.equal(SWIPE_MIN_PX, 120);
  assert.equal(classifySwipe(swipe(400, 300, 280, 300)), "next");
  assert.equal(classifySwipe(swipe(400, 300, 281, 300)), null);
  assert.equal(classifySwipe(swipe(400, 300, 520, 300)), "previous");
  // With a zoom the page has fewer pixels than the picture.
  assert.equal(classifySwipe(swipe(400, 300, 340, 300), 2), "next");
  assert.equal(classifySwipe(swipe(400, 300, 340, 300), 1), null);
});

test("a mostly vertical move is a scroll, not a swipe", () => {
  assert.equal(classifySwipe(swipe(400, 100, 400, 400)), null);
  assert.equal(classifySwipe(swipe(600, 100, 200, 300)), "next");
  assert.equal(classifySwipe(swipe(600, 100, 200, 301)), null);
  // A finger that went far up or down on the way and came back.
  assert.equal(classifySwipe(swipe(600, 300, 200, 300, { maxDy: 250 })), null);
  assert.equal(classifySwipe(swipe(600, 300, 200, 300, { maxDy: 150 })), "next");
});

test("a slow drag is no swipe", () => {
  assert.equal(SWIPE_MAX_MS, 1000);
  assert.equal(classifySwipe(swipe(600, 300, 200, 300, { ms: 1000 })), "next");
  assert.equal(classifySwipe(swipe(600, 300, 200, 300, { ms: 1001 })), null);
});

test("the way of a gesture is decided after a tap's jitter: clearly sideways or not", () => {
  const start = { x: 400, y: 300 };
  assert.equal(DECIDE_PX, 12);
  assert.equal(heading(start, { x: 411, y: 300 }), null);
  assert.equal(heading(start, { x: 400, y: 311 }), null);
  assert.equal(heading(start, { x: 388, y: 300 }), "sideways");
  assert.equal(heading(start, { x: 420, y: 310 }), "sideways");
  assert.equal(heading(start, { x: 420, y: 311 }), "other");
  assert.equal(heading(start, { x: 400, y: 288 }), "other");
  assert.equal(heading(start, { x: 406, y: 300 }, 2), "sideways");
});

test("the dashboards wrap around at both ends", () => {
  assert.equal(nextIndex(0, "next", 3), 1);
  assert.equal(nextIndex(2, "next", 3), 0);
  assert.equal(nextIndex(0, "previous", 3), 2);
  assert.equal(nextIndex(1, "previous", 3), 0);
  assert.equal(nextIndex(0, "next", 2), 1);
  assert.equal(nextIndex(1, "next", 2), 0);
});

const element = (tag, extra = {}) => ({ tag, type: null, role: null, scrollsX: false, touchAction: "auto", ...extra });
const card = [element("div"), element("hui-tile-card"), element("hui-masonry-view"), element("hui-root"), element("home-assistant"), element("body"), element("html")];

test("a swipe that starts on a card switches the dashboard", () => {
  assert.equal(sidewaysControl(card), null);
  assert.equal(sidewaysControl([element("button", { touchAction: "manipulation" }), ...card]), null);
  // The page itself a little wider than the display.
  assert.equal(sidewaysControl([element("div"), element("body", { scrollsX: true }), element("html", { scrollsX: true })]), null);
});

test("a swipe that starts on a slider, a sideways scroller or a dialog stays with the page", () => {
  assert.equal(sidewaysControl([element("div", { role: "slider" }), element("ha-control-slider"), ...card]), "div (slider)");
  for (const tag of ["ha-control-slider", "ha-slider", "md-slider", "mwc-slider", "ha-control-switch", "ha-hs-color-picker", "ha-control-circular-slider"]) {
    assert.equal(sidewaysControl([element("span"), element(tag), ...card]), tag);
  }
  assert.equal(sidewaysControl([element("input", { type: "range" }), ...card]), "input range");
  assert.equal(sidewaysControl([element("span"), element("div", { scrollsX: true }), ...card]), "div (scrolls sideways)");
  assert.equal(sidewaysControl([element("div", { touchAction: "pan-y" }), ...card]), "div (touch-action pan-y)");
  assert.equal(sidewaysControl([element("div", { touchAction: "pan-x pan-y" }), ...card]), null);
  assert.equal(sidewaysControl([element("div"), element("ha-more-info-dialog"), ...card]), "ha-more-info-dialog (dialog)");
});

// A browser whose page is a stand-in: what it is sent is recorded; the
// control check answers `control`, the switch in the page answers `inPage`.
function standIn({ dashboards = THREE, alarm_dashboard = "", control = null, inPage = true, state = "ready", zoom = 1 } = {}) {
  const lines = [];
  const browser = new Browser({
    config: options({ dashboards, alarm_dashboard, zoom }),
    log: createLog({ level: "debug", write: (line) => lines.push(line) }),
    executable: "/nonexistent",
    profileDir: "/var/tmp/renderer-gesture-test-unused",
  });
  const sent = [];
  const opened = [];
  browser.send = async (method, params) => {
    if (method === "Input.dispatchTouchEvent") {
      sent.push(params.type);
    } else if (method === "Runtime.evaluate") {
      if (params.expression.includes("elementFromPoint")) return { result: { value: control } };
      if (params.expression.includes("location-changed")) {
        sent.push(`show ${JSON.parse(params.expression.slice(params.expression.lastIndexOf("(") + 1, -1))}`);
        return { result: { value: inPage } };
      }
    } else {
      sent.push(method);
    }
    return {};
  };
  browser.navigate = async (detail) => {
    opened.push(browser.pageUrl);
    browser.setState("loading", detail);
    return true;
  };
  browser.setState(state);
  return { browser, sent, opened, lines };
}

// Raw touches as the display sends them: down, moves, up.
async function drag(browser, from, to, { moves = 10 } = {}) {
  const config = browser.config;
  const send = (body) => browser.touch(touchSteps(body, config));
  await send({ type: "down", ...from });
  for (let i = 1; i <= moves; i++) {
    await send({ type: "move", x: from.x + ((to.x - from.x) * i) / moves, y: from.y + ((to.y - from.y) * i) / moves });
  }
  await send({ type: "up", ...to });
}

const page = (moves) => ["touchStart", ...Array(moves).fill("touchMove"), "touchEnd"];

test("a sideways swipe shows the next dashboard in the page and is not given to the page", async () => {
  const { browser, sent, opened } = standIn();
  await drag(browser, { x: 600, y: 300 }, { x: 200, y: 310 }, { moves: 40 });
  // Moves within a tap's jitter (10 px each) reach the page before the way
  // is known; then the page gets a cancel and nothing more.
  assert.deepEqual(sent, ["touchStart", "touchMove", "touchCancel", "show http://ha:8123/lovelace/0", "Page.resetNavigationHistory"]);
  assert.equal(browser.current, 1);
  assert.equal(browser.dashboard, "/lovelace/0");
  assert.deepEqual(opened, []);
});

test("swipes go round: next after the last is the first, previous before the first the last", async () => {
  const { browser } = standIn();
  const left = () => drag(browser, { x: 700, y: 300 }, { x: 100, y: 300 });
  const right = () => drag(browser, { x: 100, y: 300 }, { x: 700, y: 300 });
  await right();
  assert.equal(browser.current, 2);
  await left();
  assert.equal(browser.current, 0);
  await left();
  await left();
  assert.equal(browser.current, 2);
  await left();
  assert.equal(browser.current, 0);
  await right();
  assert.equal(browser.current, 2);
});

test("the swipe request switches like raw touches", async () => {
  const { browser, sent } = standIn();
  await browser.touch(touchSteps({ type: "swipe", x1: 700, y1: 300, x2: 100, y2: 320 }, browser.config));
  assert.deepEqual(sent, ["touchStart", "touchCancel", "show http://ha:8123/lovelace/0", "Page.resetNavigationHistory"]);
  sent.length = 0;
  await browser.touch(touchSteps({ type: "swipe", x1: 100, y1: 300, x2: 700, y2: 280 }, browser.config));
  assert.equal(browser.current, 0);
  assert.equal(sent.at(-2), "show http://ha:8123/dashboard-door/display");
});

test("outside Home Assistant's frontend or while loading the dashboard is opened", async () => {
  const notHa = standIn({ inPage: false });
  await drag(notHa.browser, { x: 700, y: 300 }, { x: 100, y: 300 });
  assert.deepEqual(notHa.opened, ["http://ha:8123/lovelace/0"]);
  assert.ok(!notHa.sent.includes("Page.resetNavigationHistory"));

  const loading = standIn({ state: "loading" });
  await drag(loading.browser, { x: 700, y: 300 }, { x: 100, y: 300 });
  assert.deepEqual(loading.opened, ["http://ha:8123/lovelace/0"]);
  assert.ok(!loading.sent.some((entry) => entry.startsWith("show")));
});

test("vertical scrolls, taps and holds reach the page unchanged and switch nothing", async () => {
  const { browser, sent, opened } = standIn();
  await drag(browser, { x: 400, y: 400 }, { x: 400, y: 60 }, { moves: 15 });
  assert.deepEqual(sent, page(15));
  sent.length = 0;
  // Fast and diagonal, but more up than sideways.
  await drag(browser, { x: 600, y: 400 }, { x: 300, y: 100 }, { moves: 5 });
  assert.deepEqual(sent, page(5));
  sent.length = 0;
  await browser.touch(touchSteps({ type: "tap", x: 400, y: 300 }, browser.config));
  await browser.touch(touchSteps({ type: "hold", x: 400, y: 300, ms: 10 }, browser.config));
  await browser.touch(touchSteps({ type: "swipe", x1: 400, y1: 400, x2: 400, y2: 80 }, browser.config));
  assert.deepEqual(sent, [...page(0), ...page(0), ...page(8)]);
  assert.equal(browser.current, 0);
  assert.deepEqual(opened, []);
});

test("a sideways drag on a slider reaches the page and switches nothing", async () => {
  const { browser, sent, lines } = standIn({ control: "ha-control-slider" });
  await drag(browser, { x: 600, y: 300 }, { x: 200, y: 300 });
  assert.deepEqual(sent, page(10));
  assert.equal(browser.current, 0);
  assert.match(lines.join(""), /sideways on ha-control-slider: given to the page/);
});

test("a sideways gesture that is too short or comes back stays a no-op after the cancel", async () => {
  const { browser, sent } = standIn();
  await drag(browser, { x: 400, y: 300 }, { x: 330, y: 300 }, { moves: 2 });
  assert.deepEqual(sent, ["touchStart", "touchCancel"]);
  assert.equal(browser.current, 0);
});

test("with one dashboard every touch reaches the page, sideways swipes included", async () => {
  const { browser, sent, opened } = standIn({ dashboards: ["/dashboard-door/display"] });
  await drag(browser, { x: 700, y: 300 }, { x: 100, y: 300 });
  await browser.touch(touchSteps({ type: "swipe", x1: 700, y1: 300, x2: 100, y2: 300 }, browser.config));
  assert.deepEqual(sent, [...page(10), ...page(8)]);
  assert.equal(browser.current, 0);
  assert.deepEqual(opened, []);
});

for (const panel of ["/energy", "/history?entity_id=sensor.power"]) {
  test(`top-edge swipe from ${panel} returns to the exact dashboard view without reloading`, async () => {
    const { browser, sent, opened } = standIn({ dashboards: ["/lovelace/0"], zoom: 1.5 });
    assert.ok(browser.config.cropTop > 24);
    const view = "http://ha:8123/lovelace/sensors?kiosk#power";
    browser.navigated(view);
    browser.navigated(`http://ha:8123${panel}`);
    await drag(browser, { x: 400, y: 7 }, { x: 400, y: 175 });
    assert.deepEqual(sent, ["touchStart", "touchCancel", `show ${view}`]);
    assert.deepEqual(opened, []);
    assert.equal(browser.current, 0);
  });
}

test("the top-edge gesture does not change ordinary scrolling or leave the dashboard", async () => {
  const { browser, sent } = standIn();
  browser.navigated("http://ha:8123/lovelace/0");
  await drag(browser, { x: 400, y: 5 }, { x: 400, y: 160 });
  browser.navigated("http://ha:8123/energy");
  await drag(browser, { x: 400, y: 80 }, { x: 400, y: 235 });
  assert.deepEqual(sent, [...page(10), ...page(10)]);
  sent.length = 0;
  await drag(browser, { x: 400, y: 5 }, { x: 400, y: 50 });
  assert.deepEqual(sent, ["touchStart", "touchMove", "touchMove", "touchCancel"]);
});

test("the swipe back starts in a finger-wide top band and may be short, slow and a little slanted", async () => {
  assert.deepEqual([TOP_EDGE_PX, BACK_MIN_PX, BACK_MAX_MS], [72, 80, 1500]);
  const down = (dx, dy, ms, maxDx = 0) => isDownSwipe({ start: { x: 400, y: 10 }, end: { x: 400 + dx, y: 10 + dy }, maxDx, ms }, 1);
  assert.equal(down(0, 80, 1500), true);
  assert.equal(down(0, 79, 300), false);
  assert.equal(down(0, 120, 1501), false);
  assert.equal(down(70, 90, 300), true);
  assert.equal(down(100, 90, 300), false);
  assert.equal(down(0, 90, 300, 95), false);

  const { browser, sent } = standIn({ dashboards: ["/lovelace/0"] });
  const view = "http://ha:8123/lovelace/0";
  browser.navigated(view);
  browser.navigated("http://ha:8123/energy");
  await drag(browser, { x: 400, y: 60 }, { x: 440, y: 150 }, { moves: 6 });
  assert.deepEqual(sent.slice(-1), [`show ${view}`]);
});

test("a top-edge swipe on a dashboard view goes back one page; on the first page it reaches the page", async () => {
  const { browser, sent, opened } = standIn({ dashboards: ["/lovelace/0"] });
  browser.navigated("http://ha:8123/lovelace/0");
  browser.navigated("http://ha:8123/lovelace/lights");
  await drag(browser, { x: 400, y: 10 }, { x: 400, y: 160 });
  assert.deepEqual(sent, ["touchStart", "touchCancel", "show http://ha:8123/lovelace/0"]);
  assert.deepEqual(browser.history, ["http://ha:8123/lovelace/0"]);
  assert.deepEqual(opened, []);
  sent.length = 0;
  await drag(browser, { x: 400, y: 10 }, { x: 400, y: 160 });
  assert.deepEqual(sent, page(10));
});

test("the alarm shortcut is separate from the swipe list and returns to the previous dashboard", async () => {
  const { browser, sent } = standIn({ alarm_dashboard: "/security/alarm" });
  await browser.switchDashboard("next");
  assert.equal(await browser.queueAlarm(), true);
  assert.equal(browser.dashboard, "/security/alarm");
  assert.ok(sent.includes("show http://ha:8123/security/alarm"));
  browser.navigated("http://ha:8123/security/alarm?view=1");
  assert.equal(browser.returns.count, 0);
  assert.equal(await browser.queueAlarm(), true);
  assert.equal(await browser.queueBack(), true);
  assert.equal(browser.dashboard, THREE[1]);
  await browser.switchDashboard("next");
  assert.equal(browser.dashboard, THREE[2]);
  await browser.switchDashboard("next");
  assert.equal(browser.dashboard, THREE[0]);
});

test("one regular dashboard still allows swiping out of the alarm view", async () => {
  const { browser, opened } = standIn({ dashboards: ["/lovelace/0"], alarm_dashboard: "/security/alarm", inPage: false });
  assert.equal(await browser.queueAlarm(), true);
  assert.deepEqual(opened, ["http://ha:8123/security/alarm"]);
  browser.setState("ready");
  await drag(browser, { x: 600, y: 200 }, { x: 100, y: 200 });
  assert.equal(browser.dashboard, "/lovelace/0");
});

test("a rejected browser navigation does not acknowledge the alarm or retry it later", async () => {
  const { browser } = standIn({ alarm_dashboard: "/security/alarm", inPage: false });
  delete browser.navigate;
  browser.send = async (method) => method === "Page.navigate" ? { errorText: "ERR_FAILED" } : {};
  try {
    assert.equal(await browser.queueAlarm(), false);
    assert.equal(browser.state, "error");
    assert.equal(browser.dashboard, THREE[0]);
  } finally {
    browser.clearTimers();
  }
});

test("alarm needs a local path and follows the renderer origin and query", async () => {
  const { browser, sent } = standIn();
  assert.equal(await browser.queueAlarm(), false);
  assert.deepEqual(sent, []);
  for (const alarm_dashboard of [1, "//other/path", "https://other/path", "/bad path", "/x?token=1"]) {
    assert.equal(options({ alarm_dashboard }), undefined);
  }
  assert.equal(options({ alarm_dashboard: "/security/alarm", url_query: "kiosk" }).alarmUrl, "http://ha:8123/security/alarm?kiosk");
});

test("the monitor's back button waits for the touches before it", async () => {
  const { browser, sent } = standIn({ dashboards: ["/lovelace/0"] });
  browser.navigated("http://ha:8123/lovelace/0");
  browser.navigated("http://ha:8123/lovelace/lights");
  browser.touch(touchSteps({ type: "hold", x: 400, y: 300, ms: 30 }, browser.config));
  const went = browser.queueBack();
  assert.equal(await went, true);
  assert.deepEqual(sent, ["touchStart", "touchEnd", "show http://ha:8123/lovelace/0"]);
  assert.equal(await browser.queueBack(), false);
});
