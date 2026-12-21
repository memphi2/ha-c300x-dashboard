// The browser stays on the dashboard: no history navigation by gesture, and
// a page that leaves the dashboard is opened again.

import assert from "node:assert/strict";
import test from "node:test";

import { Browser, chromiumArgs } from "../src/browser.js";
import { dashboardPrefix, leftDashboard, shortUrl } from "../src/dashboard.js";
import { createLog } from "../src/log.js";
import { pageAddress, parseOptions } from "../src/options.js";

test("a separate alarm dashboard accepts its default view without widening the origin or path", () => {
  const config = { dashboards: ["/dashboard-home/main"], pageUrls: ["http://ha/dashboard-home/main"], alarmUrl: "http://ha/lovelace/" };
  assert.equal(leftDashboard("http://ha/lovelace/0?kiosk", config), null);
  assert.ok(leftDashboard("http://ha/lovelace-other/0", config));
  assert.ok(leftDashboard("http://elsewhere/lovelace/0", config));
  config.alarmUrl = "http://ha/lovelace/alarm";
  assert.ok(leftDashboard("http://ha/lovelace/other", config));
});

const options = (extra = {}) => parseOptions({ ha_url: "http://ha:8123", access_token: "t".repeat(40), ...extra }).config;

test("Chromium gets no history navigation by overscroll", () => {
  const args = chromiumArgs(options(), { profileDir: "/var/tmp/p", noSandbox: false });
  const features = args.filter((arg) => arg.startsWith("--disable-features="));
  assert.equal(features.length, 1, "one list: a second --disable-features would replace the first");
  assert.ok(features[0].slice("--disable-features=".length).split(",").includes("OverscrollHistoryNavigation"));
});

test("Chromium keeps certificate validation enabled for HTTPS dashboards", () => {
  const args = chromiumArgs(options({ ha_url: "https://ha.example.test" }), { profileDir: "/var/tmp/p", noSandbox: false });
  assert.ok(!args.some((arg) => arg.startsWith("--ignore-certificate-errors")));
});

test("the dashboard is its first path part with every view below it", () => {
  assert.equal(dashboardPrefix("/lovelace/0"), "/lovelace");
  assert.equal(dashboardPrefix("/dashboard-door/display"), "/dashboard-door");
  assert.equal(dashboardPrefix("/"), "");
});

test("views of the dashboard, sign-in and error pages are not leaving it", () => {
  const config = options({ dashboards: ["/dashboard-door/display"], url_query: "kiosk" });
  for (const url of [
    config.pageUrls[0],
    "http://ha:8123/dashboard-door/display",
    "http://ha:8123/dashboard-door/1?kiosk",
    "http://ha:8123/dashboard-door",
    "http://ha:8123/dashboard-door/display#x",
    "http://ha:8123/auth/authorize?response_type=code",
    "chrome-error://chromewebdata/",
  ]) {
    assert.equal(leftDashboard(url, config), null, url);
  }
});

test("about:blank, another site and another panel are leaving the dashboard", () => {
  const config = options({ dashboards: ["/dashboard-door/display"] });
  assert.equal(leftDashboard("about:blank", config), "about:blank");
  assert.equal(leftDashboard("https://example.org/x?secret=1", config), "https://example.org/x");
  assert.equal(leftDashboard("http://ha:8124/dashboard-door/display", config), "http://ha:8124/dashboard-door/display");
  assert.equal(leftDashboard("http://ha:8123/config/integrations", config), "http://ha:8123/config/integrations");
  assert.equal(leftDashboard("http://ha:8123/dashboard-doors/display", config), "http://ha:8123/dashboard-doors/display");
  assert.equal(leftDashboard("http://ha:8123/lovelace/0", config), "http://ha:8123/lovelace/0");
});

test("with several dashboards, each of them and its views are not leaving; anything else is", () => {
  const config = options({ dashboards: ["/dashboard-door/display", "/lovelace/0", "/dashboard-garden/1"], url_query: "kiosk" });
  for (const url of [
    ...config.pageUrls,
    "http://ha:8123/dashboard-door/2",
    "http://ha:8123/lovelace/energy?kiosk",
    "http://ha:8123/lovelace",
    "http://ha:8123/dashboard-garden/0",
  ]) {
    assert.equal(leftDashboard(url, config), null, url);
  }
  for (const url of [
    "http://ha:8123/dashboard-other/0",
    "http://ha:8123/config/integrations",
    "http://ha:8124/lovelace/0",
    "about:blank",
  ]) {
    assert.equal(leftDashboard(url, config), shortUrl(url), url);
  }
  // The path / leaves every path of the origin to the page, as before.
  const root = options({ dashboards: ["/lovelace/0", "/"] });
  assert.equal(leftDashboard("http://ha:8123/config/integrations", root), null);
  assert.equal(leftDashboard("https://example.org/", root), "https://example.org/");
});

