import test from "node:test";
import assert from "node:assert/strict";
import { access } from "node:fs/promises";
import { ACHIEVEMENT_CATALOG, normalizeAchievement } from "./achievement-catalog.js";

test("static achievement catalog has all 30 named entries and existing icons", async () => {
  assert.equal(ACHIEVEMENT_CATALOG.length, 30);
  assert.equal(new Set(ACHIEVEMENT_CATALOG.map(item => item.code)).size, 30);
  for (const item of ACHIEVEMENT_CATALOG) {
    assert.ok(item.name, `${item.code} needs a real name`);
    assert.ok(item.description, `${item.code} needs a condition description`);
    assert.ok(item.event, `${item.code} needs an event key`);
    assert.ok(item.thresholds.length, `${item.code} needs a threshold`);
    await access(new URL(`./${item.icon_path}`, import.meta.url));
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
