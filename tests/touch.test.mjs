// Display touches in picture coordinates become browser touches on the page.

import assert from "node:assert/strict";
import test from "node:test";

import { parseOptions } from "../src/options.js";
import { toPage, touchSteps } from "../src/touch.js";

const options = (extra = {}) => parseOptions({ ha_url: "http://ha:8123", access_token: "t".repeat(40), ...extra }).config;
const config = options();

test("down, move and up add the cropped header to y", () => {
  assert.deepEqual(touchSteps({ type: "down", x: 100, y: 50 }, config), [{ type: "touchStart", x: 100, y: 106, wait: 0 }]);
  assert.deepEqual(touchSteps({ type: "move", x: 120, y: 40 }, config), [{ type: "touchMove", x: 120, y: 96, wait: 0 }]);
  assert.deepEqual(touchSteps({ type: "up", x: 120, y: 40 }, config), [{ type: "touchEnd", x: 120, y: 96, wait: 0 }]);
});

test("without a hidden header the coordinates stay, with a zoom they shrink", () => {
  assert.deepEqual(toPage(100, 50, options({ hide_header: false })), { x: 100, y: 50 });
  const zoomed = options({ zoom: 2, header_height: 56 });
  assert.equal(zoomed.cropTop, 112);
  assert.deepEqual(toPage(100, 50, zoomed), { x: 50, y: 81 });
});

test("points outside the picture are held at its edge", () => {
  assert.deepEqual(toPage(-20, -5, config), { x: 0, y: 56 });
  assert.deepEqual(toPage(5000, 900, config), { x: 799, y: 479 + 56 });
  assert.deepEqual(touchSteps({ type: "down", x: 799.6, y: 480 }, config)[0], { type: "touchStart", x: 799, y: 535, wait: 0 });
});

test("a tap is a short press, a hold a long one capped at 2 s", () => {
  assert.deepEqual(touchSteps({ type: "tap", x: 10, y: 20 }, config), [
    { type: "touchStart", x: 10, y: 76, wait: 0 },
    { type: "touchEnd", x: 10, y: 76, wait: 50 },
  ]);
  assert.equal(touchSteps({ type: "hold", x: 10, y: 20 }, config)[1].wait, 600);
  assert.equal(touchSteps({ type: "hold", x: 10, y: 20, ms: 900 }, config)[1].wait, 900);
  assert.equal(touchSteps({ type: "hold", x: 10, y: 20, ms: 60000 }, config)[1].wait, 2000);
  assert.equal(touchSteps({ type: "hold", x: 10, y: 20, ms: -5 }, config)[1].wait, 0);
});

test("a swipe moves the finger in steps from x1,y1 to x2,y2", () => {
  const steps = touchSteps({ type: "swipe", x1: 400, y1: 400, x2: 400, y2: 80 }, config);
  assert.equal(steps.length, 10);
  assert.deepEqual(steps[0], { type: "touchStart", x: 400, y: 456, wait: 0 });
  assert.deepEqual(steps[4], { type: "touchMove", x: 400, y: 400 - 160 + 56, wait: 20 });
  assert.deepEqual(steps.at(-2), { type: "touchMove", x: 400, y: 136, wait: 20 });
  assert.deepEqual(steps.at(-1), { type: "touchEnd", x: 400, y: 136, wait: 20 });
  assert.equal(touchSteps({ type: "swipe", x1: 1, y1: 1 }, config), null);
});

test("anything else is not a touch", () => {
  for (const body of [null, [], "down", {}, { type: "down" }, { type: "down", x: "1", y: 2 }, { type: "pinch", x: 1, y: 2 },
    { type: "down", x: Number.NaN, y: 2 }, { type: "down", x: 1, y: Infinity }]) {
    assert.equal(touchSteps(body, config), null, JSON.stringify(body));
  }
});
