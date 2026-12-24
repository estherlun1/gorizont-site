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
  assert.match(characterPage, /import "\.\.\/yandex-test-mode\.js"/);
  assert.equal(characterPage.toLowerCase().includes("supabase"), false);
  assert.ok(characterPage.includes("api.uploadAvatar(blob)"));
  assert.ok(characterPage.includes("api.updateAvatarConfig(avatarConfig)"));
  assert.match(characterPage, /game-rewards-entry\.js/);
  assert.match(characterPage, /rewards\.complete\('character_builder',1,\[\]\)/);
  assert.match(characterPage, /achievement-tracker-entry\.js/);
  assert.doesNotMatch(characterPage, /achievement-tracker\.js\?v=20261125-achievements-fixed/);
});

test("game carousel copy and Find Differences hint stay current and readable", async () => {
  assert.doesNotMatch(index, /Выбери Милу или Мишу/);
  assert.match(index, /Выбери любого героя из коллекции, подбери внешность, причёску и одежду/);
  assert.doesNotMatch(index, /mysteryLetterAchievementStatus|Сохраняем достижение/);
  const styles = await readFile(new URL("./find-difference.css", import.meta.url), "utf8");
  assert.match(styles, /\.wood-button\.hint-button\{[\s\S]*?background:linear-gradient[\s\S]*?color:#402714/);
  assert.match(styles, /\.hint-pricing-note\{[\s\S]*?background:rgba\(255,245,220,\.96\)[\s\S]*?color:#49301d!important/);
});

test("all daily-reward games use Yandex only and contain no Supabase fallback", () => {
  for (const [name, source] of [
    ["backpack", backpack], ["memory", memory], ["find-difference", difference], ["maze", maze],
  ]) {
    assert.match(source, /getYandexGameRewards/, name + " must load Yandex rewards");
    assert.doesNotMatch(source, /supabase|SUPABASE|esm\.sh\/@supabase/i, name + " must not contain a legacy backend path");
  }
  assert.match(backpack, /complete\("backpack"/);
  assert.match(memory, /submitDailyReward\("memory_/);
  assert.match(difference, /submitDailyReward\('find_difference_'/);
  assert.match(maze, /\.complete\('maze',score,\[\],completionKey\)/);
});
test("paid find-differences hints use Yandex economy API only and guard duplicate requests", () => {
  assert.match(difference, /rewards\.hint\(\s*"find_difference"/);
  assert.doesNotMatch(difference, /supabase|SUPABASE|esm\.sh\/@supabase/i);
  assert.match(difference, /let hintRequestInFlight = false/);
  const start = difference.indexOf("async function showNextHint()");
  const end = difference.indexOf("$('#hint-btn').addEventListener", start);
  const handler = difference.slice(start, end);
  assert.match(handler, /if \(hintRequestInFlight\) return/);
  assert.match(handler, /try \{[\s\S]*await getYandexGameRewards\(\)[\s\S]*rewards\.hint/);
  assert.match(handler, /finally \{[\s\S]*hintRequestInFlight = false[\s\S]*button\.disabled = false/);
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
  assert.match(rewardModule, /suppliedIdempotencyKey/);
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


test("find-differences initializes, marks both overlays and hints with query-all", () => {
  assert.ok(difference.includes("const " + "$" + " = (selector) => document.querySelector(selector)"));
  assert.ok(difference.includes("const " + "$$" + " = (selector) => [...document.querySelectorAll(selector)]"));
  const layerLoops = difference.match(/\$\$\('\.hotspots'\)\.forEach/g) || [];
  assert.equal(layerLoops.length, 4, "render, checkSpot, syncFound and hint highlighting must iterate over both image layers");
  const checkStart = difference.indexOf("function checkSpot(spot)");
  const checkEnd = difference.indexOf("function syncFound()", checkStart);
  const checkCode = difference.slice(checkStart, checkEnd);
  assert.match(checkCode, /\$\$\('\.hotspots'\)\.forEach[\s\S]*\[\.\.\.layer\.children\]\.forEach/,
    "a difference clicked on either image must be marked on both image overlays using each layer's local index");
  assert.doesNotMatch(difference, /\$\$\$\(/, "no undefined triple-dollar selector may remain");
  assert.doesNotMatch(difference, /^  \$\('\.hotspots'\)\.forEach/gm,
    "single-element query helper must not be used as an array");
});
test("maze results stay available when browser storage is blocked", () => {
  const helperStart = maze.indexOf("const MAZE_RECOVERY_STORAGE_KEY");
  const finishStart = maze.indexOf("function finish(win)", helperStart);
  assert.ok(helperStart >= 0 && finishStart > helperStart, "expected guarded maze storage helpers");
  const helperSource = maze.slice(helperStart, finishStart);
  const blockedWindow = {};
  Object.defineProperty(blockedWindow, "localStorage", {
    get() { throw new Error("Storage access is blocked"); },
  });
  const context = vm.createContext({ window: blockedWindow });
  vm.runInContext(
    helperSource + "\nthis.recoveryPending = consumeMazeRecoveryFlag(); markMazeRecoveryFlag();",
    context,
  );
  assert.equal(context.recoveryPending, false);
});

test("secret-letter storage helpers do not break the main page when browser storage is blocked", () => {
  const helperStart = index.indexOf("function readLetterStorage");
  const helperEnd = index.indexOf("let storedVisited", helperStart);
  assert.ok(helperStart >= 0 && helperEnd > helperStart, "expected guarded secret-letter storage helpers");
  const helperSource = index.slice(helperStart, helperEnd);
  const blockedWindow = {};
  Object.defineProperty(blockedWindow, "localStorage", {
    get() { throw new Error("Storage access is blocked"); },
  });
  const context = vm.createContext({ window: blockedWindow });
  vm.runInContext(
    helperSource + `
      if (readLetterStorage("gorizont-letter-cycle-version") !== "2") {
        removeLetterStorage("gorizont-letter-discovered");
        removeLetterStorage("gorizont-visited-counselors");
        writeLetterStorage("gorizont-letter-cycle-version", "2");
      }
      this.savedVersion = readLetterStorage("gorizont-letter-cycle-version");
      this.visited = JSON.parse(readLetterStorage("gorizont-visited-counselors", "[]"));
    `,
    context,
  );
  assert.equal(context.savedVersion, null);
  assert.deepEqual(Array.from(context.visited), []);
});

test("secret letter silently submits the Yandex achievement event; global unlock toast owns feedback", () => {
  assert.match(index, /function submitLetterAchievement\(\)/);
  assert.match(index, /await import\(moduleUrl\)/);
  assert.match(index, /tracker\.track\('letter_opened','letter-opened-once-v1'\)/);
  assert.doesNotMatch(index, /mysteryLetterAchievementStatus|Сохраняем достижение|Событие сохранено в очереди/);
  assert.match(index, /submitLetterAchievement\(\);/);
});

test("secret letter achievement event is connected from the page to the Yandex economy allowlist and catalog", () => {
  assert.ok(index.includes("tracker.track('letter_opened','letter-opened-once-v1')"));
  assert.ok(achievementCatalog.includes('makeAchievement("letter_from_nowhere"'));
  assert.ok(achievementCatalog.includes('"letter_opened"'));
  assert.ok(economyRepository.includes('"letter_opened"'));
});


test("legacy game reward entry points are Yandex-only and cannot double-submit map hunt", async () => {
  const dailyRewards = await read("daily-game-rewards.js");
  const mapRewards = await read("map-hunt-rewards.js");
  assert.match(dailyRewards, /getYandexGameRewards/);
  assert.match(dailyRewards, /rewards\.complete\(gameSlug, score, \[\]\)/);
  assert.doesNotMatch(dailyRewards, /supabase|SUPABASE|esm\.sh\/@supabase/i);
  assert.doesNotMatch(mapRewards, /addEventListener|supabase|SUPABASE|fetch\(/i);
  assert.match(rewardModule, /addEventListener\("gorizont:map-hunt-completed"/);
});
