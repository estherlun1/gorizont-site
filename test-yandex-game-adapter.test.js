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
  achievementCatalog, economyRepository,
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
  read("achievement-catalog.js"),
  read("economy-prototype/ydb-economy-repository.js"),
]);

test("main and game pages load Yandex reward adapters directly in the Yandex-only test branch", () => {
  assert.match(index, /game-rewards-entry\.js/);
  assert.match(backpackPage, /game-rewards-entry\.js/);
  assert.match(memoryPage, /game-rewards-entry\.js/);
  assert.match(differencePage, /game-rewards-entry\.js/);
  assert.match(mazePage, /game-rewards-entry\.js/);
  assert.match(rewardEntry, /yandex-test-mode\.js/);
  assert.match(rewardEntry, /game-rewards-yandex\.js/);
  assert.match(rewardEntry, /GorizontYandexGameRewardsReady/);
  assert.match(characterPage, /achievement-tracker-entry\.js/);
  assert.doesNotMatch(characterPage, /achievement-tracker\.js\?v=20261125-achievements-fixed/);
});

test("Yandex-only test branch fails closed in backpack, memory and find-differences when the adapter is unavailable", () => {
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



test("stereograms use Yandex API exclusively and retry transient answer errors", () => {
  assert.match(stereograms, /import "\.\/yandex-test-mode\.js"/);
  assert.match(stereograms, /api\.submitStereogramAnswer\(/);
  assert.match(stereograms, /api\.stereogramProgress\(/);
  assert.match(stereograms, /answerYandex/);
  assert.match(stereograms, /submitStereogramAnswerWithRetry/);
  assert.match(stereograms, /withStereogramRetry\(\(\)=>api\.me\(\)\)/);
  assert.match(stereograms, /withStereogramRetry\(\(\)=>api\.stereogramProgress\(\)\)/);
  assert.match(stereograms, /isRetryableStereogramError/);
  assert.doesNotMatch(stereograms, /supabase|SUPABASE|answerSupabase|getSupabase/i);
  assert.doesNotMatch(stereograms, /esm\.sh\/@supabase/);
  assert.match(stereograms, /notifications-entry\.js/);
  assert.match(stereograms, /site-access-guard\.js/);
});


test("stereogram page's inline module parses as JavaScript", () => {
  const match = stereograms.match(/<script type="module">([\s\S]*?)<\/script>/);
  assert.ok(match, "expected the stereogram page to contain its module script");
  const source = match[1]
    .replace(/^import\s+[^;]+?\s+from\s+["'][^"']+["'];?\s*/gm, "")
    .replace(/^import\s+["'][^"']+["'];?\s*/gm, "");
  assert.doesNotThrow(() => new vm.Script(source, { filename: "stereograms-inline-module.js" }));
});


test("find-differences hotspot rendering uses the declared query-all helper", () => {
  assert.equal(difference.includes("$$$("), false, "undefined $$$ selector must not break game initialization");
  assert.ok(difference.includes("const " + "$$" + " = (selector) => [...document.querySelectorAll(selector)]"));
});

test("secret letter achievement event is connected from the page to the Yandex economy allowlist and catalog", () => {
  assert.ok(index.includes("GorizontAchievements?.track('letter_opened','letter-opened-once-v1')"));
  assert.ok(achievementCatalog.includes('makeAchievement("letter_from_nowhere"'));
  assert.ok(achievementCatalog.includes('"letter_opened"'));
  assert.ok(economyRepository.includes('"letter_opened"'));
});
