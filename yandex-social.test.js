import test from "node:test";
import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";

test("Yandex social profile uses only the YDB API adapter", async () => {
  const source = await readFile(new URL("./social-yandex.js", import.meta.url), "utf8");
  assert.match(source, /import\s*\{\s*api\s*\}\s*from\s*["']\.\/api-client\.js["']/);
  assert.doesNotMatch(source, /supabase|createClient\s*\(/i);
  for (const method of [
    "api.searchFriends(query)",
    "api.friends()",
    "api.incomingFriendRequests()",
    "api.sendFriendRequest(person.id)",
    "api.respondFriendRequest(item.id, true)",
    "api.friendProgress(person.id)",
    "api.myAchievements()",
    "api.updateNickname(input.value)",
  ]) assert.ok(source.includes(method), "missing " + method);
});

test("Yandex social profile preserves the legacy profile panels and participant login event", async () => {
  const source = await readFile(new URL("./social-yandex.js", import.meta.url), "utf8");
  for (const selector of [
    "#gorizont-friend-search", "#gorizont-friend-incoming",
    "#gorizont-friend-list", "#gorizont-friend-progress",
    "#gorizont-achievement-list", "#gorizont-nickname-form",
  ]) assert.ok(source.includes(selector), "missing profile panel " + selector);
  assert.match(source, /event\.detail\?\.participant/);
});

test("Yandex achievement tracker keeps game events and does not load Supabase", async () => {
  const source = await readFile(new URL("./achievement-tracker-yandex.js", import.meta.url), "utf8");
  assert.match(source, /import\s*\{\s*api\s*\}\s*from\s*["']\.\/api-client\.js["']/);
  assert.doesNotMatch(source, /supabase|createClient\s*\(|SUPABASE_KEY/i);
  assert.ok(source.includes('track("map_run_completed")'));
  assert.ok(source.includes('track("fires_button_clicked")'));
  assert.ok(source.includes('api.recordAchievementEvent(job.event, job.key)'));
  assert.ok(source.includes("window.GorizontAchievements = { track }"));
});
