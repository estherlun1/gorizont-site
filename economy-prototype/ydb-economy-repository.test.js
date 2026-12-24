import test from "node:test";
import assert from "node:assert/strict";
import { createYdbEconomyRepository } from "./ydb-economy-repository.js";

const ADMIN_ID = "00000000-0000-4000-8000-000000000001";
const PARTICIPANT_ID = "00000000-0000-4000-8000-000000000002";

function result(rows = []) { return [rows]; }

function createMockSql(handler) {
  const calls = [];
  const sql = async (strings, ...values) => {
    const queryText = strings.join(" $ ");
    calls.push({ queryText, values });
    return handler(queryText, values, calls.length);
  };
  sql.begin = async (_options, callback) => callback(sql);
  return { sql, calls };
}

test("admin participant refresh does not scan and aggregate the whole point ledger", async () => {
  const mock = createMockSql((queryText) => {
    if (queryText.includes("SELECT role, is_active FROM staff_profiles")) {
      return result([{ role: "admin", is_active: true }]);
    }
    if (queryText.includes("FROM participants")) {
      return result([{
        id: PARTICIPANT_ID, full_name: "Участник", nickname: "Лесной",
        username: "forest", status: "active", access_role: "participant",
        must_change_password: false, temporary_password_expires_at: null,
      }]);
    }
    if (queryText.includes("SELECT user_id, role, is_active FROM staff_profiles")) {
      return result([]);
    }
    throw new Error("Unexpected query: " + queryText);
  });
  const repository = createYdbEconomyRepository(mock.sql);
  const response = await repository.listAdminParticipants({}, { userId: ADMIN_ID });

  assert.equal(response.participants.length, 1);
  assert.equal(response.participants[0].balance, null);
  assert.equal(response.participants[0].winter_test_balance, null);
  assert.equal(mock.calls.some(call => call.queryText.includes("FROM point_transactions")), false);
});

test("admin participant list hides known CI accounts without hiding ordinary usernames", async () => {
  const mock = createMockSql((queryText) => {
    if (queryText.includes("SELECT role, is_active FROM staff_profiles")) {
      return result([{ role: "admin", is_active: true }]);
    }
    if (queryText.includes("FROM participants")) {
      return result([
        { id: PARTICIPANT_ID, full_name: "Лесная ель", username: "forest", status: "active", access_role: "participant" },
        { id: "00000000-0000-4000-8000-000000000003", full_name: "CI Economy Participant", username: "ci_economy_ab12cd34", status: "active", access_role: "participant" },
        { id: "00000000-0000-4000-8000-000000000004", full_name: "CI Auth Participant", username: "ci_0123456789abcdef", status: "active", access_role: "participant" },
        { id: "00000000-0000-4000-8000-000000000005", full_name: "Кира", username: "ci_kira", status: "active", access_role: "participant" },
      ]);
    }
    if (queryText.includes("SELECT user_id, role, is_active FROM staff_profiles")) return result([]);
    throw new Error("Unexpected query: " + queryText);
  });
  const repository = createYdbEconomyRepository(mock.sql);
  const response = await repository.listAdminParticipants({}, { userId: ADMIN_ID });

  assert.deepEqual(response.participants.map(person => person.username), ["forest", "ci_kira"]);
});

test("admin participant history gets complete wallet totals and only the latest 200 rows", async () => {
  const mock = createMockSql((queryText) => {
    if (queryText.includes("FROM staff_profiles")) {
      return result([{ role: "admin", is_active: true }]);
    }
    if (queryText.includes("GROUP BY wallet_type")) {
      assert.match(queryText, /VIEW idx_point_transactions_participant_created/);
      return result([
        { wallet_type: "regular", balance: 245 },
        { wallet_type: "winter_test", balance: 35 },
      ]);
    }
    if (queryText.includes("FROM point_transactions") && queryText.includes("LIMIT 200")) {
      return result([
        {
          id: "00000000-0000-4000-8000-000000000003", amount: 20,
          wallet_type: "regular", transaction_type: "admin_award",
          description: "Тест", created_at: new Date(), created_by: ADMIN_ID,
        },
      ]);
    }
    throw new Error("Unexpected query: " + queryText);
  });
  const repository = createYdbEconomyRepository(mock.sql);
  const response = await repository.listParticipantTransactions(
    { participantId: PARTICIPANT_ID }, { userId: ADMIN_ID },
  );

  assert.equal(response.balance, 245);
  assert.equal(response.winter_test_balance, 35);
  assert.equal(response.transactions.length, 1);
  assert.ok(mock.calls.some(call => call.queryText.includes("GROUP BY wallet_type")));
  assert.ok(mock.calls.some(call => call.queryText.includes("LIMIT 200")));
});


