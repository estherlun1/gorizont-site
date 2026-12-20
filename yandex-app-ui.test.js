import test from "node:test";
import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import vm from "node:vm";

const read = name => readFile(new URL("./" + name, import.meta.url), "utf8");
const [html, supportEntry, notifyEntry, supportUi, notificationsUi, adminUi] = await Promise.all([
  read("index.html"),
  read("developer-requests-entry.js"),
  read("notifications-entry.js"),
  read("developer-requests-yandex.js"),
  read("notifications-yandex.js"),
  read("admin-yandex.html"),
]);

test("main page selects Yandex support and notifications only in Yandex preview mode", () => {
  assert.match(html, /developer-requests-entry\.js/);
  assert.match(html, /notifications-entry\.js/);
  assert.match(supportEntry, /auth_backend/);
  assert.match(supportEntry, /developer-requests-yandex\.js/);
  assert.match(supportEntry, /developer-requests\.js/);
  assert.match(notifyEntry, /notifications-yandex\.js/);
  assert.match(notifyEntry, /notifications\.js/);
});

test("Yandex support UI uses the Yandex support API and has no Supabase dependency", () => {
  assert.match(supportUi, /import \{ api \} from "\.\/api-client\.js"/);
  assert.match(supportUi, /api\.supportRequests\(/);
  assert.match(supportUi, /api\.submitSupportRequest\(/);
  assert.match(supportUi, /gorizont:auth-changed/);
  assert.doesNotMatch(supportUi, /supabase|createClient|functions\/v1/i);
  assert.doesNotThrow(() => new vm.Script(supportUi.replace(/^import .*?;\s*/m, ""), { filename: "developer-requests-yandex.js" }));
});

test("Yandex notification UI uses Yandex API and listens for auth changes", () => {
  assert.match(notificationsUi, /import \{ api \} from "\.\/api-client\.js"/);
  assert.match(notificationsUi, /api\.notifications\(/);
  assert.match(notificationsUi, /api\.notificationPreferences\(/);
  assert.match(notificationsUi, /gorizont:auth-changed/);
  assert.doesNotMatch(notificationsUi, /supabase|createClient|functions\/v1/i);
});

test("Yandex admin supports request status changes and replies", () => {
  assert.match(adminUi, /id="supportPanel"/);
  assert.match(adminUi, /api\.adminSupportRequests\(/);
  assert.match(adminUi, /api\.adminUpdateSupportRequest\(/);
  assert.match(adminUi, /api\.adminReplyToSupportRequest\(/);
});
