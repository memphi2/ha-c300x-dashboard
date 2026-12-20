import https from "node:https";
import { constants } from "node:crypto";
import { touchSteps } from "./touch.js";

const TOUCH_BODY_LIMIT = 1024;

function deliver(req, res, { config, touch, back, alarm, log }) {
  const chunks = [];
  let size = 0;
  req.on("data", (chunk) => {
    size += chunk.length;
    if (size <= TOUCH_BODY_LIMIT) chunks.push(chunk);
  });
  req.on("end", () => {
    if (size > TOUCH_BODY_LIMIT) return res.writeHead(413).end();
    let body;
    try {
      body = JSON.parse(Buffer.concat(chunks).toString("utf8"));
    } catch {
      return res.writeHead(400).end();
    }
    if (body?.type === "pair_check") { res.writeHead(204).end(); return; }
    // The monitor's back button: it leaves the dashboard itself on 409.
    if (body?.type === "back" || body?.type === "alarm") {
      const navigate = body.type === "alarm" ? alarm : back;
      navigate().then((went) => {
        log.debug("Touch", `${body.type}: ${went ? "opened" : "not available"}`);
        if (went) res.writeHead(204).end();
        else res.writeHead(409, { "Content-Length": 0 }).end();
      });
      return;
    }
    const steps = touchSteps(body, config);
    if (!steps) return res.writeHead(400).end();
    // The display reads no answer: reply first, then act.
    res.writeHead(204);
    res.end();
    log.debug("Touch", `${body.type} ${Math.round(steps[0].x)},${Math.round(steps[0].y)}`);
    touch(steps);
    return undefined;
  });
}

export function secureTouchServer(handlers) {
  const { touch_station: identity, touch_psk: psk } = handlers.config;
  if (!/^c300x-[0-9a-f]{12}$/.test(identity) || !/^[0-9a-f]{64}$/.test(psk)) throw new Error("touch not configured");
  const key = Buffer.from(psk, "hex");
  const server = https.createServer({
    minVersion: "TLSv1.2", maxVersion: "TLSv1.2", ciphers: "PSK-AES128-GCM-SHA256",
    secureOptions: constants.SSL_OP_NO_TICKET, handshakeTimeout: 5000,
    pskCallback: (_socket, id) => id === identity ? key : null,
    headersTimeout: 10000, requestTimeout: 10000,
  }, (req, res) => {
    res.setHeader("Cache-Control", "no-store");
    if (req.url !== "/touch") { res.writeHead(404).end(); return; }
    if (req.method !== "POST") { res.writeHead(405, { Allow: "POST" }).end(); return; }
    deliver(req, res, handlers);
  });
  server.on("clientError", (_error, socket) => socket.destroy());
  return server;
}