test("achievement event uses scalar YDB authorization reads and batches progress", async () => {
  const ACHIEVEMENT_ID = "00000000-0000-4000-8000-000000000004";
  const calls = [];
  const mock = createMockSql((queryText) => {
    if (queryText.includes("FROM achievement_event_keys") && queryText.includes("WHERE participant_id =")) {
      assert.match(queryText, /AND event_key =/);
      return result();
    }
    if (queryText.includes("FROM participants") && queryText.includes("WHERE id =")) {
      assert.match(queryText, /SELECT status, access_role/);
      return result([{
        status: new TextEncoder().encode("active"),
        access_role: new TextEncoder().encode("participant"),
      }]);
    }
    if (queryText.includes("FROM staff_profiles") && queryText.includes("WHERE user_id =")) {
      return result([]);
    }
    if (queryText.includes("FROM site_access_settings")) return result([{ mode: "open_all" }]);
    if (queryText.includes("FROM achievements") && queryText.includes("WHERE is_active =")) {
      assert.doesNotMatch(queryText, /JOIN/);
      return result([{
        id: ACHIEVEMENT_ID, code: "first_backpack", name: "Первый рюкзак",
        reward_points: 15,
        criteria: JSON.stringify({ event: "backpack_completed", thresholds: [1], rewards: [15] }),
        icon_path: "assets/achievements/pack-again.png",
      }]);
    }
    if (queryText.includes("FROM achievement_progress") && queryText.includes("WHERE participant_id =")) {
      return result();
    }
    if (queryText.includes("FROM participant_achievements")) return result();
    return result();
  });
  const repository = createYdbEconomyRepository(mock.sql);
  const response = await repository.recordAchievementEvent(
    { event: "backpack_completed", eventKey: "backpack-event-key-123" },
    { userId: PARTICIPANT_ID },
  );

  assert.equal(response.unlocked.length, 1);
  assert.equal(response.unlocked[0].code, "first_backpack");
  assert.equal(response.unlocked[0].reward_points, 15);
  assert.equal(mock.calls.length, 13, "scalar authorization, progress reads, and durable result payload must not depend on YDB JOIN projection");
  assert.ok(mock.calls.some(call =>
    call.queryText.includes("FROM participants") && call.queryText.includes("WHERE id =")));
  assert.ok(mock.calls.some(call =>
    call.queryText.includes("FROM staff_profiles") && call.queryText.includes("WHERE user_id =")));
  assert.ok(mock.calls.some(call => call.queryText.includes(
    "FROM participant_achievements VIEW idx_participant_achievements_participant_achievement")));
  assert.equal(mock.calls.filter(call =>
    call.queryText.includes("FROM achievement_progress") &&
    call.queryText.includes("WHERE participant_id =")).length, 1);
  assert.equal(mock.calls.filter(call =>
    call.queryText.includes("FROM achievements") && call.queryText.includes("JOIN")).length, 0);
});

