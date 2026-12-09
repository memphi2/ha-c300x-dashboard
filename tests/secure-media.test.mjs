import assert from "node:assert/strict";
import { randomBytes } from "node:crypto";
import { once } from "node:events";
import net from "node:net";
import test from "node:test";
import tls from "node:tls";

import { createHandler } from "../src/http.js";
import { secureMediaGate, secureStillServer } from "../src/secure-media.js";

const pair = () => ({ identity: "c300x-000000000001", psk: randomBytes(32).toString("hex") });
const log = { warning() {} };

function request(port, body, credentials) {
  return new Promise((resolve, reject) => {
    const options = { host: "127.0.0.1", port };
    const socket = credentials ? tls.connect({
      ...options,
      minVersion: "TLSv1.2", maxVersion: "TLSv1.2", ciphers: "PSK-AES128-GCM-SHA256",
      checkServerIdentity: (_hostname, cert) => Object.keys(cert).length
        ? new Error("Expected PSK") : undefined,
      pskCallback: () => ({ identity: credentials.identity, psk: Buffer.from(credentials.psk, "hex") }),
    }) : net.connect(options);
    const chunks = [];
    socket.setTimeout(1500, () => socket.destroy(new Error("Timed out")));
    socket.once("error", reject);
    socket.on("data", (chunk) => chunks.push(chunk));
    socket.once("close", () => resolve(Buffer.concat(chunks)));
    socket.once(credentials ? "secureConnect" : "connect", () => socket.write(body));
  }).catch((error) => {
    if (error.message !== "Timed out") return Buffer.alloc(0);
    throw error;
  });
}

test("paired live video carries RTSP and interleaved data inside TLS only", async (t) => {
  const credentials = pair();
  const frame = Buffer.from([36, 0, 0, 4, 1, 2, 3, 4]);
  const response = Buffer.concat([Buffer.from("RTSP/1.0 200 OK\r\nCSeq: 1\r\n\r\n"), frame]);
  let starts = 0;
  const upstream = net.createServer((socket) => socket.once("data", () => socket.end(response)));
  upstream.listen(0, "127.0.0.1");
  await once(upstream, "listening");
  const gate = secureMediaGate(credentials, {
    upstreamPort: upstream.address().port, ensureStream: async () => { starts++; }, log,
  });
  await gate.listen(0, "127.0.0.1");
  t.after(async () => {
    await gate.close();
    await new Promise((resolve) => upstream.close(resolve));
  });
  const port = gate.server.address().port;
  const play = "PLAY rtsps://127.0.0.1/dash RTSP/1.0\r\nCSeq: 1\r\n\r\n";
  assert.ok(!(await request(port, play)).includes(frame));
  assert.equal((await request(port, play, pair())).length, 0);
  assert.equal((await request(port, play, { ...credentials, identity: "c300x-000000000002" })).length, 0);
  assert.equal(starts, 0);
  assert.deepEqual(await request(port, play, credentials), response);
  assert.equal(starts, 1);
});

test("paired HTTPS serves the still only, not plaintext or the touch route", async (t) => {
  const credentials = pair();
  let pictures = 0;
  const server = secureStillServer(credentials, createHandler({
    config: { still_format: "png" },
    still: async () => { pictures++; return Buffer.from("fixture image"); },
    log,
  }));
  server.listen(0, "127.0.0.1");
  await once(server, "listening");
  t.after(() => new Promise((resolve) => server.close(resolve)));
  const port = server.address().port;
  const get = (path) => `GET ${path} HTTP/1.1\r\nHost: localhost\r\nConnection: close\r\n\r\n`;
  assert.ok(!(await request(port, get("/still"))).includes("fixture image"));
  assert.equal((await request(port, get("/still"), pair())).length, 0);
  assert.match((await request(port, get("/touch"), credentials)).toString(), /^HTTP\/1.1 404/);
  assert.equal(pictures, 0);
  assert.match((await request(port, get("/still"), credentials)).toString(), /fixture image$/);
  assert.equal(pictures, 1);
});

test("stopping the secure gate closes a connection that has not started TLS", { timeout: 1000 }, async () => {
  const gate = secureMediaGate(pair(), { upstreamPort: 0, ensureStream: async () => {}, log });
  await gate.listen(0, "127.0.0.1");
  const connected = once(gate.server, "connection");
  const socket = net.connect(gate.server.address().port, "127.0.0.1");
  try {
    await connected;
    await gate.close();
  } finally {
    socket.destroy();
  }
});
