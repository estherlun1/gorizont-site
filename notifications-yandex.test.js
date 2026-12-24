import test from "node:test";
import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";

test("Yandex notification center uses the YDB API adapter, not Supabase", async () => {
  const source = await readFile(new URL("./notifications-yandex.js", import.meta.url), "utf8");
  assert.match(source, /import\s*\{\s*api\s*\}\s*from\s*["']\.\/api-client\.js["']/);
  assert.doesNotMatch(source, /supabase|createClient\s*\(/i);
  for (const routeMethod of [
    "api.notifications()",
    "api.notificationCount()",
    "api.markNotificationRead(item.id)",
    "api.markAllNotificationsRead()",
    "api.notificationPreferences()",
    "api.updateNotificationPreference(key, value)",
    "api.savePushSubscription(",
    "api.removePushSubscription(subscription.endpoint)",
  ]) assert.ok(source.includes(routeMethod), "missing " + routeMethod);
});

test("Yandex notification center preserves VAPID key and uses low-cost count polling", async () => {
  const [legacy, next] = await Promise.all([
    readFile(new URL("./notifications.js", import.meta.url), "utf8"),
    readFile(new URL("./notifications-yandex.js", import.meta.url), "utf8"),
  ]);
  const legacyKey = legacy.match(/const VAPID_PUBLIC_KEY\s*=\s*["']([^"']+)["']/)?.[1];
  const nextKey = next.match(/const VAPID_PUBLIC_KEY\s*=\s*["']([^"']+)["']/)?.[1];
  assert.ok(legacyKey, "legacy public VAPID key should exist");
  assert.equal(nextKey, legacyKey);
  assert.match(next, /setInterval\(async\s*\(\)\s*=>/);
  assert.match(next, /\},\s*300000\)/);
  assert.match(next, /api\.notificationCount\(\)/);
  assert.match(next, /addEventListener\("visibilitychange"/);
  assert.match(next, /addEventListener\("focus"/);
  assert.doesNotMatch(next, /postgres_changes|supabase\.channel/);
});

test("notification links are restricted to the same origin before navigation", async () => {
  const source = await readFile(new URL("./notifications-yandex.js", import.meta.url), "utf8");
  assert.match(source, /new URL\(item\.link, document\.baseURI\)/);
  assert.match(source, /target\.origin === window\.location\.origin \? target\.href : "\/"/);
});


test("notification launcher is never appended as a floating body-level button", async () => {
  const source = await readFile(new URL("./notifications-yandex.js", import.meta.url), "utf8");
  assert.match(source, /const menuLinks = document\.querySelector\("#menu \.menu-links"\)/);
  assert.match(source, /if \(!menuLinks\)\s*\{[\s\S]*?launch\.remove\(\)[\s\S]*?return;/);
  assert.match(source, /menuLinks\.appendChild\(launch\)/);
  assert.doesNotMatch(source, /else\s+document\.body\.appendChild\(launch\)/);
});
