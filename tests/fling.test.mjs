// A flick on the display keeps the dashboard scrolling after the finger
// lifts; taps, controls and navigation gestures do not, and a new touch, a
// back or a switch stops it at once.

import assert from "node:assert/strict";
import test from "node:test";

import { Browser } from "../src/browser.js";
import { createLog } from "../src/log.js";
import { parseOptions } from "../src/options.js";
import { touchSteps } from "../src/touch.js";
import { fakeClock } from "./support.mjs";

const THREE = ["/dashboard-door/display", "/lovelace/0", "/lovelace/1"];

// A browser whose page is a stand-in: the control check answers `control`,
// the page has a scroller, and every scroll step is recorded.
function standIn({ dashboards = THREE, control = null } = {}) {
  const lines = [];
  const clock = fakeClock();
  const browser = new Browser({
    config: parseOptions({ ha_url: "http://ha:8123", access_token: "t".repeat(40), dashboards, zoom: 1 }).config,
    log: createLog({ level: "debug", write: (line) => lines.push(line) }),
    executable: "/nonexistent",
    profileDir: "/var/tmp/renderer-fling-test-unused",
    clock,
  });
  const sent = [];
  const scrolls = [];
  browser.send = async (method, params) => {
    if (method === "Input.dispatchTouchEvent") sent.push(params.type);
    else if (method === "Runtime.evaluate") {
      if (params.expression.includes("scrollingElement")) return { result: { type: "object", objectId: "scroller" } };
      if (params.expression.includes("elementFromPoint")) return { result: { value: control } };
      if (params.expression.includes("location-changed")) {
        sent.push("show");
        return { result: { value: true } };
      }
    } else if (method === "Runtime.callFunctionOn") {
      scrolls.push(params.arguments[0].value);
      return { result: { value: true } };
    } else sent.push(method);
    return {};
  };
  browser.navigate = async (detail) => browser.setState("loading", detail);
  browser.setState("ready");
  return { browser, clock, sent, scrolls, lines };
}

const settle = async () => {
  for (let i = 0; i < 20; i++) await new Promise((resolve) => setImmediate(resolve));
};

// Raw touches as the display sends them: down, a move every 40 ms, up.
async function flick(browser, clock, from, to, { moves = 5, gap = 40, rest = 5 } = {}) {
  const send = (body) => browser.touch(touchSteps(body, browser.config));
  await send({ type: "down", ...from });
  for (let i = 1; i <= moves; i++) {
    await clock.advance(gap);
    await send({ type: "move", x: from.x + ((to.x - from.x) * i) / moves, y: from.y + ((to.y - from.y) * i) / moves });
  }
  await clock.advance(rest);
  await send({ type: "up", ...to });
  await settle();
}

const total = (scrolls) => scrolls.reduce((a, b) => a + b, 0);

for (const dashboards of [THREE, ["/lovelace/0"]]) {
  test(`a flick up keeps scrolling down the page and slows to a stop (${dashboards.length} dashboards)`, async () => {
    const { browser, clock, sent, scrolls } = standIn({ dashboards });
    // 300 px in 200 ms: 1.5 px/ms, the last 100 ms 120 px in 85 ms.
    await flick(browser, clock, { x: 400, y: 400 }, { x: 400, y: 100 });
    assert.deepEqual(sent, ["touchStart", ...Array(5).fill("touchMove"), "touchEnd"]);
    await clock.advance(5000);
    await settle();
    assert.ok(scrolls.length >= 40, `${scrolls.length} frames`);
    assert.ok(scrolls.every((dy) => dy > 0), "content moves up");
    assert.ok(scrolls[0] > scrolls.at(-1));
    // About speed times 325 ms.
    assert.ok(Math.abs(total(scrolls) - (120 / 85) * 325) < 20, `${total(scrolls)} px`);
    assert.equal(browser.fling, null);
    assert.ok(sent.includes("Runtime.releaseObjectGroup"));
  });
}

