// With more than one dashboard a sideways swipe on the display shows the next
// or the previous one. The renderer follows each gesture and decides early
// whether it goes to the page (tap, hold, vertical scroll, a sideways drag on
// a slider) or is a swipe, which the page then does not get.

// The functions made into text run in the page, with its globals.
/* global document, getComputedStyle, history, location, window */

// In picture pixels of the display.
export const DECIDE_PX = 12;
export const SWIPE_MIN_PX = 120;
export const SWIPE_MAX_MS = 1000;
// The swipe back from a panel: it starts in the top band of the picture, a
// finger's width rather than the screen's edge, and goes more down than
// sideways. It may be shorter and slower than a sideways swipe.
export const TOP_EDGE_PX = 72;
export const BACK_MIN_PX = 80;
export const BACK_MAX_MS = 1500;

export function atTopEdge(point, { zoom, cropTop }) {
  return point.y * zoom - cropTop < TOP_EDGE_PX;
}

export function headingDown(start, point, zoom) {
  const dy = point.y - start.y;
  return dy * zoom >= DECIDE_PX && dy >= Math.abs(point.x - start.x);
}

export function isDownSwipe({ start, end, maxDx, ms }, zoom) {
  const dy = end.y - start.y;
  return ms >= 0 && ms <= BACK_MAX_MS && dy * zoom >= BACK_MIN_PX &&
    dy >= Math.max(Math.abs(end.x - start.x), maxDx);
}

// Which way a finger went from start to point (page points; zoom turns them
// into picture pixels): null while it is still within a tap's jitter,
// "sideways" when it went clearly sideways, otherwise "other".
export function heading(start, point, zoom = 1) {
  const dx = Math.abs(point.x - start.x) * zoom;
  const dy = Math.abs(point.y - start.y) * zoom;
  if (Math.max(dx, dy) < DECIDE_PX) return null;
  return dx >= 2 * dy ? "sideways" : "other";
}

// "next" (finger from right to left), "previous" (left to right) or null.
// start and end are page points; maxDy is the largest vertical distance from
// the start on the way, in page pixels; ms the length of the gesture.
export function classifySwipe({ start, end, maxDy = 0, ms }, zoom = 1) {
  if (!(ms >= 0 && ms <= SWIPE_MAX_MS)) return null;
  const dx = (end.x - start.x) * zoom;
  const dy = Math.max(Math.abs(end.y - start.y), maxDy) * zoom;
  if (Math.abs(dx) < SWIPE_MIN_PX || dy > Math.abs(dx) / 2) return null;
  return dx < 0 ? "next" : "previous";
}

// The index shown after a swipe, with wrap-around at both ends.
export function nextIndex(current, direction, count) {
  return (current + (direction === "next" ? 1 : -1) + count) % count;
}

// Runs in the page (made into text): what of the elements under the start
// point, innermost first, handles a sideways drag itself, or null. Each
// element is { tag, type, role, scrollsX, touchAction }.
export function sidewaysControl(chain) {
  const tags = [
    "ha-control-slider", "ha-control-switch", "ha-control-circular-slider", "ha-hs-color-picker",
    "ha-slider", "md-slider", "mwc-slider", "paper-slider",
  ];
  for (const element of chain) {
    if (tags.includes(element.tag)) return element.tag;
    if (element.tag === "input" && element.type === "range") return "input range";
    if (element.role === "slider" || element.role === "scrollbar") return `${element.tag} (${element.role})`;
    if (element.tag === "dialog" || element.tag.endsWith("-dialog") || element.role === "dialog" || element.role === "alertdialog") return `${element.tag} (dialog)`;
    // A document a little wider than the display must not stop the swipes.
    if (element.scrollsX && element.tag !== "html" && element.tag !== "body") return `${element.tag} (scrolls sideways)`;
    const action = element.touchAction || "auto";
    if (!/auto|manipulation|pan-x|pan-left|pan-right/.test(action)) return `${element.tag} (touch-action ${action})`;
  }
  return null;
}

// Runs in the page: the elements at x,y through the shadow roots, from the
// innermost one outwards, given to decide().
function controlAtPoint(x, y, decide) {
  let element = document.elementFromPoint(x, y);
  while (element && element.shadowRoot) {
    const inner = element.shadowRoot.elementFromPoint(x, y);
    if (!inner || inner === element) break;
    element = inner;
  }
  const chain = [];
  let node = element;
  while (node && chain.length < 100) {
    if (node.nodeType === 1) {
      const style = getComputedStyle(node);
      chain.push({
        tag: node.localName,
        type: node.getAttribute("type"),
        role: node.getAttribute("role"),
        scrollsX: /auto|scroll/.test(style.overflowX) && node.scrollWidth > node.clientWidth + 1,
        touchAction: style.touchAction,
      });
    }
    if (node.assignedSlot) node = node.assignedSlot;
    else if (node.parentNode && node.parentNode.nodeType === 11) node = node.parentNode.host;
    else node = node.parentNode;
  }
  return decide(chain);
}

export function controlExpression(point) {
  return `(${controlAtPoint})(${Number(point.x)}, ${Number(point.y)}, ${sidewaysControl})`;
}

// Runs in the page: shows url the way the frontend navigates between its
// panels (replace the address, announce it), so the page is not loaded again
// and the history does not grow. false where that cannot work: not Home
// Assistant's frontend, not connected, or another origin.
function showInPage(url) {
  const ha = document.querySelector("home-assistant");
  if (!ha || !ha.hass || !ha.hass.connected) return false;
  const target = new URL(url);
  if (target.origin !== location.origin) return false;
  history.replaceState(null, "", target.pathname + target.search + target.hash);
  const event = new Event("location-changed", { bubbles: true, composed: true });
  event.detail = { replace: true };
  window.dispatchEvent(event);
  return true;
}

export function showExpression(url) {
  return `(${showInPage})(${JSON.stringify(url)})`;
}