test("the dashboard on the sign-in proxy's address is checked against that address", () => {
  const base = options();
  const config = { ...base, ...pageAddress(base, "http://127.0.0.1:40000") };
  assert.equal(leftDashboard("http://127.0.0.1:40000/lovelace/2", config), null);
  assert.equal(leftDashboard("http://127.0.0.1:40000/energy?period=day", config), null);
  assert.equal(leftDashboard("http://127.0.0.1:40000/history?entity_id=sensor.power", config), null);
  assert.equal(leftDashboard("http://ha:8123/lovelace/0", config), "http://ha:8123/lovelace/0");
  assert.equal(leftDashboard("http://ha:8123/energy", config), "http://ha:8123/energy");
  assert.equal(leftDashboard("http://ha:8123/history", config), "http://ha:8123/history");
});

function standIn(extra = {}) {
  const lines = [];
  const browser = new Browser({
    config: options(extra),
    log: createLog({ level: "debug", write: (line) => lines.push(line) }),
    executable: "/nonexistent",
    profileDir: "/var/tmp/renderer-browser-test-unused",
  });
  const navigations = [];
  const retries = [];
  browser.navigate = (detail) => {
    navigations.push(detail);
    browser.setState("loading", detail);
  };
  browser.retryLater = (reason) => {
    retries.push(reason);
    browser.setState("error", reason);
  };
  return { browser, lines, navigations, retries };
}

test("a shown dashboard that is left is opened again and counted", () => {
  const { browser, lines, navigations } = standIn();
  browser.setState("ready");
  browser.navigated("http://ha:8123/lovelace/1");
  assert.deepEqual(navigations, []);
  browser.navigated("about:blank");
  assert.deepEqual(navigations, ["left the dashboard for about:blank"]);
  assert.equal(browser.state, "loading");
  assert.deepEqual(browser.returns, { count: 1, last: "about:blank" });
  assert.match(lines.join(""), /WARNING Browser: the page left the dashboard for about:blank/);
});

test("opening the Home Assistant Energy or History panel does not reload the dashboard", () => {
  const { browser, navigations, retries } = standIn();
  browser.setState("ready");
  browser.navigated("http://ha:8123/energy");
  browser.navigated("http://ha:8123/energy/electricity");
  browser.navigated("http://ha:8123/history?entity_id=sensor.power");
  assert.deepEqual(navigations, []);
  assert.deepEqual(retries, []);
  assert.equal(browser.returns.count, 0);
  assert.equal(browser.state, "ready");
  browser.navigated("http://ha:8123/history-other");
  assert.equal(navigations.length, 1);
});

test("while the dashboard loads, navigations are left to the page watch", () => {
  const { browser, navigations } = standIn();
  for (const state of ["starting", "loading", "login", "error"]) {
    browser.setState(state);
    browser.navigated("about:blank");
  }
  assert.deepEqual(navigations, []);
  assert.equal(browser.returns.count, 0);
});

test("a page that keeps leaving is opened again with the growing retry wait", () => {
  const { browser, navigations, retries } = standIn();
  browser.setState("ready");
  browser.navigated("about:blank");
  browser.setState("ready");
  browser.navigated("https://example.org/");
  assert.equal(navigations.length, 1);
  assert.deepEqual(retries, ["the page keeps leaving the dashboard (https://example.org/)"]);
  assert.equal(browser.returns.count, 2);
});

test("the first dashboard is opened at the start and again after the page left the dashboards", async () => {
  const config = options({ dashboards: ["/dashboard-door/display", "/lovelace/0"] });
  const browser = new Browser({
    config,
    log: createLog({ level: "error", write: () => {} }),
    executable: "/nonexistent",
    profileDir: "/var/tmp/renderer-browser-test-unused",
  });
  const opened = [];
  browser.send = async (method, params) => {
    if (method === "Page.navigate") opened.push(params.url);
    return {};
  };
  browser.later = () => {};
  assert.equal(browser.current, 0);
  assert.equal(browser.dashboard, "/dashboard-door/display");
  await browser.navigate();
  browser.current = 1;
  browser.setState("ready");
  browser.navigated("http://ha:8123/dashboard-door/display");
  assert.deepEqual(opened, ["http://ha:8123/dashboard-door/display"]);
  browser.navigated("about:blank");
  await Promise.resolve();
  assert.deepEqual(opened, ["http://ha:8123/dashboard-door/display", "http://ha:8123/lovelace/0"]);
});

// The way back: the allowed pages shown since the dashboard was opened.
function historyStandIn(extra = {}, { inPage = true, echo = true } = {}) {
  const standin = standIn(extra);
  const { browser } = standin;
  const shown = [];
  const opened = [];
  browser.showInPage = async (url) => {
    shown.push(url);
    // The frontend reports the address before the evaluation returns.
    if (inPage && echo) browser.navigated(url);
    return inPage;
  };
  browser.navigate = async (detail, { url = browser.pageUrl, history = [] } = {}) => {
    opened.push(url);
    browser.history = history;
    browser.setState("loading", detail);
  };
  return { ...standin, shown, opened };
}

