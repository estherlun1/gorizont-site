import test from "node:test";
import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";

const source = await readFile(new URL("./game-rewards-yandex.js", import.meta.url), "utf8");
const match = source.match(/function resultMessage\(result\) \{[\s\S]*?\n  \}/);
assert.ok(match, "resultMessage function exists");
const resultMessage = new Function(match[0] + "; return resultMessage;")();

test("game reward message understands the YDB camelCase award response", () => {
  assert.equal(
    resultMessage({ pointsAwarded: 20, alreadyClaimedToday: false, duplicate: false }),
    "Отлично! Тебе начислено 20 горизонтиков! ⭐",
  );
});

test("game reward message understands legacy snake_case response and duplicate daily claim", () => {
  assert.equal(
    resultMessage({ points_awarded: 25, status: "awarded" }),
    "Отлично! Тебе начислено 25 горизонтиков! ⭐",
  );
  assert.match(
    resultMessage({ pointsAwarded: 0, alreadyClaimedToday: true }),
    /сегодня ты уже получил/,
  );
});

test("game reward and hint paths retry transient failures without replacing the idempotency key", () => {
  assert.match(source, /function retryWithSameKey\(action\)/);
  assert.match(source, /api\.completeDailyGame\(gameSlug, score, itemIds, idempotencyKey\)/);
  assert.match(source, /api\.useGameHint\(gameSlug, attemptId, hintNumber, idempotencyKey\)/);
  assert.match(source, /const delays = \[450, 1200\]/);
});
