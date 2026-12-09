// Media listeners for a paired station. Callers must bind these in place of
// the corresponding plaintext ports, never in parallel as a fallback.

import { constants } from "node:crypto";
import https from "node:https";
import tls from "node:tls";

import { Gate } from "./gate.js";

function mediaTlsOptions({ identity, psk }) {
  if (!/^c300x-[0-9a-f]{12}$/.test(identity) || !/^[0-9a-f]{64}$/.test(psk)) {
    throw new Error("Dashboard media is not paired");
  }
  const key = Buffer.from(psk, "hex");
  return {
    minVersion: "TLSv1.2",
    maxVersion: "TLSv1.2",
    ciphers: "PSK-AES128-GCM-SHA256",
    secureOptions: constants.SSL_OP_NO_TICKET,
    handshakeTimeout: 5000,
    pskCallback: (_socket, supplied) => supplied === identity ? key : null,
  };
}

export function secureMediaGate(pair, options) {
  const tlsOptions = mediaTlsOptions(pair);
  return new Gate({
    ...options,
    createServer: (accept) => tls.createServer(tlsOptions, accept),
  });
}

export function secureStillServer(pair, handler) {
  const server = https.createServer({
    ...mediaTlsOptions(pair),
    headersTimeout: 10000,
    requestTimeout: 10000,
  }, (req, res) => {
    if (req.url !== "/still") return res.writeHead(404, { "Cache-Control": "no-store" }).end();
    return handler(req, res);
  });
  server.on("clientError", (_error, socket) => socket.destroy());
  return server;
}