test("a flick down scrolls up; a slow drag and a finger that rested before lifting do not go on", async () => {
  const { browser, clock, scrolls } = standIn();
  await flick(browser, clock, { x: 400, y: 100 }, { x: 400, y: 400 });
  await clock.advance(5000);
  assert.ok(scrolls.length > 0 && scrolls.every((dy) => dy < 0));
  scrolls.length = 0;
  await flick(browser, clock, { x: 400, y: 400 }, { x: 400, y: 350 }, { moves: 5 });
  await flick(browser, clock, { x: 400, y: 400 }, { x: 400, y: 100 }, { rest: 150 });
  await clock.advance(5000);
  assert.deepEqual(scrolls, []);
});

test("a new touch stops the fling at once, even while it still waits for the page", async () => {
  const { browser, clock, scrolls, lines } = standIn();
  await flick(browser, clock, { x: 400, y: 400 }, { x: 400, y: 100 });
  await clock.advance(100);
  await settle();
  const before = scrolls.length;
  assert.ok(before >= 3);
  const next = browser.touch(touchSteps({ type: "down", x: 400, y: 300 }, browser.config));
  assert.equal(browser.fling, null, "stopped before the touch is given to the page");
  await next;
  await clock.advance(3000);
  assert.equal(scrolls.length, before);
  assert.match(lines.join(""), /flick ended: a new touch/);
});

test("taps, holds and swipe requests do not fling", async () => {
  const { browser, clock, scrolls } = standIn();
  await browser.touch(touchSteps({ type: "tap", x: 400, y: 300 }, browser.config));
  await browser.touch(touchSteps({ type: "hold", x: 400, y: 300, ms: 10 }, browser.config));
  await browser.touch(touchSteps({ type: "swipe", x1: 400, y1: 400, x2: 400, y2: 80 }, browser.config));
  await settle();
  await clock.advance(3000);
  assert.deepEqual(scrolls, []);
});

for (const control of ["ha-control-slider", "ha-more-info-dialog (dialog)", "input range"]) {
  test(`a flick that starts on ${control} does not go on`, async () => {
    const { browser, clock, sent, scrolls, lines } = standIn({ control });
    await flick(browser, clock, { x: 400, y: 400 }, { x: 400, y: 100 });
    await clock.advance(3000);
    assert.deepEqual(scrolls, []);
    assert.equal(sent.at(-1), "touchEnd");
    assert.match(lines.join(""), new RegExp(`flick on ${control.replace(/[()]/g, "\\$&")}: no momentum`));
  });
}

test("a fast sideways swipe between dashboards and the top-edge swipe back do not fling", async () => {
  const { browser, clock, scrolls, sent } = standIn();
  await flick(browser, clock, { x: 700, y: 300 }, { x: 100, y: 300 });
  assert.equal(browser.current, 1);
  browser.navigated("http://ha:8123/lovelace/0");
  browser.navigated("http://ha:8123/energy");
  sent.length = 0;
  await flick(browser, clock, { x: 400, y: 10 }, { x: 400, y: 300 });
  assert.deepEqual(sent.slice(0, 3), ["touchStart", "touchCancel", "show"]);
  await clock.advance(3000);
  assert.deepEqual(scrolls, []);
});

for (const [name, act] of [
  ["the back button", (browser) => browser.queueBack()],
  ["a dashboard switch", (browser) => browser.switchDashboard("next")],
  ["a navigation", (browser) => browser.navigated("http://ha:8123/lovelace/lights")],
  ["a browser state change", (browser) => browser.setState("loading", "test")],
]) {
  test(`${name} stops a running fling`, async () => {
    const { browser, clock, scrolls } = standIn();
    browser.navigated("http://ha:8123/dashboard-door/display");
    browser.navigated("http://ha:8123/dashboard-door/lights");
    await flick(browser, clock, { x: 400, y: 400 }, { x: 400, y: 100 });
    await clock.advance(50);
    await settle();
    const before = scrolls.length;
    assert.ok(before >= 1);
    await act(browser);
    await clock.advance(3000);
    await settle();
    assert.equal(scrolls.length, before);
    assert.equal(browser.fling, null);
  });
}
