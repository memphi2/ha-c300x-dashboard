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
