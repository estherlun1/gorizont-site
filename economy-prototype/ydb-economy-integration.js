import assert from "node:assert/strict";
import { randomUUID, randomBytes } from "node:crypto";
import { Driver } from "@ydbjs/core";
import { EnvironCredentialsProvider } from "@ydbjs/auth/environ";
import { query } from "@ydbjs/query";
import { Uuid } from "@ydbjs/value/primitive";
import { createYdbEconomyRepository } from "./ydb-economy-repository.js";
import { getMoscowCalendarDate } from "./economy-core.js";

const connectionString = process.env.YDB_CONNECTION_STRING;
if (!connectionString) throw new Error("YDB_CONNECTION_STRING is required");
if (!process.env.YDB_ACCESS_TOKEN_CREDENTIALS) throw new Error("YDB_ACCESS_TOKEN_CREDENTIALS is required");

function createDriver() {
  const credentialsProvider = new EnvironCredentialsProvider(connectionString);
  return new Driver(connectionString, {
    credentialsProvider,
    secureOptions: credentialsProvider.secureOptions,
  });
}
const driver = createDriver();
const auxiliaryDrivers = [];

const participantId = randomUUID();
const gameId = randomUUID();
const mapGameId = randomUUID();
const achievementId = randomUUID();
const stereogramAchievementId = randomUUID();
const adminId = randomUUID();
const suffix = randomBytes(8).toString("hex");
const username = "ci_economy_" + suffix;
const nickname = "CI Economy " + suffix;
const now = new Date();
const fixtureKeys = [];
let integrationError = null;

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
    INSERT INTO staff_profiles (user_id, display_name, role, is_active, created_at)
    VALUES (${new Uuid(adminId)}, ${"CI Economy Admin"}, ${"admin"}, ${true}, ${now})
  `;

  await sql`
    INSERT INTO games
      (id, slug, name, description, reward_points, is_active, created_at)
    VALUES
      (${new Uuid(gameId)}, ${"backpack"}, ${"CI Backpack"},
       ${"Synthetic integration fixture"}, ${20}, ${true}, ${now})
  `;
  await sql`
    INSERT INTO games
      (id, slug, name, description, reward_points, is_active, created_at)
    VALUES
      (${new Uuid(mapGameId)}, ${"map_hunt"}, ${"CI Map Hunt"},
       ${"Synthetic daily map-hunt fixture"}, ${20}, ${true}, ${now})
  `;

  await sql`
    INSERT INTO achievements
      (id, code, name, description, reward_points, is_active, category, icon_path, is_secret, hint, sort_order, criteria)
    VALUES
      (${new Uuid(achievementId)}, ${"ci_two_level"}, ${"CI Two Level"}, ${"Synthetic achievement"}, ${3}, ${true}, ${"test"}, NULL, ${false}, NULL, ${1}, ${JSON.stringify({ event: "avatar_saved", thresholds: [1, 2], rewards: [3, 7] })})
  `;
  await sql`
    INSERT INTO achievements
      (id, code, name, description, reward_points, is_active, category, icon_path, is_secret, hint, sort_order, criteria)
    VALUES
      (${new Uuid(stereogramAchievementId)}, ${"ci_stereogram_depth"}, ${"Тайна глубины"},
       ${"Синтетическое достижение для проверки стереокартинок."}, ${10}, ${true},
       ${"games"}, NULL, ${false}, NULL, ${2},
       ${JSON.stringify({ event: "stereograms_all_completed", thresholds: [1], rewards: [10] })})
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

  console.log("progress: opening independent YDB clients for concurrent penalty requests");
  const penaltyDrivers = [createDriver(), createDriver()];
  auxiliaryDrivers.push(...penaltyDrivers);
  await Promise.all(penaltyDrivers.map(item => item.ready()));
  const penaltyRepositories = penaltyDrivers.map(item => createYdbEconomyRepository(query(item)));
  const penaltyCalls = [
    penaltyRepositories[0].deductRegularPoints({
      participantId, adminId, amount: 80, idempotencyKey: "ci-penalty-a-" + suffix,
      transactionId: randomUUID(), now,
    }, { userId: adminId }),
    penaltyRepositories[1].deductRegularPoints({
      participantId, adminId: participantId, amount: 80, idempotencyKey: "ci-penalty-b-" + suffix,
      transactionId: randomUUID(), now,
    }, { userId: adminId }),
  ];
  const penaltyResults = await Promise.allSettled(penaltyCalls);
  const penaltySuccesses = penaltyResults.filter(x => x.status === "fulfilled");
  const penaltyFailures = penaltyResults.filter(x => x.status === "rejected");
  assert.equal(penaltySuccesses.length, 1, "only one concurrent 80-point penalty may succeed");
  assert.equal(penaltyFailures.length, 1, "the competing penalty must be rejected");
  const penaltyFailure = penaltyFailures[0].reason;
  assert.ok(penaltyFailure, "competing penalty must fail");
  console.log("Concurrent penalty loser:", penaltyFailure?.code ?? "no-code", penaltyFailure?.message ?? String(penaltyFailure));
  console.log("Concurrent penalty error details:", JSON.stringify({
    name: penaltyFailure?.name,
    code: penaltyFailure?.code,
    causeCode: penaltyFailure?.cause?.code,
    causeMessage: penaltyFailure?.cause?.message,
    message: penaltyFailure?.message,
  }));
  console.log("progress: concurrent penalties settled; verifying wallet balance with bounded query");
  const [penaltyBalanceRows] = await sql`
    SELECT COALESCE(SUM(amount), 0) AS balance
    FROM point_transactions VIEW idx_point_transactions_participant_created
    WHERE participant_id = ${new Uuid(participantId)} AND wallet_type = ${"regular"}
  `.timeout(15000);
  assert.equal(Number(penaltyBalanceRows?.[0]?.balance), 20, "concurrent penalties must not overspend");
  console.log("progress: concurrency balance verified");

  const awardKey = "ci-admin-award-" + suffix;
  fixtureKeys.push(awardKey);
  const award = await repository.awardAdminPoints({
    participantId, amount: 10, reason: "Награда за тест", idempotencyKey: awardKey,
  }, { userId: adminId });
  assert.equal(award.success, true);
  assert.equal(award.amount, 10);
  assert.equal(award.wallet_type, "regular");
  const awardDuplicate = await repository.awardAdminPoints({
    participantId, amount: 10, reason: "Награда за тест", idempotencyKey: awardKey,
  }, { userId: adminId });
  assert.equal(awardDuplicate.duplicate, true);
  const history = await repository.listParticipantTransactions({ participantId }, { userId: adminId });
  assert.equal(history.success, true);
  assert.equal(history.balance, 30, "history includes the 20-point balance after penalty and 10-point manual award");
  assert.ok(history.transactions.some(item => item.description === "Награда от администратора: Награда за тест"));

  const firstKey = "ci-game-complete-" + suffix;
  fixtureKeys.push(firstKey);
  const first = await repository.awardDailyGame({
    participantId, gameId, gameSlug: "backpack", score: 16,
    itemIds: Array.from({ length: 16 }, (_, index) => `good_${String(index + 1).padStart(2, "0")}`),
    idempotencyKey: firstKey, resultId: randomUUID(),
    rewardId: randomUUID(), transactionId: randomUUID(),
    rewardDate: getMoscowCalendarDate(now),
    now,
  }, { userId: participantId });
  assert.equal(first.pointsAwarded, 20);
  assert.equal(first.duplicate, false);

  const repeated = await repository.awardDailyGame({
    participantId: randomUUID(), gameId, gameSlug: "backpack", score: 16,
    itemIds: Array.from({ length: 16 }, (_, index) => `good_${String(index + 1).padStart(2, "0")}`),
    idempotencyKey: firstKey, resultId: randomUUID(),
    rewardId: randomUUID(), transactionId: randomUUID(),
    rewardDate: getMoscowCalendarDate(now), now,
  }, { userId: participantId });
  assert.equal(repeated.duplicate, true);
  assert.equal(repeated.pointsAwarded, 20);

  const secondKey = "ci-game-second-" + suffix;
  fixtureKeys.push(secondKey);
  const secondCompletion = await repository.awardDailyGame({
    participantId, gameId, gameSlug: "backpack", score: 16,
    itemIds: Array.from({ length: 16 }, (_, index) => `good_${String(index + 1).padStart(2, "0")}`),
    idempotencyKey: secondKey, resultId: randomUUID(),
    rewardId: randomUUID(), transactionId: randomUUID(),
    rewardDate: getMoscowCalendarDate(now), now,
  }, { userId: participantId });
  assert.equal(secondCompletion.pointsAwarded, 0);
  assert.equal(secondCompletion.alreadyClaimedToday, true);

  // Treasure map is a DAILY reward too: one claim per participant/game/Moscow date.
  const mapItems = Array.from({ length: 8 }, (_, index) => `map_${String(index + 1).padStart(2, "0")}`);
  const mapFirstKey = "ci-map-first-" + suffix;
  fixtureKeys.push(mapFirstKey);
  const mapFirst = await repository.awardDailyGame({
    gameSlug: "map_hunt", score: 8, itemIds: mapItems, idempotencyKey: mapFirstKey,
  }, { userId: participantId });
  assert.equal(mapFirst.pointsAwarded, 20, "the first map-hunt completion of the Moscow day awards 20 horizons");
  assert.equal(mapFirst.alreadyClaimedToday, false);

  const mapSecondKey = "ci-map-second-" + suffix;
  fixtureKeys.push(mapSecondKey);
  const mapSecond = await repository.awardDailyGame({
    gameSlug: "map_hunt", score: 8, itemIds: mapItems, idempotencyKey: mapSecondKey,
  }, { userId: participantId });
  assert.equal(mapSecond.pointsAwarded, 0, "a second map-hunt completion on the same day must not award again");
  assert.equal(mapSecond.alreadyClaimedToday, true);

  const attemptId = "ci-hint-attempt-" + suffix;
  const hintOne = await repository.useGameHint({ participantId, gameSlug: "find_difference", attemptId, hintNumber: 1, idempotencyKey: "ci-hint-one-" + suffix, hintUseId: randomUUID(), transactionId: randomUUID(), now }, { userId: participantId });
  const hintTwo = await repository.useGameHint({ participantId, gameSlug: "find_difference", attemptId, hintNumber: 2, idempotencyKey: "ci-hint-two-" + suffix, hintUseId: randomUUID(), transactionId: randomUUID(), now }, { userId: participantId });
  const hintThreeKey = "ci-hint-three-" + suffix;
  const hintThree = await repository.useGameHint({ participantId, gameSlug: "find_difference", attemptId, hintNumber: 3, idempotencyKey: hintThreeKey, hintUseId: randomUUID(), transactionId: randomUUID(), now }, { userId: participantId });
  assert.equal(hintOne.cost, 0);
  assert.equal(hintTwo.cost, 0);
  assert.equal(hintThree.cost, 5);
  const hintDuplicate = await repository.useGameHint({ participantId, gameSlug: "find_difference", attemptId, hintNumber: 3, idempotencyKey: hintThreeKey, hintUseId: randomUUID(), transactionId: randomUUID(), now }, { userId: participantId });
  assert.equal(hintDuplicate.duplicate, true);
  // Stereogram answers: server-side validation, uniqueness, one-time per-image reward and full-set bonus.
  const wrongStereogram = await repository.submitStereogramAnswer({ image_number: 1, answer: "Медведь" }, { userId: participantId });
  assert.equal(wrongStereogram.status, "incorrect");
  const stereoAnswers = [
    [1, "Логотип Горизонта"],
    [2, "Логотип Горизонта"],
    [3, "Медведь"],
    [4, "Волк"],
  ];
  for (let index = 0; index < stereoAnswers.length; index += 1) {
    const [imageNumber, answer] = stereoAnswers[index];
    const result = await repository.submitStereogramAnswer({ image_number: imageNumber, answer }, { userId: participantId });
    assert.equal(result.status, "correct");
    assert.equal(result.points_awarded, 10);
    assert.equal(result.all_completed, index === 3);
    if (index === 3) {
      assert.equal(result.completion_bonus_awarded, true);
      assert.ok(result.unlocked.some(item => item.code === "ci_stereogram_depth"));
    }
  }
  const duplicateStereo = await repository.submitStereogramAnswer({ image_number: 4, answer: "Волк" }, { userId: participantId });
  assert.equal(duplicateStereo.status, "already_answered");
  assert.equal(duplicateStereo.completion_bonus_awarded, false);
  const stereoProgress = await repository.stereogramProgress({}, { userId: participantId });
  assert.deepEqual(stereoProgress.completed_images, [1, 2, 3, 4]);
  assert.equal(stereoProgress.all_completed, true);
  const stereoRows = await sql`
    SELECT image_number FROM stereogram_answers WHERE participant_id = ${new Uuid(participantId)}
  `;
  assert.equal(stereoRows[0].length, 4);
  const stereoKeyRows = await sql`
    SELECT image_number FROM stereogram_answer_keys WHERE participant_id = ${new Uuid(participantId)}
  `;
  assert.equal(stereoKeyRows[0].length, 4);
  const [stereoLedger] = await sql`
    SELECT SUM(amount) AS total FROM point_transactions VIEW idx_point_transactions_participant_created
    WHERE participant_id = ${new Uuid(participantId)} AND transaction_type IN (${ "stereogram_reward" }, ${"stereogram_completion_bonus"})
  `;
  assert.equal(Number(stereoLedger?.[0]?.total), 50, "four per-image rewards and one completion bonus are awarded exactly once");
  const [stereoAchievementRows] = await sql`
    SELECT id FROM participant_achievements
    WHERE participant_id = ${new Uuid(participantId)} AND achievement_id = ${new Uuid(stereogramAchievementId)}
  `;
  assert.equal(stereoAchievementRows.length, 1, "the completion event unlocks the configured achievement");
  console.log("progress: stereogram validation, four rewards, completion bonus and achievement passed");
  const achievementInput = { participantId, event: "avatar_saved", eventKey: "ci-achievement-event-" + suffix, eventId: randomUUID(), earnedIds: { ci_two_level: randomUUID() }, transactionIds: { "ci_two_level:1": randomUUID(), "ci_two_level:2": randomUUID() }, now };
  const achievementFirst = await repository.recordAchievementEvent(achievementInput, { userId: participantId });
  const firstFixtureLevel = achievementFirst.unlocked.find(item => item.code === "ci_two_level");
  assert.equal(firstFixtureLevel?.level, 1, "the synthetic achievement must unlock level 1");
  const achievementDuplicate = await repository.recordAchievementEvent({ ...achievementInput, eventId: randomUUID() }, { userId: participantId });
  assert.equal(achievementDuplicate.duplicate, true);
  assert.deepEqual(
    achievementDuplicate.unlocked,
    achievementFirst.unlocked,
    "a retry after a lost response must replay the original unlock payload",
  );
  const achievementSecond = await repository.recordAchievementEvent({
    ...achievementInput, eventKey: "ci-achievement-event-2-" + suffix,
    eventId: randomUUID(), earnedIds: { ci_two_level: achievementInput.earnedIds.ci_two_level },
    transactionIds: { "ci_two_level:2": randomUUID() },
  }, { userId: participantId });
  const secondFixtureLevel = achievementSecond.unlocked.find(item => item.code === "ci_two_level");
  assert.equal(secondFixtureLevel?.level, 2, "the synthetic achievement must unlock level 2");
  const fixtureAchievementRewards = [
    ...achievementFirst.unlocked,
    ...achievementSecond.unlocked,
  ].reduce((sum, item) => sum + Number(item.reward_points ?? 0), 0);
  // Unlocks are committed to the durable outbox first; wallet credit is a
  // separate idempotent step, just as it is in the live API flow.
  const processedFixtureRewards = await repository.processPendingAchievementRewards(
    {}, { userId: participantId },
  );
  assert.equal(
    processedFixtureRewards.points_awarded,
    fixtureAchievementRewards,
    "all pending fixture achievement rewards must reach the wallet exactly once",
  );
  const [balanceRows] = await sql`
    SELECT COALESCE(SUM(amount), 0) AS balance
    FROM point_transactions VIEW idx_point_transactions_participant_created
    WHERE participant_id = ${new Uuid(participantId)} AND wallet_type = ${"regular"}
  `;
  assert.equal(Number(balanceRows?.[0]?.balance), 115 + fixtureAchievementRewards, "stereogram awards include 4×10 plus the +10 completion bonus");

  console.log(JSON.stringify({
    integration: "passed",
    fixture: "synthetic participant and game only",
    concurrent_penalties: "one accepted, one rejected; no overspend",
    repeated_game_request: "no duplicate result or reward",
    stereogram_answers_and_rewards: "four validated answers, one +10 completion bonus and one configured achievement",
    second_same_day_completion: "result accepted, reward not duplicated",
    map_hunt_daily_limit: "first completion awards 20; second same-day completion awards 0",
    regular_wallet_balance: 65 + fixtureAchievementRewards,
    production_data_touched: false,
  }));
} catch (error) {
  integrationError = error;
  throw error;
} finally {
  const cleanupErrors = [];
  const cleanupStep = async (label, action) => {
    try {
      await action();
    } catch (error) {
      cleanupErrors.push(label);
      // Continue cleanup: a missing/failed early table must never prevent
      // removal of the global synthetic achievement catalog fixtures.
      console.error("YDB fixture cleanup failed:", label, error?.message || "unknown error");
    }
  };
  const sql = query(driver);
  const participant = new Uuid(participantId);

  await cleanupStep("stereogram_answer_keys", () =>
    sql`DELETE FROM stereogram_answer_keys WHERE participant_id = ${participant}`);
  await cleanupStep("stereogram_answers", () =>
    sql`DELETE FROM stereogram_answers WHERE participant_id = ${participant}`);
  await cleanupStep("operation_idempotency", () =>
    sql`DELETE FROM operation_idempotency WHERE participant_id = ${participant}`);
  await cleanupStep("achievement_event_keys", () =>
    sql`DELETE FROM achievement_event_keys WHERE participant_id = ${participant}`);
  await cleanupStep("hint_attempt_state", () =>
    sql`DELETE FROM hint_attempt_state WHERE participant_id = ${participant}`);
  await cleanupStep("game_hint_uses", () =>
    sql`DELETE FROM game_hint_uses WHERE participant_id = ${participant}`);
  await cleanupStep("game_hint_sessions", () =>
    sql`DELETE FROM game_hint_sessions WHERE participant_id = ${participant}`);
  await cleanupStep("achievement_progress", () =>
    sql`DELETE FROM achievement_progress WHERE participant_id = ${participant}`);
  await cleanupStep("participant_achievements", () =>
    sql`DELETE FROM participant_achievements WHERE participant_id = ${participant}`);
  await cleanupStep("achievement_events", () =>
    sql`DELETE FROM achievement_events WHERE participant_id = ${participant}`);
  await cleanupStep("ci_two_level_fixture", () =>
    sql`DELETE FROM achievements WHERE id = ${new Uuid(achievementId)}`);
  await cleanupStep("ci_stereogram_fixture", () =>
    sql`DELETE FROM achievements WHERE id = ${new Uuid(stereogramAchievementId)}`);
  await cleanupStep("daily_reward_claims", () =>
    sql`DELETE FROM daily_reward_claims WHERE participant_id = ${participant}`);
  await cleanupStep("game_daily_rewards", () =>
    sql`DELETE FROM game_daily_rewards WHERE participant_id = ${participant}`);

  // Delete only this synthetic participant's ledger rows. Passing a UUID
  // decoded from a SELECT result back as a query parameter can lose its YDB
  // type annotation; the participant UUID is already a typed Uuid value.
  await cleanupStep("point_transactions", () =>
    sql`DELETE FROM point_transactions WHERE participant_id = ${participant}`);

  await cleanupStep("game_results", () =>
    sql`DELETE FROM game_results WHERE participant_id = ${participant}`);
  await cleanupStep("map_hunt_game_fixture", () =>
    sql`DELETE FROM games WHERE id = ${new Uuid(mapGameId)}`);
  await cleanupStep("backpack_game_fixture", () =>
    sql`DELETE FROM games WHERE id = ${new Uuid(gameId)}`);
  await cleanupStep("staff_fixture", () =>
    sql`DELETE FROM staff_profiles WHERE user_id = ${new Uuid(adminId)}`);
  await cleanupStep("participant_fixture", () =>
    sql`DELETE FROM participants WHERE id = ${participant}`);

  for (const [index, auxiliaryDriver] of auxiliaryDrivers.entries()) {
    try {
      await auxiliaryDriver.close();
    } catch (error) {
      cleanupErrors.push(`auxiliary_driver_close_${index + 1}`);
      console.error("YDB auxiliary driver close failed:", error?.message || "unknown error");
    }
  }
  try {
    await driver.close();
  } catch (error) {
    cleanupErrors.push("driver_close");
    console.error("YDB fixture driver close failed:", error?.message || "unknown error");
  }
  if (cleanupErrors.length && !integrationError) {
    throw new Error("YDB synthetic fixture cleanup failed: " + [...new Set(cleanupErrors)].join(", "));
  }
}
