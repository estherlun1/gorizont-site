import test from "node:test";
import assert from "node:assert/strict";
import { access } from "node:fs/promises";
import { ACHIEVEMENT_CATALOG, normalizeAchievement, normalizeAchievementList } from "./achievement-catalog.js";

test("static achievement catalog has all 30 active named entries and existing icons", async () => {
  assert.equal(ACHIEVEMENT_CATALOG.length, 30);
  assert.ok(!ACHIEVEMENT_CATALOG.some(item => item.code === "maze_first"), "inactive maze_first must not be shown");
  assert.equal(new Set(ACHIEVEMENT_CATALOG.map(item => item.code)).size, 30);
  for (const item of ACHIEVEMENT_CATALOG) {
    assert.ok(item.name, `${item.code} needs a real name`);
    assert.ok(item.description, `${item.code} needs a condition description`);
    assert.ok(item.event, `${item.code} needs an event key`);
    assert.ok(item.thresholds.length, `${item.code} needs a threshold`);
    await access(new URL(`./${item.icon_path}`, import.meta.url));
  }
});

test("the four secret achievements preserve their original one-time conditions", () => {
  const secrets = new Map(ACHIEVEMENT_CATALOG.filter(item => item.secret).map(item => [item.code, item]));
  const expected = new Map([
    ["backpack_wrong_item", ["backpack_forbidden_attempt", 5]],
    ["letter_from_nowhere", ["letter_opened", 10]],
    ["curiosity_fires", ["fires_button_clicked", 10]],
    ["maze_recovery", ["maze_recovery", 10]],
  ]);
  assert.equal(secrets.size, expected.size);
  for (const [code, [event, reward]] of expected) {
    const item = secrets.get(code);
    assert.ok(item, "missing secret achievement " + code);
    assert.equal(item.event, event);
    assert.deepEqual(item.thresholds, [1]);
    assert.equal(item.reward_points, reward);
    assert.ok(item.hint, code + " must keep its discovery hint");
  }
});

test("static metadata restores real map and secret achievement cards while preserving YDB progress", () => {
  const map = normalizeAchievement({
    code: "map_first_item", name: null, icon_path: null, progress: 3,
    unlocked: false, reward_points: 5, thresholds: [1],
  });
  assert.equal(map.name, "Первый след");
  assert.equal(map.icon_path, "assets/achievements/first-trace.png");
  assert.equal(map.progress, 3);

  const lockedLetter = normalizeAchievement({ code: "letter_from_nowhere", name: "", unlocked: false });
  assert.equal(lockedLetter.name, "Секретное достижение");
  assert.equal(lockedLetter.description, "Кажется, кто-то оставил тебе послание…");
  assert.equal(lockedLetter.icon_path, "assets/achievements/letter-from-nowhere.png");

  const unlockedLetter = normalizeAchievement({ code: "letter_from_nowhere", unlocked: true, level: 1 });
  assert.equal(unlockedLetter.name, "Письмо из ниоткуда");
  assert.equal(unlockedLetter.description, "Открой письмо, которое появится после знакомства со всеми вожатыми.");
  assert.equal(unlockedLetter.reward_points, 10);
});

test("full ordered achievement response without codes recovers real card names and icons", () => {
  const records = ACHIEVEMENT_CATALOG.map((_, index) => ({ progress: index, unlocked: index === 3, level: index === 3 ? 1 : 0 }));
  const normalized = normalizeAchievementList(records);
  assert.equal(normalized.length, 30);
  assert.equal(normalized[0].name, "Первый поход");
  assert.equal(normalized[0].icon_path, "assets/achievements/first-expedition.png");
  assert.equal(normalized[3].name, "Первый след");
  assert.equal(normalized[3].progress, 3);
  assert.equal(normalized[16].name, "Секретное достижение");
  assert.equal(normalized[16].icon_path, "assets/achievements/letter-from-nowhere.png");
});

test("complete catalog response fills only missing per-row codes by stable catalog order", () => {
  const records = ACHIEVEMENT_CATALOG.map((item, index) => ({
    ...(index === 7 ? {} : { code: item.code }),
    progress: index,
    unlocked: false,
  }));
  const normalized = normalizeAchievementList(records);
  assert.equal(normalized.length, 30);
  assert.equal(normalized[7].code, ACHIEVEMENT_CATALOG[7].code);
  assert.equal(normalized[7].name, ACHIEVEMENT_CATALOG[7].name);
  assert.equal(normalized[7].icon_path, ACHIEVEMENT_CATALOG[7].icon_path);
  assert.equal(normalized[7].progress, 7);
});

test("achievement response with unknown codes does not silently assign catalog entries", () => {
  const normalized = normalizeAchievementList(Array.from({ length: 31 }, (_, index) => ({ code: `unexpected_${index}` })));
  assert.equal(normalized[0].name, undefined);
  assert.equal(normalized[0].code, "unexpected_0");
});

test("confirmed achievement ladders preserve first and repeat milestones independently", () => {
  const byCode = new Map(ACHIEVEMENT_CATALOG.map(item => [item.code, item]));
  assert.deepEqual(byCode.get("differences_all").thresholds, [1, 10, 25, 50]);
  assert.deepEqual(byCode.get("differences_all").rewards, [5, 5, 10, 15]);
  assert.deepEqual(byCode.get("difference_repeat").thresholds, [10, 25, 50]);
  assert.deepEqual(byCode.get("difference_repeat").rewards, [5, 10, 15]);
  assert.deepEqual(byCode.get("memory_first").thresholds, [1]);
  assert.deepEqual(byCode.get("memory_first").rewards, [5]);
  assert.deepEqual(byCode.get("memory_training").thresholds, [10, 25, 50]);
  assert.deepEqual(byCode.get("memory_first").thresholds, [1]);
  assert.deepEqual(byCode.get("memory_training").thresholds, [10, 25, 50]);
  assert.deepEqual(byCode.get("memory_training").rewards, [5, 10, 15]);
  assert.equal(byCode.get("differences_all").reward_points, 15);
  assert.equal(byCode.get("memory_first").reward_points, 5);
});