test("each allowed page is added once; the same page or a redirect below it replaces it", () => {
  const { browser } = historyStandIn();
  browser.navigated("http://ha:8123/lovelace");
  browser.navigated("http://ha:8123/lovelace/0");
  assert.deepEqual(browser.history, ["http://ha:8123/lovelace/0"]);
  browser.navigated("http://ha:8123/lovelace/lights");
  browser.navigated("http://ha:8123/history?entity_id=sensor.a");
  browser.navigated("http://ha:8123/history?entity_id=sensor.a&start_date=2026-12-10");
  browser.navigated("http://ha:8123/lovelace/lights");
  assert.deepEqual(browser.history, [
    "http://ha:8123/lovelace/0",
    "http://ha:8123/lovelace/lights",
    "http://ha:8123/history?entity_id=sensor.a&start_date=2026-12-10",
    "http://ha:8123/lovelace/lights",
  ]);
});

test("sign-in, error and outside pages are not added, and the way back holds 20 pages", () => {
  const { browser } = historyStandIn();
  browser.setState("loading");
  browser.navigated("http://ha:8123/lovelace/0");
  browser.navigated("http://ha:8123/auth/authorize?client_id=x");
  browser.navigated("chrome-error://chromewebdata/");
  browser.navigated("about:blank");
  browser.navigated("https://example.org/lovelace/1");
  assert.deepEqual(browser.history, ["http://ha:8123/lovelace/0"]);
  for (let i = 1; i <= 25; i++) browser.navigated(`http://ha:8123/lovelace/${i}`);
  assert.equal(browser.history.length, 20);
  assert.equal(browser.history[0], "http://ha:8123/lovelace/6");
  assert.equal(browser.history.at(-1), "http://ha:8123/lovelace/25");
});

test("back shows the page before in the page, once per press, until there is none", async () => {
  const { browser, shown, opened } = historyStandIn({ dashboards: ["/lovelace/0", "/dashboard-door/0"] });
  browser.setState("ready");
  assert.equal(await browser.back(), false);
  browser.navigated("http://ha:8123/lovelace/0");
  assert.equal(await browser.back(), false);
  browser.navigated("http://ha:8123/lovelace/lights");
  browser.navigated("http://ha:8123/energy");
  browser.setState("loading");
  assert.equal(await browser.back(), false);
  browser.setState("ready");
  assert.equal(await browser.back(), true);
  assert.deepEqual(browser.history, ["http://ha:8123/lovelace/0", "http://ha:8123/lovelace/lights"]);
  assert.equal(await browser.back(), true);
  assert.deepEqual(browser.history, ["http://ha:8123/lovelace/0"]);
  assert.equal(await browser.back(), false);
  assert.deepEqual(shown, ["http://ha:8123/lovelace/lights", "http://ha:8123/lovelace/0"]);
  assert.deepEqual(opened, []);
});

test("outside Home Assistant's frontend back opens the page before, keeping the way back", async () => {
  const { browser, shown, opened } = historyStandIn({}, { inPage: false });
  browser.setState("ready");
  for (const view of ["0", "a", "b"]) browser.navigated(`http://ha:8123/lovelace/${view}`);
  assert.equal(await browser.back(), true);
  assert.deepEqual(shown, ["http://ha:8123/lovelace/a"]);
  assert.deepEqual(opened, ["http://ha:8123/lovelace/a"]);
  browser.navigated("http://ha:8123/lovelace/a");
  assert.deepEqual(browser.history, ["http://ha:8123/lovelace/0", "http://ha:8123/lovelace/a"]);
});

test("a sideways switch and a new load of the dashboard start the way back again", async () => {
  const { browser } = historyStandIn({ dashboards: ["/lovelace/0", "/dashboard-door/0"] });
  browser.setState("ready");
  browser.navigated("http://ha:8123/lovelace/0");
  browser.navigated("http://ha:8123/lovelace/lights");
  await browser.switchDashboard("next");
  assert.deepEqual(browser.history, ["http://ha:8123/dashboard-door/0"]);
  assert.equal(await browser.back(), false);

  const loaded = new Browser({
    config: options(),
    log: createLog({ level: "error", write: () => {} }),
    executable: "/nonexistent",
    profileDir: "/var/tmp/renderer-browser-test-unused",
  });
  loaded.send = async () => ({});
  loaded.later = () => {};
  loaded.navigated("http://ha:8123/lovelace/0");
  loaded.navigated("http://ha:8123/energy");
  await loaded.navigate();
  loaded.navigated("http://ha:8123/lovelace/0");
  assert.deepEqual(loaded.history, ["http://ha:8123/lovelace/0"]);
});
