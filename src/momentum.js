// A flick keeps the page scrolling after the finger lifts, slowing down like
// a phone's fling. Chromium's touch emulation stops a scroll dead at the
// touch end, so the renderer goes on scrolling the element the finger
// scrolled, frame by frame.

// The functions made into text run in the page, with its globals.
/* global document, getComputedStyle */

// The release speed is measured over the last part of the gesture.
export const VELOCITY_WINDOW_MS = 100;
// Shorter than this, the moves come too close together to measure a speed.
export const MIN_SPAN_MS = 10;
// Page pixels per millisecond: slower releases are no flick.
export const FLICK_MIN = 0.3;
export const FLICK_MAX = 8;
// The speed falls to 1/e in this time, like the flings of iOS and Android.
export const TIME_CONSTANT_MS = 325;
export const FRAME_MS = 16;
export const STOP_SPEED = 0.02;
export const MAX_MS = 3000;

// The finger's speed at the release, in page pixels per millisecond, from the
// samples { t, x, y } of the gesture, the release last. 0 when the finger
// rested before it lifted: then no move came within the window.
export function releaseVelocity(samples) {
  const end = samples.at(-1);
  if (!end || samples.length < 2) return { vx: 0, vy: 0 };
  let first = samples.length - 1;
  while (first > 0 && end.t - samples[first - 1].t <= VELOCITY_WINDOW_MS) first -= 1;
  if (first === samples.length - 1) return { vx: 0, vy: 0 };
  // Too short to measure: one sample earlier, if the window allows it.
  while (first > 0 && end.t - samples[first].t < MIN_SPAN_MS && end.t - samples[first - 1].t <= VELOCITY_WINDOW_MS * 2) first -= 1;
  const span = end.t - samples[first].t;
  if (span < MIN_SPAN_MS) return { vx: 0, vy: 0 };
  return { vx: (end.x - samples[first].x) / span, vy: (end.y - samples[first].y) / span };
}

// The scroll speed of a flick released with this finger speed, or 0: page
// pixels per millisecond the content moves up (positive) or down. Only
// vertical flicks scroll on.
export function flickSpeed({ vx, vy }) {
  if (Math.abs(vy) < FLICK_MIN || Math.abs(vy) < Math.abs(vx)) return 0;
  return -Math.sign(vy) * Math.min(Math.abs(vy), FLICK_MAX);
}

// How far a fling of speed v has scrolled after t milliseconds.
export function flingOffset(v, t) {
  return v * TIME_CONSTANT_MS * (1 - Math.exp(-t / TIME_CONSTANT_MS));
}

// Whether a fling of speed v is over after t milliseconds.
export function flingDone(v, t) {
  return t >= MAX_MS || Math.abs(v) * Math.exp(-t / TIME_CONSTANT_MS) < STOP_SPEED;
}

// Runs one fling: scroll(dy) moves the content by dy page pixels and answers
// whether it moved; at its end, done(reason) is called once. stop() ends it
// at once; a step already sent is not taken back.
export class Fling {
  constructor({ speed, scroll, done = () => {}, clock }) {
    this.speed = speed;
    this.scroll = scroll;
    this.done = done;
    this.clock = clock;
    this.startedAt = clock.now();
    this.applied = 0;
    this.timer = null;
    this.running = true;
    this.next();
  }

  next() {
    this.timer = this.clock.setTimeout(() => this.frame(), FRAME_MS);
  }

  async frame() {
    this.timer = null;
    if (!this.running) return;
    const t = this.clock.now() - this.startedAt;
    const step = Math.round(flingOffset(this.speed, t) - this.applied);
    if (step) {
      this.applied += step;
      let moved;
      try {
        moved = await this.scroll(step);
      } catch (error) {
        this.finish(`the page went away (${error.message})`);
        return;
      }
      if (!this.running) return;
      if (!moved) {
        this.finish("at the end of the scroll");
        return;
      }
    }
    if (flingDone(this.speed, t)) this.finish("slowed down");
    else this.next();
  }

  stop(reason) {
    if (this.running) this.finish(reason);
  }

  finish(reason) {
    this.running = false;
    if (this.timer) this.clock.clearTimeout(this.timer);
    this.timer = null;
    this.done(reason);
  }
}

// Runs in the page: the element that the content at x,y scrolls with and
// that can still scroll that way (down: content moves up), innermost first
// through the shadow roots; the document as the last one; or null.
function scrollerAt(x, y, down) {
  const room = (node) => (down ? node.scrollTop + node.clientHeight < node.scrollHeight - 1 : node.scrollTop > 0);
  let node = document.elementFromPoint(x, y);
  while (node && node.shadowRoot) {
    const inner = node.shadowRoot.elementFromPoint(x, y);
    if (!inner || inner === node) break;
    node = inner;
  }
  const root = document.scrollingElement;
  while (node && node !== root) {
    if (node.nodeType === 1 && node !== document.body && /auto|scroll|overlay/.test(getComputedStyle(node).overflowY) &&
      node.scrollHeight > node.clientHeight + 1 && room(node)) return node;
    if (node.assignedSlot) node = node.assignedSlot;
    else if (node.parentNode && node.parentNode.nodeType === 11) node = node.parentNode.host;
    else node = node.parentNode;
  }
  return root && room(root) ? root : null;
}

export function scrollerExpression(point, down) {
  return `(${scrollerAt})(${Number(point.x)}, ${Number(point.y)}, ${down === true})`;
}

// Called on the scroller: scrolls it by dy at once and answers whether it
// moved.
export const SCROLL_FUNCTION = "function (dy) { const before = this.scrollTop; this.scrollBy({ top: dy, behavior: \"instant\" }); return this.scrollTop !== before; }";
