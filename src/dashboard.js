// Where the page may be: configured dashboard views and selected HA panels.
// Anything else (about:blank, another site, another panel) is a page the
// display must not keep showing.

// The dashboard part of a path: "/lovelace/0" -> "/lovelace".
export function dashboardPrefix(path) {
  const first = path.split("/")[1] ?? "";
  return first ? `/${first}` : "";
}

export function isAuxiliaryPanel(path) {
  return ["/energy", "/history"].some((panel) => path === panel || path.startsWith(`${panel}/`));
}

// Origin and path of an address, without its query, for the log.
export function shortUrl(url) {
  try {
    const parsed = new URL(url);
    if (parsed.origin === "null") return `${parsed.protocol}${parsed.pathname.slice(0, 40)}`;
    return parsed.origin + parsed.pathname;
  } catch {
    return String(url).slice(0, 60);
  }
}

// null while the main frame shows an allowed page, otherwise where it
// is. Error pages and Home Assistant's sign-in are left to the page watch,
// which retries or reports them.
export function leftDashboard(url, config) {
  if (config.pageUrls.includes(url)) return null;
  let parsed;
  try {
    parsed = new URL(url);
  } catch {
    return String(url).slice(0, 60);
  }
  if (parsed.protocol === "chrome-error:") return null;
  const home = new URL(config.pageUrls[0]);
  if (parsed.origin !== home.origin || home.origin === "null") return shortUrl(url);
  if (parsed.pathname.startsWith("/auth/")) return null;
  if (config.alarmUrl) {
    const alarm = new URL(config.alarmUrl).pathname.replace(/\/+$/, "");
    if (alarm && (parsed.pathname === alarm || parsed.pathname.startsWith(`${alarm}/`))) return null;
  }
  if (isAuxiliaryPanel(parsed.pathname)) return null;
  for (const dashboard of config.dashboards) {
    const prefix = dashboardPrefix(dashboard);
    if (!prefix || parsed.pathname === prefix || parsed.pathname.startsWith(`${prefix}/`)) return null;
  }
  return shortUrl(url);
}
