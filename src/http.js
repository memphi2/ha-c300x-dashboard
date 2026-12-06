// HTTP serves the picture and health only. Touch requires the authenticated TLS listener.

const STILL_ROUTES = { "/still": null, "/still.png": "png", "/still.jpg": "jpeg", "/still.jpeg": "jpeg" };
const TYPES = { png: "image/png", jpeg: "image/jpeg" };

function answer(res, status, body = "", type = "text/plain; charset=utf-8") {
  res.writeHead(status, { "Content-Type": type, "Content-Length": Buffer.byteLength(body), "Cache-Control": "no-store" });
  res.end(body);
}

export function createHandler({ config, still, health, log }) {
  return (req, res) => {
    const path = (req.url || "/").split("?")[0];

    if (path in STILL_ROUTES) {
      if (req.method !== "GET" && req.method !== "HEAD") return answer(res, 405);
      const format = STILL_ROUTES[path] ?? config.still_format;
      still(format).then(
        (image) => {
          res.writeHead(200, { "Content-Type": TYPES[format], "Content-Length": image.length, "Cache-Control": "no-store" });
          res.end(req.method === "HEAD" ? undefined : image);
        },
        (error) => {
          log.warning("Still", `no picture (${error.message})`);
          answer(res, 503, "no picture yet\n");
        },
      );
      return undefined;
    }

    if (path === "/health") {
      if (req.method !== "GET" && req.method !== "HEAD") return answer(res, 405);
      const state = health();
      return answer(res, state.ok ? 200 : 503, `${JSON.stringify(state)}\n`, "application/json");
    }

    return answer(res, 404);
  };
}
