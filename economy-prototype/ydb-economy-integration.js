import assert from "node:assert/strict";
import { randomUUID, randomBytes } from "node:crypto";
import { Driver } from "@ydbjs/core";
import { EnvironCredentialsProvider } from "@ydbjs/auth/environ";
import { query } from "@ydbjs/query";
import { Uuid } from "@ydbjs/value/primitive";
import { createYdbEconomyRepository } from "./ydb-economy-repository.js";

const connectionString = process.env.YDB_CONNECTION_STRING;
if (!connectionString) throw new Error("YDB_CONNECTION_STRING is required");
if (!process.env.YDB_ACCESS_TOKEN_CREDENTIALS) throw new Error("YDB_ACCESS_TOKEN_CREDENTIALS is required");

const credentialsProvider = new EnvironCredentialsProvider(connectionString);
const driver = new Driver(connectionString, {
  credentialsProvider,
  secureOptions: credentialsProvider.secureOptions,
});

const participantId = randomUUID();
const gameId = randomUUID();
const adminId = randomUUID();
const suffix = randomBytes(8).toString("hex");
const username = "ci_economy_" + suffix;
const nickname = "CI Economy " + suffix;
const now = new Date();
const fixtureKeys = [];

try {
  await driver.ready();
  const sql = query(driver);
  const repository = createYdbEconomyRepository(sql);

  await sql`
    INSERT INTO participants
      (id, full_name, nickname, username, status, created_at,
       must_change_password, temporary_password_expires_at,
       temporary_password_claimed_at, avatar_url, avatar_config, access_role)
    VALUES
      (${new Uuid(participantId)}, ${"CI Economy Participant"}, ${nickname},
       ${username}, ${"active"}, ${now}, ${false}, NULL, NULL,
       NULL, ${"{}"}, ${"participant"})
  `;
  await sql`
    INSERT INTO games
      (id, slug, name, description, reward_points, is_active, created_at)
    VALUES
      (${new Uuid(gameId)}, ${"backpack"}, ${"CI Backpack"},
       ${"Synthetic integration fixture"}, ${20}, ${true}, ${now})
  `;
  await sql`
    INSERT INTO point_transactions
      (id, participant_id, amount, transaction_type, description,
       idempotency_key, created_by, created_at, wallet_type)
    VALUES
      (${new Uuid(randomUUID())}, ${new Uuid(participantId)}, ${100},
       ${"adjustment"}, ${"CI synthetic opening balance"}, ${"ci-opening-" + suffix},
       ${new Uuid(adminId)}, ${now}, ${"regular"})
  `;

  const penaltyCalls = [
    repository.deductRegularPoints({
      participantId, adminId, amount: 80, idempotencyKey: "ci-penalty-a-" + suffix,
      transactionId: randomUUID(), now,
    }),
    repository.deductRegularPoints({
      participantId, adminId, amount: 80, idempotencyKey: "ci-penalty-b-" + suffix,
      transactionId: randomUUID(), now,
    }),
  ];
  const penaltyResults = await Promise.allSettled(penaltyCalls);
  const penaltySuccesses = penaltyResults.filter(x => x.status === "fulfilled");
  const penaltyFailures = penaltyResults.filter(x => x.status === "rejected");
  assert.equal(penaltySuccesses.length, 1, "only one concurrent 80-point penalty may succeed");
  assert.equal(penaltyFailures.length, 1, "the competing penalty must be rejected");
  const penaltyFailure = penaltyFailures[0].reason;
  assert.ok(penaltyFailure, "competing penalty must fail");
  console.log("Concurrent penalty loser:", penaltyFailure?.code ?? "no-code", penaltyFailure?.message ?? String(penaltyFailure));
  const [penaltyBalanceRows] = await sql`
    SELECT COALESCE(SUM(amount), 0) AS balance
    FROM point_transactions
    WHERE participant_id = ${new Uuid(participantId)} AND wallet_type = ${"regular"}
  `;
  assert.equal(Number(penaltyBalanceRows?.[0]?.balance), 20, "concurrent penalties must not overspend");

  const firstKey = "ci-game-complete-" + suffix;
  fixtureKeys.push(firstKey);
  const first = await repository.awardDailyGame({
    participantId, gameId, gameSlug: "backpack", score: 16,
    idempotencyKey: firstKey, resultId: randomUUID(),
    rewardId: randomUUID(), transactionId: randomUUID(),
    rewardDate: new Intl.DateTimeFormat("en-CA", {
      timeZone: "Europe/Moscow", year: "numeric", month: "2-digit", day: "2-digit",
    }).format(now),
    now,
  });
  assert.equal(first.pointsAwarded, 20);
  assert.equal(first.duplicate, false);

  const repeated = await repository.awardDailyGame({
    participantId, gameId, gameSlug: "backpack", score: 16,
    idempotencyKey: firstKey, resultId: randomUUID(),
    rewardId: randomUUID(), transactionId: randomUUID(),
    rewardDate: new Intl.DateTimeFormat("en-CA", {
      timeZone: "Europe/Moscow", year: "numeric", month: "2-digit", day: "2-digit",
    }).format(now),
    now,
  });
  assert.equal(repeated.duplicate, true);
  assert.equal(repeated.pointsAwarded, 20);

  const secondKey = "ci-game-second-" + suffix;
  fixtureKeys.push(secondKey);
  const secondCompletion = await repository.awardDailyGame({
    participantId, gameId, gameSlug: "backpack", score: 16,
    idempotencyKey: secondKey, resultId: randomUUID(),
    rewardId: randomUUID(), transactionId: randomUUID(),
    rewardDate: new Intl.DateTimeFormat("en-CA", {
      timeZone: "Europe/Moscow", year: "numeric", month: "2-digit", day: "2-digit",
    }).format(now),
    now,
  });
  assert.equal(secondCompletion.pointsAwarded, 0);
  assert.equal(secondCompletion.alreadyClaimedToday, true);

  const [balanceRows] = await sql`
    SELECT COALESCE(SUM(amount), 0) AS balance
    FROM point_transactions
    WHERE participant_id = ${new Uuid(participantId)} AND wallet_type = ${"regular"}
  `;
  assert.equal(Number(balanceRows?.[0]?.balance), 40);

  console.log(JSON.stringify({
    integration: "passed",
    fixture: "synthetic participant and game only",
    concurrent_penalties: "one accepted, one rejected; no overspend",
    repeated_game_request: "no duplicate result or reward",
    second_same_day_completion: "result accepted, reward not duplicated",
    regular_wallet_balance: 40,
    production_data_touched: false,
  }));
} finally {
  try {
    const sql = query(driver);
    const participant = new Uuid(participantId);
    await sql`DELETE FROM operation_idempotency WHERE participant_id = ${participant}`;
    await sql`DELETE FROM daily_reward_claims WHERE participant_id = ${participant}`;
    await sql`DELETE FROM game_daily_rewards WHERE participant_id = ${participant}`;
    await sql`DELETE FROM point_transactions WHERE participant_id = ${participant}`;
    await sql`DELETE FROM game_results WHERE participant_id = ${participant}`;
    await sql`DELETE FROM games WHERE id = ${new Uuid(gameId)}`;
    await sql`DELETE FROM participants WHERE id = ${participant}`;
  } finally {
    await driver.close();
  }
}