test("achievement event does not consume its key when no active definition matches", async () => {
  const mock = createMockSql(queryText => {
    if (queryText.includes("FROM achievement_event_keys")) return result();
    if (queryText.includes("FROM participants")) return result([{
      status: "active", access_role: "participant",
    }]);
    if (queryText.includes("FROM staff_profiles")) return result();
    if (queryText.includes("FROM site_access_settings")) return result([{ mode: "open_all" }]);
    if (queryText.includes("FROM achievements") && queryText.includes("WHERE is_active =")) return result();
    return result();
  });
  const repository = createYdbEconomyRepository(mock.sql);
  const response = await repository.recordAchievementEvent(
    { event: "maze_potion_reveal", eventKey: "unmatched-event-key-123" },
    { userId: PARTICIPANT_ID },
  );
  assert.equal(response.ignored, true);
  assert.equal(response.duplicate, false);
  assert.equal(mock.calls.some(call => call.queryText.includes("INSERT INTO achievement_event_keys")), false);
  assert.equal(mock.calls.some(call => call.queryText.includes("INSERT INTO achievement_events")), false);
});

test("achievement level progression rewards only the newly reached level", async () => {
  const ACHIEVEMENT_ID = "00000000-0000-4000-8000-000000000004";
  const existingEarnedId = "00000000-0000-4000-8000-000000000005";
  const mock = createMockSql((queryText) => {
    if (queryText.includes("FROM achievement_event_keys") && queryText.includes("WHERE participant_id =")) {
      return result();
    }
    if (queryText.includes("FROM participants") && queryText.includes("WHERE id =")) {
      return result([{ status: "active", access_role: "participant" }]);
    }
    if (queryText.includes("FROM staff_profiles") && queryText.includes("WHERE user_id =")) {
      return result([]);
    }
    if (queryText.includes("FROM site_access_settings")) return result([{ mode: "open_all" }]);
    if (queryText.includes("FROM achievements") && queryText.includes("WHERE is_active =")) {
      return result([{
        id: ACHIEVEMENT_ID,
        code: "backpack_repeat",
        name: "Собираемся снова",
        reward_points: 15,
        criteria: JSON.stringify({
          event: "backpack_completed",
          thresholds: [1, 10, 25],
          rewards: [5, 10, 15],
        }),
        icon_path: "assets/achievements/pack-again.png",
      }]);
    }
    if (queryText.includes("FROM achievement_progress") && queryText.includes("WHERE participant_id =")) {
      return result([{ achievement_id: ACHIEVEMENT_ID, progress: 9, level: 1 }]);
    }
    if (queryText.includes("FROM participant_achievements")) {
      return result([{ id: existingEarnedId, achievement_id: ACHIEVEMENT_ID }]);
    }
    return result();
  });
  const repository = createYdbEconomyRepository(mock.sql);

  const response = await repository.recordAchievementEvent(
    { event: "backpack_completed", eventKey: "backpack-level-two-event-123" },
    { userId: PARTICIPANT_ID },
  );

  assert.equal(response.unlocked.length, 1,
    "the existing first level must not be announced or rewarded again");
  assert.equal(response.unlocked[0].level, 2);
  assert.equal(response.unlocked[0].reward_points, 10);
  const rewards = mock.calls.filter(call => call.queryText.includes("UPSERT INTO achievement_reward_outbox"));
  assert.equal(rewards.length, 1);
  assert.ok(rewards[0].values.some(value =>
    String(value) === "achievement:" + PARTICIPANT_ID + ":backpack_repeat:2"
  ));
  assert.equal(rewards[0].values.some(value =>
    String(value) === "achievement:" + PARTICIPANT_ID + ":backpack_repeat:1"
  ), false);
  const earnedUpserts = mock.calls.filter(call =>
    call.queryText.includes("UPSERT INTO participant_achievements")
  );
  assert.equal(earnedUpserts.length, 1);
  assert.ok(earnedUpserts[0].values.some(value => String(value) === existingEarnedId));
});

