import test from "node:test";
import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import vm from "node:vm";
import {
  getYandexGameRewards,
  isYandexPreviewSelected,
} from "./yandex-game-rewards-client.js";

const read = name => readFile(new URL("./" + name, import.meta.url), "utf8");
const [
  index, backpackPage, memoryPage, differencePage, mazePage,
  rewardEntry, rewardModule, backpack, memory, difference, maze, stereograms, characterPage,
  dailyRewards, mapHuntRewards,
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
  read("character/index.html"),
  read("daily-game-rewards.js"),
  read("map-hunt-rewards.js"),
]);

test("main and game pages load Yandex reward adapters only through preview routers", () => {
  assert.match(index, /game-rewards-entry\.js/);
  assert.match(backpackPage, /game-rewards-entry\.js/);
  assert.match(memoryPage, /game-rewards-entry\.js/);
  assert.match(differencePage, /game-rewards-entry\.js/);
  assert.match(mazePage, /game-rewards-entry\.js/);
  assert.match(rewardEntry, /gorizont-auth-backend-preview/);
  assert.match(rewardEntry, /game-rewards-yandex\.js/);
  assert.match(rewardEntry, /GorizontYandexGameRewardsReady/);
  assert.match(characterPage, /achievement-tracker-entry\.js/);
  assert.doesNotMatch(characterPage, /achievement-tracker\.js\?v=20261125-achievements-fixed/);
});

test("Yandex preview fails closed in backpack, memory and find-differences when the adapter is unavailable", () => {
  for (const [name, source] of [
    ["backpack", backpack],
    ["memory", memory],
    ["find-difference", difference],
    ["maze", maze],
  ]) {
    const yandex = source.indexOf("isYandexPreviewSelected()");
    const requireAdapter = source.indexOf("getYandexGameRewards()");
    const legacy = source.indexOf("supabase.auth.getSession");
    assert.notEqual(yandex, -1, name + " must detect Yandex preview");
    assert.notEqual(requireAdapter, -1, name + " must await the Yandex reward adapter");
    assert.notEqual(legacy, -1, name + " must retain legacy Supabase mode");
    assert.ok(yandex < legacy, name + " must choose Yandex before legacy Supabase");
    assert.ok(requireAdapter < legacy, name + " must resolve Yandex adapter before legacy Supabase");
  }
  assert.match(backpack, /complete\("backpack"/);
  assert.match(memory, /submitDailyReward\("memory_/);
  assert.match(difference, /submitDailyReward\('find_difference_'/);
});
test("maze completion chooses the awaited Yandex reward endpoint in preview mode", () => {
  assert.match(maze, /getYandexGameRewards/);
  assert.match(maze, /\.complete\('maze',score,\[\]\)/);
  assert.match(maze, /supabase\.auth\.getSession/);
});
test("paid find-differences hints await Yandex economy API in preview mode", () => {
  const hintStart = difference.indexOf('if (cost > 0)');
  assert.notEqual(hintStart, -1);
  const yandex = difference.indexOf("getYandexGameRewards()", hintStart);
  const legacy = difference.indexOf("supabase.auth.getSession", hintStart);
  assert.notEqual(yandex, -1);
  assert.notEqual(legacy, -1);
  assert.ok(yandex < legacy);
  assert.match(difference, /rewards\.hint\(\s*"find_difference"/);
});
test("Yandex preview selection is recognized and the loader awaits adapter readiness", async () => {
  const storage = {
    getItem(key) { return key === "gorizont-auth-backend-preview" ? "yandex" : null; },
  };
  assert.equal(isYandexPreviewSelected({ search: "", storage }), true);
  assert.equal(isYandexPreviewSelected({ search: "?auth_backend=yandex", storage: null }), true);
  assert.equal(isYandexPreviewSelected({ search: "", storage: { getItem: () => null } }), false);

  const adapter = { complete() {} };
  assert.equal(await getYandexGameRewards({ GorizontYandexGameRewardsReady: Promise.resolve(adapter) }), adapter);
  await assert.rejects(getYandexGameRewards({}), /Модуль наград Yandex не загрузился/);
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


test("daily-game-rewards sends Yandex preview results through the shared API adapter", () => {
  assert.match(dailyRewards, /isYandexPreviewSelected\(\)/);
  assert.match(dailyRewards, /getYandexGameRewards\(\)/);
  assert.match(dailyRewards, /rewards\.complete\(gameSlug, score, \[\]\)/);
  assert.match(dailyRewards, /rewards\.resultMessage\(result\)/);
  assert.match(dailyRewards, /import\("https:\/\/esm\.sh\/@supabase\/supabase-js@2"\)/);
  assert.ok(dailyRewards.indexOf("isYandexPreviewSelected()") < dailyRewards.indexOf("const supabase = await getSupabase()"));
  assert.doesNotMatch(dailyRewards, /^import\s+\{\s*createClient\s*\}\s+from/m);
});

test("map-hunt legacy Supabase listener is not registered in Yandex preview", () => {
  assert.match(mapHuntRewards, /if \(!isYandexPreviewSelected\(\)\) \{[\s\S]*?addEventListener\("gorizont:map-hunt-completed"/);
  assert.match(mapHuntRewards, /getSupabase\(\)/);
  assert.match(rewardModule, /gorizont:map-hunt-completed/);
  assert.match(rewardModule, /complete\("map_hunt", itemIds\.length, itemIds\)/);
  assert.doesNotMatch(mapHuntRewards, /^import\s+\{\s*createClient\s*\}\s+from/m);
});
