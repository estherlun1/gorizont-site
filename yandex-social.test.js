import test from "node:test";
import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";

test("Yandex social profile uses only the YDB API adapter", async () => {
  const source = await readFile(new URL("./social-yandex.js", import.meta.url), "utf8");
  assert.match(source, /import\s*\{\s*api\s*\}\s*from\s*["']\.\/api-client\.js(?:\?[^"']*)?["']/);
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
  assert.match(source, /import\s*\{\s*api\s*\}\s*from\s*["']\.\/api-client\.js(?:\?[^"']*)?["']/);
  assert.doesNotMatch(source, /supabase|createClient\s*\(|SUPABASE_KEY/i);
  assert.ok(source.includes('track("map_run_completed")'));
  assert.ok(source.includes('track("fires_button_clicked")'));
  assert.match(source, /gorizont:map-hunt-completed/);
  assert.match(source, /camp-hotspot-fire/);
  assert.ok(source.includes('api.recordAchievementEvent(job.event, job.key)'));
  assert.ok(source.includes("window.GorizontAchievements = Object.freeze({ track })"));
});

test("secret achievement events remain connected to their original game conditions", async () => {
  const [backpack, letterPage, tracker, maze] = await Promise.all([
    readFile(new URL("./backpack.js", import.meta.url), "utf8"),
    readFile(new URL("./index.html", import.meta.url), "utf8"),
    readFile(new URL("./achievement-tracker-yandex.js", import.meta.url), "utf8"),
    readFile(new URL("./maze.html", import.meta.url), "utf8"),
  ]);
  assert.match(backpack, /GorizontAchievements\?\.track\(['"]backpack_forbidden_attempt['"]\)/);
  assert.match(letterPage, /track\('letter_opened','letter-opened-once-v1'\)/);
  assert.match(letterPage, /visitedCounselors\.size>=4/);
  assert.match(tracker, /closest\?\.\("\.camp-hotspot-fire"\)[\s\S]*track\("fires_button_clicked"\)/);
  assert.match(maze, /track\('maze_failed'\)/);
  assert.match(maze, /markMazeRecoveryFlag\(\)/);
  assert.match(maze, /consumeMazeRecoveryFlag\(\).*track\('maze_recovery'\)/);
});

test("own achievements use a stable two-column card grid", async () => {
  const source = await readFile(new URL("./social-yandex.js", import.meta.url), "utf8");
  assert.match(source, /grid-template-columns:repeat\(2,minmax\(0,1fr\)\)/);
  assert.match(source, /gorizont-achievement-grid/);
  assert.match(source, /normalizeAchievement/);
  assert.match(source, /renderAchievementGrid\(target, normalizeAchievementList\(data\.achievements \|\| \[\]\), true\)/);
  assert.doesNotMatch(source, /data\.achievements \|\| \[\]\)\.map\(normalizeAchievement\)/);
  assert.doesNotMatch(source, /grid-template-columns:repeat\(auto-fit,minmax\(0,1fr\)\)/);
});

test("transient session failures retain the last loaded profile and achievements", async () => {
  const source = await readFile(new URL("./social-yandex.js", import.meta.url), "utf8");
  assert.match(source, /if \(error\?\.status === 401\)/);
  assert.match(source, /retaining cached profile/);
  assert.match(source, /if \(target && !target\.querySelector\("\.gorizont-achievement-grid"\)\)/);
  assert.match(source, /if \(!hasPreviousGrid\)/);
});

test("friends are loaded only when the friends tab is opened", async () => {
  const source = await readFile(new URL("./social-yandex.js", import.meta.url), "utf8");
  assert.match(source, /data-profile-tab="friends"/);
  assert.match(source, /await loadAchievements\(\);/);
  assert.match(source, /refresh: \(\) => loadFriends\(\{ force: true \}\)/);
  assert.doesNotMatch(source, /Promise\.all\(\[loadAchievements\(\),\s*loadFriends\(\)\]\)/);
});

test("incoming friend requests load independently and expose retry after a request API failure", async () => {
  const source = await readFile(new URL("./social-yandex.js", import.meta.url), "utf8");
  assert.match(source, /Promise\.allSettled\(\[\s*api\.incomingFriendRequests\(\),\s*api\.friends\(\)/);
  assert.match(source, /requestsResult\.status === "fulfilled"/);
  assert.match(source, /Не удалось загрузить заявки/);
  assert.match(source, /retry\.addEventListener\("click"/);
  assert.match(source, /incoming\.dataset\.loaded = "true"/);
});

test("achievement event tracker retries transient failures and preserves a durable account-scoped queue", async () => {
  const source = await readFile(new URL("./achievement-tracker-yandex.js", import.meta.url), "utf8");
  assert.match(source, /function isRetryable\(error\)/);
  assert.match(source, /const RETRY_DELAYS = \[350, 900, 1800, 3500, 7000\]/);
  assert.match(source, /api\.recordAchievementEvent\(job\.event, job\.key\)/);
  assert.match(source, /stable event key makes every retry safe/);
  assert.match(source, /gorizont-yandex-achievement-queue-v1/);
  assert.match(source, /Never send a queued achievement under a different account/);
  assert.match(source, /async function flush\(participantId\)/);
  assert.doesNotMatch(source, /notifyOnFailure|Событие достижения сохранено на устройстве/);
  assert.match(source, /void flush\(participantId\)/);
});


test("achievement tracker entry queues events while its async module is loading", async () => {
  const source = await readFile(new URL("./achievement-tracker-entry.js", import.meta.url), "utf8");
  assert.match(source, /const pending = \[\]/);
  assert.match(source, /window\.GorizontAchievements = bridge/);
  assert.match(source, /pending\.push\(\{ event: String\(event\), eventKey, resolve \}\)/);
  assert.match(source, /achievement-tracker-yandex\.js\?v=/);
  assert.match(source, /for \(const job of pending\.splice\(0\)\)/);
});

test("map item and full-run events are both connected to active achievement criteria", async () => {
  const [page, tracker, repository] = await Promise.all([
    readFile(new URL("./index.html", import.meta.url), "utf8"),
    readFile(new URL("./achievement-tracker-yandex.js", import.meta.url), "utf8"),
    readFile(new URL("./economy-prototype/ydb-economy-repository.js", import.meta.url), "utf8"),
  ]);
  assert.match(page, /GorizontAchievements\?\.track\('map_item_found'\)/);
  assert.match(page, /map-hunt-completed/);
  assert.match(tracker, /track\("map_run_completed"\)/);
  assert.match(repository, /"map_item_found"/);
  assert.match(repository, /"map_run_completed"/);
});


test("all standalone game pages load the queued Yandex achievement entrypoint", async () => {
  const files = [
    "backpack.html",
    "character/index.html",
    "find-difference.html",
    "maze.html",
    "memory-game.html",
  ];
  const pages = await Promise.all(files.map(path =>
    readFile(new URL("./" + path, import.meta.url), "utf8")
  ));
  for (const page of pages) {
    assert.match(page, /achievement-tracker-entry\.js\?v=/);
  }
});


test("stereogram page is Yandex-only, retries safe answers, and verifies the secret achievement", async () => {
  const page = await readFile(new URL("./stereograms.html", import.meta.url), "utf8");
  assert.match(page, /import "\.\/yandex-test-mode\.js"/);
  assert.doesNotMatch(page, /supabase|SUPABASE|answerSupabase|getSupabase/i);
  assert.match(page, /async function submitStereogramAnswerWithRetry\(imageNumber,selected\)/);
  assert.match(page, /function isRetryableStereogramError\(error\)/);
  assert.match(page, /async function submitStereogramAnswerWithRetry\(imageNumber,selected\)/);
  assert.match(page, /api\.submitStereogramAnswer\(imageNumber,selected\)/);
  assert.match(page, /async function secretAchievementIsUnlocked\(result\)/);
  assert.match(page, /item\.code==="stereograms_master"/);
  assert.match(page, /api\.myAchievements\(\)/);
  assert.match(page, /Секретное достижение «Тайна глубины» открыто/);
});

test("Yandex achievement tracker persists event keys and retries transient server failures", async () => {
  const tracker = await readFile(new URL("./achievement-tracker-yandex.js", import.meta.url), "utf8");
  assert.match(tracker, /gorizont-yandex-achievement-queue-v1/);
  assert.match(tracker, /window\.localStorage/);
  assert.match(tracker, /RETRY_DELAYS = \[350, 900, 1800, 3500, 7000\]/);
  assert.match(tracker, /stable event key makes every retry safe/);
  assert.match(tracker, /Never send a queued achievement under a different account/);
  assert.match(tracker, /window\.addEventListener\("online", retryStoredQueue\)/);
});
