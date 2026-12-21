import test from "node:test";
import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import vm from "node:vm";

const read = name => readFile(new URL("./" + name, import.meta.url), "utf8");
const [
  index, backpackPage, memoryPage, differencePage, mazePage,
  rewardEntry, rewardModule, backpack, memory, difference, maze, stereograms,
] = await Promise.all([
  read("index.html"),
  read("backpack.html"),
  read("memory-game.html"),
  read("find-difference.html"),
  read("maze.html"),
  read("game-rewards-entry.js"),
  read("game-rewards-yandex.js"),
  read("backpack.js"),
  read("memory-game.js"),
  read("find-difference.js"),
  read("maze.html"),
  read("stereograms.html"),
]);

test("main and game pages load Yandex reward adapters only through preview routers", () => {
  assert.match(index, /game-rewards-entry\.js/);
  assert.match(backpackPage, /game-rewards-entry\.js/);
  assert.match(memoryPage, /game-rewards-entry\.js/);
  assert.match(differencePage, /game-rewards-entry\.js/);
  assert.match(mazePage, /game-rewards-entry\.js/);
  assert.match(rewardEntry, /gorizont-auth-backend-preview/);
  assert.match(rewardEntry, /game-rewards-yandex\.js/);
});

test("backpack, memory and find-differences use Yandex reward adapter before legacy Supabase", () => {
  for (const [name, source] of [
    ["backpack", backpack],
    ["memory", memory],
    ["find-difference", difference],
  ]) {
    const yandex = source.indexOf("window.GorizontYandexGameRewards");
    const legacy = source.indexOf("supabase.auth.getSession");
    assert.notEqual(yandex, -1, name + " must support Yandex");
    assert.notEqual(legacy, -1, name + " must keep the legacy fallback");
    assert.ok(yandex < legacy, name + " must select Yandex before loading Supabase");
  }
  assert.match(backpack, /complete\(\s*"backpack"/);
  assert.match(memory, /submitDailyReward\("memory_/);
  assert.match(difference, /submitDailyReward\('find_difference_'/);
});

test("maze completion chooses Yandex reward endpoint in preview mode", () => {
  assert.match(maze, /window\.GorizontYandexGameRewards/);
  assert.match(maze, /\.complete\('maze',score,\[\]\)/);
  assert.match(maze, /supabase\.auth\.getSession/);
});

test("paid find-differences hints use Yandex economy API before legacy Supabase", () => {
  const hintStart = difference.indexOf('if (cost > 0)');
  assert.notEqual(hintStart, -1);
  const yandex = difference.indexOf("window.GorizontYandexGameRewards", hintStart);
  const legacy = difference.indexOf("supabase.auth.getSession", hintStart);
  assert.notEqual(yandex, -1);
  assert.notEqual(legacy, -1);
  assert.ok(yandex < legacy);
  assert.match(difference, /\.hint\(\s*"find_difference"/);
});

test("Yandex adapter has a bounded contract and rejects malformed treasure-map completions", () => {
  assert.match(rewardModule, /api\.completeDailyGame/);
  assert.match(rewardModule, /api\.useGameHint/);
  assert.match(rewardModule, /itemIds\.length !== 8/);
  assert.match(rewardModule, /gorizont:map-hunt-completed/);
  assert.match(rewardModule, /gorizont:points-updated/);
});



test("stereograms route answers and progress to Yandex API in preview while retaining lazy legacy fallback", () => {
  assert.match(stereograms, /api\.submitStereogramAnswer\(/);
  assert.match(stereograms, /api\.stereogramProgress\(/);
  assert.match(stereograms, /answerYandex/);
  assert.match(stereograms, /answerSupabase/);
  assert.match(stereograms, /if\(yandexPreview\)await answerYandex/);
  assert.match(stereograms, /else await answerSupabase/);
  assert.match(stereograms, /import\("https:\/\/esm\.sh\/@supabase\/supabase-js@2"\)/);
  assert.doesNotMatch(stereograms, /^import\s+\{\s*createClient\s*\}\s+from/m);
  assert.match(stereograms, /notifications-entry\.js/);
  assert.match(stereograms, /site-access-guard\.js/);
});

test("stereogram page's inline module parses as JavaScript", () => {
  const match = stereograms.match(/<script type="module">([\s\S]*?)<\/script>/);
  assert.ok(match, "expected the stereogram page to contain its module script");
  const source = match[1].replace(/^import\s+\{\s*api\s*\}\s+from\s+["']\.\/api-client\.js["'];?\s*/m, "");
  assert.doesNotThrow(() => new vm.Script(source, { filename: "stereograms-inline-module.js" }));
});
