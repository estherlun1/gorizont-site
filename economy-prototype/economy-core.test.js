import test from "node:test";
import assert from "node:assert/strict";
import {
  calculateWalletBalance,
  assertParticipantGameAccess,
  resolveWalletType,
  getAchievementLevel,
  getDailyReward,
  getHintCost,
  getMoscowCalendarDate,
  validateIdempotencyKey,
  validatePenalty,
  validateGameCompletionItems,
} from "./economy-core.js";

test("daily reward values preserve the current server rules", () => {
  assert.equal(getDailyReward("backpack", 16), 20);
  assert.equal(getDailyReward("map_hunt", 8), 20);
  assert.equal(getDailyReward("character_builder", 1), 10);
  assert.equal(getDailyReward("find_difference_4", 7), 25);
  assert.equal(getDailyReward("memory_easy", 5), 65);
  assert.equal(getDailyReward("memory_medium", 8), 75);
  assert.equal(getDailyReward("memory_hard", 10), 85);
  assert.equal(getDailyReward("maze", 10), 145);
});

test("invalid slugs and out-of-policy scores are rejected", () => {
  for (const [slug, score] of [
    ["backpack", 15], ["map_hunt", 9], ["find_difference_1", 6],
    ["memory_easy", 6], ["memory_medium", -1], ["maze", 11], ["unknown", 1],
  ]) {
    assert.throws(() => getDailyReward(slug, score), { code: "INVALID_GAME_RESULT" });
  }
  assert.throws(() => getDailyReward("maze", 1.5), TypeError);
});

test("daily reward date follows Europe/Moscow midnight, not UTC midnight", () => {
  assert.equal(getMoscowCalendarDate("2026-12-16T20:59:59.000Z"), "2026-12-16");
  assert.equal(getMoscowCalendarDate("2026-12-16T21:00:00.000Z"), "2026-12-17");
});

test("hint pricing matches free and paid tiers", () => {
  assert.deepEqual([1, 2, 3, 4, 5, 6, 12].map(getHintCost), [0, 0, 5, 5, 5, 10, 10]);
  assert.throws(() => getHintCost(0), TypeError);
});

test("regular and winter wallets are never mixed", () => {
  const ledger = [
    { amount: 100, wallet_type: "regular" },
    { amount: -15, wallet_type: "regular" },
    { amount: 50, wallet_type: "winter_test" },
    { amount: -5, wallet_type: "winter_test" },
  ];
  assert.equal(calculateWalletBalance(ledger, "regular"), 85);
  assert.equal(calculateWalletBalance(ledger, "winter_test"), 45);
});

test("penalty cannot exceed policy maximum or available balance", () => {
  assert.deepEqual(validatePenalty(25, 30), { valid: true, balanceAfter: 5 });
  assert.deepEqual(validatePenalty(31, 30), { valid: false, reason: "INSUFFICIENT_FUNDS" });
  assert.deepEqual(validatePenalty(100, 200), { valid: true, balanceAfter: 100 });
  assert.deepEqual(validatePenalty(101, 200), { valid: false, reason: "INVALID_AMOUNT" });
  assert.deepEqual(validatePenalty(1000, 1200), { valid: false, reason: "INVALID_AMOUNT" });
});

test("achievement progress can cross multiple configured levels once", () => {
  assert.equal(getAchievementLevel(0, [1, 10, 25, 50]), 0);
  assert.equal(getAchievementLevel(9, [1, 10, 25, 50]), 1);
  assert.equal(getAchievementLevel(10, [1, 10, 25, 50]), 2);
  assert.equal(getAchievementLevel(24, [1, 10, 25, 50]), 2);
  assert.equal(getAchievementLevel(25, [1, 10, 25, 50]), 3);
  assert.equal(getAchievementLevel(49, [1, 10, 25, 50]), 3);
  assert.equal(getAchievementLevel(50, [1, 10, 25, 50]), 4);
  assert.equal(getAchievementLevel(100, [1, 10, 25, 50]), 4);
  assert.throws(() => getAchievementLevel(5, [1, 1, 10]), TypeError);
});

test("idempotency keys obey server length requirements", () => {
  assert.equal(validateIdempotencyKey("request-123"), true);
  assert.equal(validateIdempotencyKey("short"), false);
  assert.equal(validateIdempotencyKey("x".repeat(129)), false);
  assert.equal(validateIdempotencyKey(null), false);
});


test("wallet selection exactly follows the active site access mode", () => {
  assert.equal(resolveWalletType("winter_test"), "winter_test");
  assert.equal(resolveWalletType("open_all"), "regular");
  assert.equal(resolveWalletType("closed_profile"), "regular");
  assert.equal(resolveWalletType(null), "regular");
});

test("game access follows closed and winter-test modes with staff bypass", () => {
  assert.doesNotThrow(() => assertParticipantGameAccess("open_all", "participant", false));
  assert.throws(() => assertParticipantGameAccess("closed_profile", "participant", false), { code: "SITE_CLOSED" });
  assert.throws(() => assertParticipantGameAccess("winter_test", "participant", false), { code: "WINTER_TEST_ACCESS_REQUIRED" });
  assert.doesNotThrow(() => assertParticipantGameAccess("winter_test", "winter_test", false));
  assert.doesNotThrow(() => assertParticipantGameAccess("closed_profile", "participant", true));
});


test("backpack and map completion require the exact unique item sets", () => {
  const backpack = Array.from({ length: 16 }, (_, index) => `good_${String(index + 1).padStart(2, "0")}`);
  const map = Array.from({ length: 8 }, (_, index) => `map_${String(index + 1).padStart(2, "0")}`);
  assert.equal(validateGameCompletionItems("backpack", backpack), true);
  assert.equal(validateGameCompletionItems("map_hunt", map), true);
  assert.throws(() => validateGameCompletionItems("backpack", backpack.slice(1)), { code: "INVALID_GAME_ITEMS" });
  assert.throws(() => validateGameCompletionItems("backpack", [...backpack.slice(1), "good_16"]), { code: "INVALID_GAME_ITEMS" });
  assert.throws(() => validateGameCompletionItems("map_hunt", [...map, "map_09"]), { code: "INVALID_GAME_ITEMS" });
  assert.equal(validateGameCompletionItems("maze", ["arbitrary"]), true);
});
