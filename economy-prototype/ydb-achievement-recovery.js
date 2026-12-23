import { Driver } from "@ydbjs/core";
import { EnvironCredentialsProvider } from "@ydbjs/auth/environ";
import { query } from "@ydbjs/query";
import { Uuid } from "@ydbjs/value/primitive";
import { createYdbEconomyRepository } from "./ydb-economy-repository.js";
import { createYdbSocialRepository } from "../auth-prototype/ydb-social-repository.js";

const connectionString = process.env.YDB_CONNECTION_STRING;
if (!connectionString ||
    !connectionString.includes("/ru-central1/b1g53umb1s30hr79mhlq/etnofu6o1378vhl61amp")) {
  throw new Error("Refusing achievement recovery outside the isolated gorizont-test database.");
}
if (!process.env.YDB_ACCESS_TOKEN_CREDENTIALS) {
  throw new Error("YDB_ACCESS_TOKEN_CREDENTIALS is required.");
}

const username = "lunni";
const credentialsProvider = new EnvironCredentialsProvider(connectionString);
const driver = new Driver(connectionString, {
  credentialsProvider,
  secureOptions: credentialsProvider.secureOptions,
});
const firstRow = result => result?.[0]?.[0] ?? null;
const asText = value => value == null ? null : value instanceof Uint8Array ? new TextDecoder().decode(value) : String(value);
const rows = result => result?.[0] ?? [];

async function isUnlocked(sql, participantId, code) {
  const definition = firstRow(await sql`
    SELECT id FROM achievements
    WHERE code = ${code} AND is_active = true LIMIT 1
  `);
  if (!definition) throw new Error("Active achievement definition is missing: " + code);
  const achievementId = new Uuid(String(definition.id));
  const earned = firstRow(await sql`
    SELECT id FROM participant_achievements
    WHERE participant_id = ${participantId}
      AND achievement_id = ${achievementId}
    LIMIT 1
  `);
  return Boolean(earned);
}

