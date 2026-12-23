import test from "node:test";
import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";

const source = await readFile(new URL("./ydb-achievement-recovery.js", import.meta.url), "utf8");

test("achievement recovery is hard-bound to the isolated Yandex test database and account", () => {
  assert.match(source, /etnofu6o1378vhl61mhlq|etnofu6o1378vhl61amp/);
  assert.match(source, /const username = "lunni"/);
  assert.match(source, /Refusing achievement recovery outside the isolated gorizont-test database/);
});

test("reported secret letter opening is recovered once with the same browser idempotency key", () => {
  assert.match(source, /const username = "lunni"/);
  assert.match(source, /const letterEventKey = "letter-opened-once-v1"/);
  assert.match(source, /event: "letter_opened"/);
  assert.match(source, /isUnlocked\(sql, participantId, "letter_from_nowhere"\)/);
  assert.match(source, /letter: letterRecovery/);
  assert.match(source, /extra_reward_issued: false/);
});

test("map recovery requires a completed 8-of-8 result and its existing 20-point reward", () => {
  assert.match(source, /completed = \$\{true\}/);
  assert.match(source, /score = \$\{8\}/);
  assert.match(source, /Number\(reward\.points_awarded\) === 20/);
  assert.match(source, /recovery-map-item:/);
  assert.match(source, /recovery-map-run:/);
  assert.match(source, /extra_game_reward_issued: false/);
  assert.doesNotMatch(source, /awardDailyGame\(/);
});

test("stereogram recovery requires all four persisted answer rows and suppresses duplicate bonus", () => {
  assert.match(source, /\[1,2,3,4\]\.every/);
  assert.match(source, /event: "stereograms_all_completed"/);
  assert.match(source, /\{ suppressReward: true \}/);
  assert.match(source, /extra_completion_bonus_issued: false/);
});

test("recovery reports the live state of all secret achievements", () => {
  assert.match(source, /is_secret = true/);
  assert.match(source, /active_secret_achievements: secretStatus/);
  assert.match(source, /matching_events:/);
});

test("recovery verifies profile achievements and the idempotent map achievement reward ledger", () => {
  assert.match(source, /socialRepository\.getOwnAchievements/);
  assert.match(source, /profile_achievements:/);
  assert.match(source, /achievement:.*map_complete/);
  assert.match(source, /ledger_found:/);
});
