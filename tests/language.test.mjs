import assert from "node:assert/strict";
import test from "node:test";
import vm from "node:vm";

import { homeAssistantLanguage } from "../src/app.js";
import { pageScript } from "../src/browser.js";

test("the configured HA language is fetched through the selected sign-in path", async () => {
  for (const [config, headers] of [
    [{ baseUrl: "http://127.0.0.1:32100", authMode: "supervisor" }, {}],
    [{ baseUrl: "https://ha.test", authMode: "token", access_token: "test-token" },
      { Authorization: "Bearer test-token" }],
  ]) {
    const language = await homeAssistantLanguage(config, async (url, options) => {
      assert.equal(url, `${config.baseUrl}/api/config`);
      assert.deepEqual(options.headers, headers);
      assert.equal(options.redirect, "error");
      assert.ok(options.signal instanceof AbortSignal);
      return Response.json({ language: "pt-BR" });
    });
    assert.equal(language, "pt-BR");
  }
});

test("missing, invalid or unavailable HA language does not block the browser", async () => {
  const config = { baseUrl: "http://ha.test", authMode: "supervisor" };
  for (const result of [{}, { language: false }, { language: "bad language" }]) {
    assert.equal(await homeAssistantLanguage(config, async () => Response.json(result)), null);
  }
  assert.equal(await homeAssistantLanguage(config, async () => { throw new Error("offline"); }), null);
});

test("HA language is a local frontend preference only on the HA origin", () => {
  const config = { baseUrl: "http://ha.test", authMode: "supervisor", language: "de" };
  for (const [origin, expected] of [[config.baseUrl, '"de"'], ["http://other.test", undefined]]) {
    const storage = new Map();
    vm.runInNewContext(pageScript(config), {
      location: { origin }, localStorage: { setItem: (key, value) => storage.set(key, value) },
    });
    assert.equal(storage.get("selectedLanguage"), expected);
  }
});

// A stand-in of the browser's WebSocket: records what the page sends and
// lets the test deliver server messages to the page's listeners.
class FakeSocket extends EventTarget {
  #handler = null;
  constructor() { super(); this.sent = []; }
  // Like the browser's: onmessage is an accessor on the prototype.
  get onmessage() { return this.#handler; }
  set onmessage(handler) { this.#handler = handler; }
  send(data) { this.sent.push(data); }
  deliver(message) {
    const event = new MessageEvent("message", { data: JSON.stringify(message) });
    this.dispatchEvent(event);
    if (this.onmessage) this.onmessage(event);
  }
}

function guardedSocket(theme) {
  const context = { location: { origin: "http://ha.test" }, localStorage: { setItem() {} }, WebSocket: FakeSocket, MessageEvent };
  context.window = context;
  vm.runInNewContext(pageScript({ baseUrl: "http://ha.test", authMode: "supervisor", theme }), context);
  return new context.WebSocket();
}

test("a theme saved in the user's profile does not override the configured dark or light theme", () => {
  const socket = guardedSocket("dark");
  const seen = [];
  socket.addEventListener("message", (event) => seen.push(JSON.parse(event.data)));
  socket.send(JSON.stringify({ id: 7, type: "frontend/subscribe_user_data", key: "theme" }));
  socket.send(JSON.stringify({ id: 8, type: "frontend/subscribe_user_data", key: "language" }));
  socket.deliver({ id: 7, type: "event", event: { value: { theme: "default", dark: false } } });
  socket.deliver([{ id: 7, type: "event", event: { value: { dark: false } } }, { id: 8, type: "event", event: { value: "de" } }]);
  socket.deliver({ id: 8, type: "event", event: { value: { language: "fr" } } });
  socket.deliver({ id: 7, type: "result", success: true, result: null });
  assert.deepEqual(seen, [
    { id: 7, type: "event", event: { value: null } },
    [{ id: 7, type: "event", event: { value: null } }, { id: 8, type: "event", event: { value: "de" } }],
    { id: 8, type: "event", event: { value: { language: "fr" } } },
    { id: 7, type: "result", success: true, result: null },
  ]);
  // The request still reaches Home Assistant unchanged; nothing is written.
  assert.equal(socket.sent.length, 2);
  assert.ok(!socket.sent.some((data) => data.includes("set_user_data")));
});

test("the theme guard covers onmessage and a reconnect, and stays off for the configured theme", () => {
  const first = guardedSocket("light");
  first.send(JSON.stringify({ id: 3, type: "frontend/subscribe_user_data", key: "theme" }));
  const second = new first.constructor();
  const seen = [];
  second.onmessage = (event) => seen.push(JSON.parse(event.data));
  // Message 3 is another subscription on the new connection.
  second.deliver({ id: 3, type: "event", event: { value: { dark: true } } });
  second.send(JSON.stringify({ id: 4, type: "frontend/subscribe_user_data", key: "theme" }));
  second.deliver({ id: 4, type: "event", event: { value: { dark: true } } });
  assert.deepEqual(seen, [
    { id: 3, type: "event", event: { value: { dark: true } } },
    { id: 4, type: "event", event: { value: null } },
  ]);
  const own = guardedSocket("configured");
  assert.equal(own.constructor, FakeSocket);
});
