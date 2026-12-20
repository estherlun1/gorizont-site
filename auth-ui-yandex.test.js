import test from "node:test";
import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import vm from "node:vm";

const [html, entry, ui, apiClient] = await Promise.all([
  readFile(new URL("./index.html", import.meta.url), "utf8"),
  readFile(new URL("./auth-entry.js", import.meta.url), "utf8"),
  readFile(new URL("./auth-ui-yandex.js", import.meta.url), "utf8"),
  readFile(new URL("./api-client.js", import.meta.url), "utf8"),
]);

test("main page loads the backend selector without changing the default backend", () => {
  assert.match(html, /src="auth-entry\.js\?v=/);
  assert.match(entry, /authBackend === "yandex"/);
  assert.match(entry, /import\("\.\/auth-ui-yandex\.js"\)/);
  assert.match(entry, /import\("\.\/auth-ui\.js"\)/);
  assert.doesNotMatch(entry, /createClient|SUPABASE_URL/);
});

test("Yandex auth UI module parses and does not import Supabase", () => {
  const source = ui.replace(/^import\s+\{\s*api\s*\}\s+from\s+["']\.\/api-client\.js["'];?\s*/m, "");
  assert.doesNotMatch(ui, /supabase|createClient|functions\/v1/i);
  assert.doesNotThrow(() => new vm.Script(source, { filename: "auth-ui-yandex.js" }));
});

test("Yandex auth UI uses Yandex endpoints for registration, login and password recovery", () => {
  for (const method of [
    "register", "login", "me", "logout", "changeTemporaryPassword",
    "requestPasswordReset",
  ]) {
    assert.match(apiClient, new RegExp("\\b" + method + "\\s*\\("));
  }
  assert.match(ui, /api\.register\(/);
  assert.match(ui, /api\.login\(/);
  assert.match(ui, /api\.requestPasswordReset\(/);
  assert.match(ui, /api\.changeTemporaryPassword\(/);
  assert.match(ui, /gorizont:auth-changed/);
});

test("Yandex preview keeps unfinished profile sections explicitly marked as pending", () => {
  assert.match(ui, /Раздел достижений подключается к Yandex API/);
  assert.match(ui, /Раздел друзей подключается к Yandex API/);
  assert.match(ui, /Баланс загрузится после подключения экономики Yandex/);
});
