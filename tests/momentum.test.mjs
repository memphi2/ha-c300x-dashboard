// The fling after a flick: release speed, threshold and the slowing scroll.

import assert from "node:assert/strict";
import test from "node:test";

import {
  FLICK_MAX, FLICK_MIN, Fling, flickSpeed, flingDone, flingOffset, FRAME_MS, MAX_MS, releaseVelocity,
  STOP_SPEED, TIME_CONSTANT_MS, VELOCITY_WINDOW_MS,
} from "../src/momentum.js";
import { fakeClock } from "./support.mjs";

// The display's moves: one every 40 ms, dy page pixels each.
const station = (dy, { moves = 5, gap = 40, lift = 5, x = 400, y = 400 } = {}) => {
  const samples = [{ t: 0, x, y }];
  for (let i = 1; i <= moves; i++) samples.push({ t: i * gap, x, y: y + dy * i });
  samples.push({ t: moves * gap + lift, x, y: y + dy * moves });
  return samples;
};

test("the constants: 100 ms window, 0.3 px/ms to flick, 325 ms time constant, 16 ms frames, 3 s at most", () => {
  assert.deepEqual([VELOCITY_WINDOW_MS, FLICK_MIN, FLICK_MAX, TIME_CONSTANT_MS, FRAME_MS, STOP_SPEED, MAX_MS], [100, 0.3, 8, 325, 16, 0.02, 3000]);
});

test("the release speed comes from the last 100 ms of station moves", () => {
  // Moves at 120, 160 and 200 ms and the lift at 205 ms are in the window.
  const { vx, vy } = releaseVelocity(station(-60));
  assert.equal(vx, 0);
  assert.ok(Math.abs(vy - -120 / 85) < 1e-9, `${vy}`);
  // Earlier, slower moves do not count.
  const samples = [{ t: 0, x: 0, y: 1000 }, { t: 400, x: 0, y: 990 }, { t: 440, x: 0, y: 930 }, { t: 480, x: 0, y: 870 }, { t: 482, x: 0, y: 870 }];
  assert.ok(Math.abs(releaseVelocity(samples).vy - -120 / 82) < 1e-9);
});

test("a finger that rested before it lifted, a tap and moves too close together have no speed", () => {
  assert.deepEqual(releaseVelocity(station(-60, { lift: 150 })), { vx: 0, vy: 0 });
  assert.deepEqual(releaseVelocity([{ t: 0, x: 1, y: 1 }]), { vx: 0, vy: 0 });
  assert.deepEqual(releaseVelocity([{ t: 0, x: 1, y: 1 }, { t: 50, x: 1, y: 1 }]), { vx: 0, vy: 0 });
  assert.deepEqual(releaseVelocity(station(-60, { gap: 0, lift: 0 })), { vx: 0, vy: 0 });
  // Only a move 3 ms before the lift in the window: one sample earlier gives
  // the span.
  const close = [{ t: 0, x: 0, y: 600 }, { t: 120, x: 0, y: 500 }, { t: 225, x: 0, y: 390 }, { t: 228, x: 0, y: 385 }];
  assert.ok(Math.abs(releaseVelocity(close).vy - -115 / 108) < 1e-9);
});

test("only clearly vertical releases above the threshold flick; the content moves against the finger", () => {
  assert.equal(flickSpeed({ vx: 0, vy: -FLICK_MIN + 0.01 }), 0);
  assert.equal(flickSpeed({ vx: 0, vy: -1.5 }), 1.5);
  assert.equal(flickSpeed({ vx: 0.2, vy: 1.5 }), -1.5);
  assert.equal(flickSpeed({ vx: 2, vy: 1.5 }), 0);
  assert.equal(flickSpeed({ vx: 0, vy: -20 }), FLICK_MAX);
});

test("the fling slows down exponentially and ends when slow or after 3 s", () => {
  assert.equal(flingOffset(2, 0), 0);
  assert.ok(Math.abs(flingOffset(2, TIME_CONSTANT_MS) - 2 * TIME_CONSTANT_MS * (1 - 1 / Math.E)) < 1e-9);
  assert.ok(flingOffset(2, 10000) < 2 * TIME_CONSTANT_MS);
  assert.equal(flingDone(2, 0), false);
  assert.equal(flingDone(2, TIME_CONSTANT_MS * Math.log(2 / STOP_SPEED) - 1), false);
  assert.equal(flingDone(2, TIME_CONSTANT_MS * Math.log(2 / STOP_SPEED) + 1), true);
  assert.equal(flingDone(1000, MAX_MS), true);
});

test("a fling scrolls frame by frame with shrinking steps, about speed times time constant in all", async () => {
  const clock = fakeClock();
  const steps = [];
  const ends = [];
  new Fling({ speed: -2, clock, scroll: async (dy) => steps.push(dy) > 0, done: (reason) => ends.push(reason) });
  await clock.advance(5000);
  const total = steps.reduce((a, b) => a + b, 0);
  assert.ok(steps.every((dy) => dy < 0));
  assert.ok(Math.abs(steps[0]) >= Math.abs(steps.at(-1)) + 20);
  assert.ok(Math.abs(total - -2 * TIME_CONSTANT_MS) < 0.02 * TIME_CONSTANT_MS, `${total}`);
  assert.ok(steps.length >= 60 && steps.length <= 100, `${steps.length} frames`);
  assert.deepEqual(ends, ["slowed down"]);
  assert.equal(clock.pending(), 0);
});

test("a fling ends at the end of the scroll, when the page goes away and at once on stop", async () => {
  const clock = fakeClock();
  const ends = [];
  let moves = 3;
  new Fling({ speed: 2, clock, scroll: async () => moves-- > 0, done: (reason) => ends.push(reason) });
  await clock.advance(1000);
  assert.deepEqual(ends, ["at the end of the scroll"]);

  new Fling({ speed: 2, clock, scroll: async () => { throw new Error("gone"); }, done: (reason) => ends.push(reason) });
  await clock.advance(100);
  assert.deepEqual(ends.slice(1), ["the page went away (gone)"]);

  const steps = [];
  const fling = new Fling({ speed: 2, clock, scroll: async (dy) => steps.push(dy) > 0, done: (reason) => ends.push(reason) });
  await clock.advance(50);
  const sent = steps.length;
  fling.stop("a new touch");
  fling.stop("again");
  await clock.advance(1000);
  assert.equal(steps.length, sent);
  assert.deepEqual(ends.slice(2), ["a new touch"]);
  assert.equal(clock.pending(), 0);
});
