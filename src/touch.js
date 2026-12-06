// Turns a touch request of the display into browser touch events.
// The display sends picture coordinates; the page has the cropped header
// above the picture and may be zoomed.

const EVENT = { down: "touchStart", move: "touchMove", up: "touchEnd" };
const HOLD_DEFAULT_MS = 600;
const HOLD_MAX_MS = 2000;
const SWIPE_STEPS = 8;
const SWIPE_STEP_MS = 20;

function number(value) {
  return typeof value === "number" && Number.isFinite(value) ? value : null;
}

export function toPage(x, y, config) {
  const px = Math.min(Math.max(x, 0), config.width - 1);
  const py = Math.min(Math.max(y, 0), config.height - 1);
  return { x: px / config.zoom, y: (py + config.cropTop) / config.zoom };
}

// Returns the events to send, each with the wait before it, or null for a
// request that is not a touch.
export function touchSteps(body, config) {
  if (body === null || typeof body !== "object" || Array.isArray(body) || typeof body.type !== "string") return null;
  const x = number(body.x ?? body.x1);
  const y = number(body.y ?? body.y1);
  if (x === null || y === null) return null;
  const at = toPage(x, y, config);

  if (Object.hasOwn(EVENT, body.type)) return [{ type: EVENT[body.type], ...at, wait: 0 }];
  if (body.type === "tap") {
    return [
      { type: "touchStart", ...at, wait: 0 },
      { type: "touchEnd", ...at, wait: 50 },
    ];
  }
  if (body.type === "hold") {
    const ms = Math.min(Math.max(number(body.ms) ?? HOLD_DEFAULT_MS, 0), HOLD_MAX_MS);
    return [
      { type: "touchStart", ...at, wait: 0 },
      { type: "touchEnd", ...at, wait: ms },
    ];
  }
  if (body.type === "swipe") {
    const x2 = number(body.x2);
    const y2 = number(body.y2);
    if (x2 === null || y2 === null) return null;
    const steps = [{ type: "touchStart", ...at, wait: 0 }];
    for (let i = 1; i <= SWIPE_STEPS; i++) {
      const point = toPage(x + ((x2 - x) * i) / SWIPE_STEPS, y + ((y2 - y) * i) / SWIPE_STEPS, config);
      steps.push({ type: "touchMove", ...point, wait: SWIPE_STEP_MS });
    }
    steps.push({ type: "touchEnd", ...toPage(x2, y2, config), wait: SWIPE_STEP_MS });
    return steps;
  }
  return null;
}