test("pending achievement rewards are credited separately and marked processed atomically", async () => {
  const calls = [];
  const mock = createMockSql((queryText) => {
    if (queryText.includes("FROM achievement_reward_outbox")) {
      return result([{
        achievement_code: "first_backpack", level: 1, amount: 15,
        wallet_type: "regular", description: "Достижение: Первый рюкзак",
        idempotency_key: "achievement:" + PARTICIPANT_ID + ":first_backpack:1",
      }]);
    }
    return result();
  });
  const repository = createYdbEconomyRepository(mock.sql);
  const response = await repository.processPendingAchievementRewards({}, { userId: PARTICIPANT_ID });
  assert.deepEqual(response, { processed: 1, points_awarded: 15 });
  const ledger = mock.calls.find(call => call.queryText.includes("INSERT INTO point_transactions"));
  assert.ok(ledger, "the outbox processor should write the wallet ledger");
  assert.ok(ledger.values.some(value => String(value) === "achievement:" + PARTICIPANT_ID + ":first_backpack:1"));
  const mark = mock.calls.find(call => call.queryText.includes("UPDATE achievement_reward_outbox"));
  assert.ok(mark, "the outbox row must be marked processed in the same transaction");
  assert.ok(mark.queryText.includes("processed_at IS NULL"));
});

test("achievement unlock is committed to the outbox without writing the wallet ledger", async () => {
  const ACHIEVEMENT_ID = "00000000-0000-4000-8000-000000000004";
  const mock = createMockSql((queryText) => {
    if (queryText.includes("FROM achievement_event_keys")) return result();
    if (queryText.includes("FROM participants")) return result([{ status: "active", access_role: "participant" }]);
    if (queryText.includes("FROM staff_profiles")) return result();
    if (queryText.includes("FROM site_access_settings")) return result([{ mode: "open_all" }]);
    if (queryText.includes("FROM achievements") && queryText.includes("WHERE is_active =")) return result([{
      id: ACHIEVEMENT_ID, code: "instant_unlock", name: "Мгновенное достижение", reward_points: 20,
      criteria: JSON.stringify({ event: "backpack_completed", thresholds: [1], rewards: [20] }),
      icon_path: "assets/achievements/pack-again.png",
    }]);
    if (queryText.includes("FROM achievement_progress")) return result();
    if (queryText.includes("FROM participant_achievements")) return result();
    return result();
  });
  const repository = createYdbEconomyRepository(mock.sql);
  const response = await repository.recordAchievementEvent(
    { event: "backpack_completed", eventKey: "instant-unlock-event-key" },
    { userId: PARTICIPANT_ID },
  );
  assert.equal(response.unlocked.length, 1);
  assert.ok(mock.calls.some(call => call.queryText.includes("UPSERT INTO achievement_reward_outbox")));
  assert.equal(mock.calls.some(call => call.queryText.includes("INSERT INTO point_transactions")), false,
    "unlock notification must not wait for the separate wallet-credit transaction");
});

test("admin award accepts byte-backed YDB role and access mode values", async () => {
  const mock = createMockSql((queryText) => {
    if (queryText.includes("FROM staff_profiles")) {
      return result([{ role: new TextEncoder().encode("admin"), is_active: true }]);
    }
    if (queryText.includes("FROM operation_idempotency")) return result();
    if (queryText.includes("FROM participants")) return result([{ id: PARTICIPANT_ID }]);
    if (queryText.includes("FROM site_access_settings")) {
      return result([{ mode: new TextEncoder().encode("winter_test") }]);
    }
    return result();
  });
  const repository = createYdbEconomyRepository(mock.sql);
  const response = await repository.awardAdminPoints({
    participantId: PARTICIPANT_ID,
    amount: 50,
    reason: "Тестовое начисление",
    idempotencyKey: "admin-award-byte-enum-001",
  }, { userId: ADMIN_ID });

  assert.equal(response.success, true);
  assert.equal(response.wallet_type, "winter_test");
  assert.equal(response.amount, 50);
  assert.equal(mock.calls.filter(call => call.queryText.includes("INSERT INTO point_transactions")).length, 1);
  assert.equal(mock.calls.filter(call => call.queryText.includes("INSERT INTO operation_idempotency")).length, 1);
});