try {
  await driver.ready();
  const sql = query(driver);
  const repository = createYdbEconomyRepository(sql);
  const socialRepository = createYdbSocialRepository(sql);

  const participant = firstRow(await sql`
    SELECT id, status FROM participants WHERE username = ${username} LIMIT 1
  `);
  const participantStatus = asText(participant?.status);
  if (!participant || participantStatus !== "active") {
    throw new Error("The target participant account is not active.");
  }
  console.log("Verified active participant account; starting idempotent achievement repair.");
  const participantId = new Uuid(String(participant.id));
  const principal = { userId: String(participant.id) };
  // Exercise the same YDB query shape as the participant profile achievement tab.
  const profileAchievements = await socialRepository.getOwnAchievements({}, principal);

  // The original event key exists, but its achievement progress was not applied.
  // Replay under a dedicated repair key, and never issue the 10-point reward twice.
  const letterDefinition = firstRow(await sql`
    SELECT id, reward_points, criteria FROM achievements
    WHERE code = ${"letter_from_nowhere"} AND is_active = ${true}
    LIMIT 1
  `);
  if (!letterDefinition) throw new Error("Active secret letter achievement definition is missing.");
  const letterWasUnlocked = await isUnlocked(sql, participantId, "letter_from_nowhere");
  const letterEventKey = "letter-opened-once-v1";
  const existingLetterEventKey = firstRow(await sql`
    SELECT event_type FROM achievement_event_keys
    WHERE participant_id = ${participantId} AND event_key = ${letterEventKey}
    LIMIT 1
  `);
  const letterRewardIdempotencyKey =
    "achievement:" + String(participantId) + ":letter_from_nowhere:1";
  const priorLetterReward = firstRow(await sql`
    SELECT amount FROM point_transactions
    WHERE participant_id = ${participantId}
      AND idempotency_key = ${letterRewardIdempotencyKey}
    LIMIT 1
  `);
  let letterRecovery;
  if (letterWasUnlocked) {
    letterRecovery = {
      status: "already_unlocked",
      achievement_unlocked: true,
      reward_already_recorded: Boolean(priorLetterReward),
      extra_reward_issued: false,
    };
  } else {
    const repairEventKey = existingLetterEventKey
      ? "letter-opened-repair-v2"
      : letterEventKey;
    const existingRepairKey = firstRow(await sql`
      SELECT event_type FROM achievement_event_keys
      WHERE participant_id = ${participantId} AND event_key = ${repairEventKey}
      LIMIT 1
    `);
    let response = { unlocked: [], duplicate: Boolean(existingRepairKey) };
    if (!existingRepairKey) {
      response = await repository.recordAchievementEvent({
        event: "letter_opened",
        eventKey: repairEventKey,
      }, principal, { suppressReward: Boolean(priorLetterReward) });
    }
    const afterUnlocked = await isUnlocked(sql, participantId, "letter_from_nowhere");
    const verifiedLetterKey = firstRow(await sql`
      SELECT event_type FROM achievement_event_keys
      WHERE participant_id = ${participantId} AND event_key = ${repairEventKey}
      LIMIT 1
    `);
    const verifiedLetterEvent = firstRow(await sql`
      SELECT id FROM achievement_events
      WHERE participant_id = ${participantId}
        AND event_type = ${"letter_opened"}
        AND event_key = ${repairEventKey}
      LIMIT 1
    `);
    const verifiedLetterReward = firstRow(await sql`
      SELECT amount FROM point_transactions
      WHERE participant_id = ${participantId}
        AND idempotency_key = ${letterRewardIdempotencyKey}
      LIMIT 1
    `);
    const expectedLetterReward = Number(letterDefinition.reward_points ?? 0);
    const letterAchievementId = new Uuid(String(letterDefinition.id));
    const letterProgress = firstRow(await sql`
      SELECT progress, level FROM achievement_progress
      WHERE participant_id = ${participantId} AND achievement_id = ${letterAchievementId}
      LIMIT 1
    `);
    const letterEarned = firstRow(await sql`
      SELECT id, level FROM participant_achievements
      WHERE participant_id = ${participantId} AND achievement_id = ${letterAchievementId}
      LIMIT 1
    `);
    const letterCriteriaText = asText(letterDefinition.criteria);
    const letterCriteria = letterCriteriaText ? JSON.parse(letterCriteriaText) : letterDefinition.criteria;
    console.log("SECRET_LETTER_REPAIR_DIAGNOSTIC " + JSON.stringify({
      response_duplicate: response.duplicate === true,
      response_unlocked: (response.unlocked ?? []).map(item => item.code),
      criterion_event: letterCriteria?.event ?? null,
      progress: letterProgress ? Number(letterProgress.progress) : null,
      progress_level: letterProgress ? Number(letterProgress.level) : null,
      earned: Boolean(letterEarned),
      earned_level: letterEarned ? Number(letterEarned.level) : null,
      original_key_found: Boolean(existingLetterEventKey),
      repair_key_found: Boolean(verifiedLetterKey),
      repair_event_found: Boolean(verifiedLetterEvent),
      achievement_unlocked: afterUnlocked,
      prior_reward: priorLetterReward ? Number(priorLetterReward.amount) : null,
      current_reward: verifiedLetterReward ? Number(verifiedLetterReward.amount) : null,
      expected_reward: expectedLetterReward,
    }));
    const rewardVerified = expectedLetterReward === 0
      ? true
      : Boolean(verifiedLetterReward) &&
        Number(verifiedLetterReward.amount) === expectedLetterReward;
    if (!verifiedLetterKey || !verifiedLetterEvent || !afterUnlocked || !rewardVerified) {
      throw new Error("Secret letter progress, unlock, or reward was not fully verified.");
    }
    letterRecovery = {
      status: existingLetterEventKey ? "recovered_from_partial_event" : "recovered",
      repair_event_key: repairEventKey,
      original_event_key_already_present: Boolean(existingLetterEventKey),
      achievement_unlocked: true,
      event_and_idempotency_key_verified: true,
      reward_amount: Number(verifiedLetterReward?.amount ?? 0),
      reward_already_recorded: Boolean(priorLetterReward),
      extra_reward_issued: !priorLetterReward && expectedLetterReward > 0,
      unlocked: (response.unlocked ?? []).map(item => item.code),
    };
  }

  const mapGame = firstRow(await sql`
    SELECT id FROM games WHERE slug = ${"map_hunt"} LIMIT 1
  `);
  const mapResults = mapGame ? rows(await sql`
    SELECT id, score, completed, created_at
    FROM game_results
    WHERE participant_id = ${participantId}
      AND game_id = ${new Uuid(String(mapGame.id))}
      AND completed = ${true}
      AND score = ${8}
    ORDER BY created_at DESC
    LIMIT 20
  `) : [];

  let verifiedMapResult = null;
  for (const result of mapResults) {
    const reward = firstRow(await sql`
      SELECT game_result_id, points_awarded, reward_date
      FROM game_daily_rewards
      WHERE participant_id = ${participantId}
        AND game_id = ${new Uuid(String(mapGame.id))}
        AND game_result_id = ${new Uuid(String(result.id))}
      LIMIT 1
    `);
    if (reward && Number(reward.points_awarded) === 20) {
      verifiedMapResult = { result, reward };
      break;
    }
  }

  const mapAchievement = firstRow(await sql`
    SELECT id, reward_points FROM achievements
    WHERE code = ${"map_complete"} AND is_active = true LIMIT 1
  `);
  const mapAchievementEarned = mapAchievement ? firstRow(await sql`
    SELECT level FROM participant_achievements
    WHERE participant_id = ${participantId}
      AND achievement_id = ${new Uuid(String(mapAchievement.id))}
    LIMIT 1
  `) : null;
  const mapAchievementLevel = Number(mapAchievementEarned?.level ?? 1);
  const mapAchievementLedger = firstRow(await sql`
    SELECT amount, idempotency_key
    FROM point_transactions
    WHERE participant_id = ${participantId}
      AND idempotency_key = ${"achievement:" + String(participantId) + ":map_complete:" + mapAchievementLevel}
    LIMIT 1
  `);

  let mapRecovery = { status: "skipped", reason: "No exact completed 8/8 result with a matching 20-point reward was found." };
  if (verifiedMapResult) {
    const resultId = String(verifiedMapResult.result.id);
    const beforeUnlocked = await isUnlocked(sql, participantId, "map_complete");
    const definitions = rows(await sql`
      SELECT code FROM achievements WHERE is_active = true
    `);
    const activeCodes = new Set(definitions.map(row => String(row.code)));
    if (!activeCodes.has("map_first_item") || !activeCodes.has("map_complete")) {
      throw new Error("Expected active map achievement definitions are missing.");
    }

    const recoveredEvents = [];
    // A completed 8/8 map result plus its matching daily 20-point reward
    // proves that all eight objects were found in one run. Restore each
    // event with a stable key; do not call the daily reward endpoint again.
    for (let item = 1; item <= 8; item += 1) {
      const eventKey = "recovery-map-item:" + resultId + ":" + item;
      const existing = firstRow(await sql`
        SELECT event_key FROM achievement_event_keys
        WHERE participant_id = ${participantId} AND event_key = ${eventKey}
        LIMIT 1
      `);
      if (existing) continue;
      const response = await repository.recordAchievementEvent({
        event: "map_item_found",
        eventKey,
      }, principal);
      recoveredEvents.push({
        event: "map_item_found",
        item,
        unlocked: (response.unlocked ?? []).map(item => item.code),
      });
    }

    const runEventKey = "recovery-map-run:" + resultId;
    const existingRun = firstRow(await sql`
      SELECT event_key FROM achievement_event_keys
      WHERE participant_id = ${participantId} AND event_key = ${runEventKey}
      LIMIT 1
    `);
    if (!existingRun) {
      const response = await repository.recordAchievementEvent({
        event: "map_run_completed",
        eventKey: runEventKey,
      }, principal);
      recoveredEvents.push({
        event: "map_run_completed",
        unlocked: (response.unlocked ?? []).map(item => item.code),
      });
    }
    const afterUnlocked = await isUnlocked(sql, participantId, "map_complete");
    mapRecovery = {
      status: afterUnlocked ? (beforeUnlocked ? "already_unlocked" : "recovered") : "progress_recorded_not_unlocked",
      result_id: resultId,
      score: Number(verifiedMapResult.result.score),
      original_daily_reward: Number(verifiedMapResult.reward.points_awarded),
      recovered_events: recoveredEvents,
      achievement_unlocked: afterUnlocked,
      extra_game_reward_issued: false,
    };
  }

  const stereoRows = rows(await sql`
    SELECT image_number FROM stereogram_answer_keys
    WHERE participant_id = ${participantId}
    ORDER BY image_number
  `);
  const completedImages = [...new Set(stereoRows.map(row => Number(row.image_number)))].sort((a,b) => a-b);
  let stereogramRecovery = {
    status: "skipped",
    completed_images: completedImages,
    reason: "All four persisted stereogram answers are not present.",
  };
  if ([1,2,3,4].every(number => completedImages.includes(number))) {
    const beforeUnlocked = await isUnlocked(sql, participantId, "stereograms_master");
    if (beforeUnlocked) {
      stereogramRecovery = {
        status: "already_unlocked",
        completed_images: completedImages,
        achievement_unlocked: true,
        extra_completion_bonus_issued: false,
      };
    } else {
      const eventKey = "recovery-stereograms-all-four:" + String(participantId);
      const existing = firstRow(await sql`
        SELECT event_key FROM achievement_event_keys
        WHERE participant_id = ${participantId} AND event_key = ${eventKey}
        LIMIT 1
      `);
      if (existing) {
        stereogramRecovery = {
          status: "recovery_event_already_recorded",
          completed_images: completedImages,
          achievement_unlocked: await isUnlocked(sql, participantId, "stereograms_master"),
          extra_completion_bonus_issued: false,
        };
      } else {
        const response = await repository.recordAchievementEvent({
          event: "stereograms_all_completed",
          eventKey,
        }, principal, { suppressReward: true });
        const afterUnlocked = await isUnlocked(sql, participantId, "stereograms_master");
        stereogramRecovery = {
          status: afterUnlocked ? "recovered" : "progress_recorded_not_unlocked",
          completed_images: completedImages,
          unlocked: (response.unlocked ?? []).map(item => item.code),
          achievement_unlocked: afterUnlocked,
          // The existing stereogram flow already issued the separate +10 completion bonus.
          extra_completion_bonus_issued: false,
        };
      }
    }
  }

  const [mapUnlocked, stereoUnlocked, walletRows] = await Promise.all([
    isUnlocked(sql, participantId, "map_complete"),
    isUnlocked(sql, participantId, "stereograms_master"),
    sql`
      SELECT wallet_type, SUM(amount) AS balance
      FROM point_transactions VIEW idx_point_transactions_participant_created
      WHERE participant_id = ${participantId}
      GROUP BY wallet_type
    `,
  ]);

  const secretDefinitions = rows(await sql`
    SELECT id, code, name, criteria
    FROM achievements
    WHERE is_active = true AND is_secret = true
    ORDER BY sort_order
  `);
  const secretStatus = [];
  for (const definition of secretDefinitions) {
    const achievementId = new Uuid(String(definition.id));
    const [progress, earned, eventCount] = await Promise.all([
      sql`
        SELECT progress, level FROM achievement_progress
        WHERE participant_id = ${participantId}
          AND achievement_id = ${achievementId}
        LIMIT 1
      `,
      sql`
        SELECT id, level, earned_at FROM participant_achievements
        WHERE participant_id = ${participantId}
          AND achievement_id = ${achievementId}
        LIMIT 1
      `,
      sql`
        SELECT COUNT(*) AS total FROM achievement_events
        WHERE participant_id = ${participantId}
          AND event_type = ${JSON.parse(
            typeof definition.criteria === "string"
              ? definition.criteria
              : new TextDecoder().decode(definition.criteria)
          ).event}
      `,
    ]);
    const criteriaText = typeof definition.criteria === "string"
      ? definition.criteria : new TextDecoder().decode(definition.criteria);
    secretStatus.push({
      code: String(definition.code),
      name: String(definition.name),
      criteria: JSON.parse(criteriaText),
      progress: Number(firstRow(progress)?.progress ?? 0),
      level: Number(firstRow(progress)?.level ?? 0),
      unlocked: Boolean(firstRow(earned)),
      matching_events: Number(firstRow(eventCount)?.total ?? 0),
    });
  }
  console.log(JSON.stringify({
    recovery: "completed",
    database: "gorizont-test",
    participant: username,
    profile_achievements: {
      success: profileAchievements.success === true,
      count: profileAchievements.achievements?.length ?? 0,
      unlocked_count: profileAchievements.achievements?.filter(item => item.unlocked).length ?? 0,
    },
    letter: letterRecovery,
    map: mapRecovery,
    map_achievement_reward: {
      expected_amount: Number(mapAchievement?.reward_points ?? 0),
      earned_level: mapAchievementEarned ? Number(mapAchievementEarned.level) : null,
      ledger_found: Boolean(mapAchievementLedger),
      ledger_amount: mapAchievementLedger ? Number(mapAchievementLedger.amount) : null,
      idempotency_key: mapAchievementLedger?.idempotency_key ?? null,
    },
    stereograms: stereogramRecovery,
    final: {
      map_complete_unlocked: mapUnlocked,
      stereograms_master_unlocked: stereoUnlocked,
      wallet: rows(walletRows).map(row => ({
        wallet_type: String(row.wallet_type),
        balance: Number(row.balance ?? 0),
      })),
    },
    active_secret_achievements: secretStatus,
    duplicate_game_rewards_issued: false,
  }, null, 2));
} finally {
  await driver.close();
}