test("own wallet balance and recent history are fetched concurrently", async () => {
  let active = 0;
  let peak = 0;
  const calls = [];
  const sql = async (strings) => {
    const queryText = strings.join(" ");
    calls.push(queryText);
    active += 1;
    peak = Math.max(peak, active);
    await new Promise(resolve => setTimeout(resolve, 15));
    active -= 1;
    if (queryText.includes("FROM participants")) return result([{ status: new TextEncoder().encode("active") }]);
    if (queryText.includes("GROUP BY wallet_type")) {
      return result([{ wallet_type: new TextEncoder().encode("regular"), balance: 120 }, { wallet_type: new TextEncoder().encode("winter_test"), balance: 5 }]);
    }
    if (queryText.includes("LIMIT 200")) {
      return result([{ id: "00000000-0000-4000-8000-000000000003", amount: 20,
        wallet_type: "regular", transaction_type: "game_reward",
        description: "Награда", created_at: new Date() }]);
    }
    throw new Error("Unexpected query: " + queryText);
  };
  sql.begin = async (_options, callback) => callback(sql);
  const repository = createYdbEconomyRepository(sql);
  const response = await repository.listOwnTransactions({}, { userId: PARTICIPANT_ID });

  assert.equal(response.balance, 120);
  assert.equal(response.winter_test_balance, 5);
  assert.equal(response.transactions.length, 1);
  assert.equal(calls.length, 3);
  assert.equal(peak, 3);
});


test("achievement event does not retry permanent YDB schema errors", async () => {
  let transactionAttempts = 0;
  const sql = async () => {
    const cause = new Error("SCHEME_ERROR: Required global index not found");
    cause.code = 400070;
    const error = new Error("Transaction failed.");
    error.cause = cause;
    throw error;
  };
  sql.begin = async (_options, callback) => {
    transactionAttempts += 1;
    return callback(sql);
  };
  const repository = createYdbEconomyRepository(sql);

  await assert.rejects(() => repository.recordAchievementEvent(
    { event: "map_item_found", eventKey: "permanent-schema-error-key" },
    { userId: PARTICIPANT_ID },
  ), /Transaction failed/);
  assert.equal(transactionAttempts, 1);
});


test("duplicate achievement event replays the persisted unlock payload after a lost HTTP response", async () => {
  const mock = createMockSql(queryText => {
    if (queryText.includes("FROM operation_idempotency")) {
      return result([{
        participant_id: PARTICIPANT_ID,
        result_payload: JSON.stringify({ unlocked: [{
          code: "backpack_first", name: "Первый поход",
          icon_path: "assets/achievements/first-expedition.png",
          reward_points: 5, level: 1,
        }] }),
      }]);
    }
    return result();
  });
  const repository = createYdbEconomyRepository(mock.sql);
  const response = await repository.recordAchievementEvent(
    { event: "backpack_completed", eventKey: "backpack-event-key-retry" },
    { userId: PARTICIPANT_ID },
  );
  assert.equal(response.duplicate, true);
  assert.equal(response.unlocked.length, 1);
  assert.equal(response.unlocked[0].code, "backpack_first");
  assert.ok(mock.calls.some(call => call.queryText.includes("FROM operation_idempotency")));
  assert.equal(mock.calls.some(call => call.queryText.includes("FROM participants")), false,
    "a duplicate retry should replay the saved result without rerunning achievement evaluation");
});

test("legacy achievement event keys remain duplicate-safe without the replay column", async () => {
  const mock = createMockSql(queryText => {
    if (queryText.includes("FROM operation_idempotency")) return result();
    if (queryText.includes("FROM achievement_event_keys")) {
      return result([{ event_type: "backpack_completed" }]);
    }
    return result();
  });
  const repository = createYdbEconomyRepository(mock.sql);
  const response = await repository.recordAchievementEvent(
    { event: "backpack_completed", eventKey: "legacy-event-key" },
    { userId: PARTICIPANT_ID },
  );
  assert.deepEqual(response, { unlocked: [], duplicate: true });
  assert.equal(mock.calls.some(call => call.queryText.includes("INSERT INTO achievement_event_keys")), false);
});
