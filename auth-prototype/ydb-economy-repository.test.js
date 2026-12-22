import test from "node:test";
import assert from "node:assert/strict";
import { createYdbEconomyRepository } from "../economy-prototype/ydb-economy-repository.js";

const PARTICIPANT_ID = "00000000-0000-4000-8000-000000000001";
const ACHIEVEMENT_ID = "00000000-0000-4000-8000-000000000002";

function result(rows = []) {
  return [rows];
}

test("achievement definitions are filtered before opening the serializable write transaction", async () => {
  const calls = [];
  let insideTransaction = false;

  const definitions = [
    {
      id: ACHIEVEMENT_ID,
      code: "map_run",
      name: "Охотник за картой",
      reward_points: 5,
      criteria: JSON.stringify({ event: "map_run_completed", thresholds: [1], rewards: [5] }),
      icon_path: null,
    },
    {
      id: "00000000-0000-4000-8000-000000000003",
      code: "avatar_saved",
      name: "Новый образ",
      reward_points: 3,
      criteria: JSON.stringify({ event: "avatar_saved", thresholds: [1], rewards: [3] }),
      icon_path: null,
    },
  ];

  const execute = async (strings, values) => {
    const queryText = strings.join(" $ ");
    calls.push({ queryText, values, insideTransaction });

    if (queryText.includes("FROM achievements WHERE is_active = true")) {
      return result(definitions);
    }
    if (queryText.includes("SELECT event_type FROM achievement_event_keys")) return result();
    if (queryText.includes("SELECT status, access_role FROM participants")) {
      return result([{ status: "active", access_role: "participant" }]);
    }
    if (queryText.includes("SELECT mode FROM site_access_settings")) return result();
    if (queryText.includes("SELECT role, is_active FROM staff_profiles")) return result();
    if (queryText.includes("FROM achievement_progress")) return result();
    if (queryText.includes("FROM participant_achievements")) return result();
    if (queryText.includes("INSERT INTO achievement_event_keys")) return result();
    if (queryText.includes("INSERT INTO achievement_events")) return result();
    if (queryText.includes("UPSERT INTO achievement_progress")) return result();
    if (queryText.includes("INSERT INTO point_transactions")) return result();
    if (queryText.includes("UPSERT INTO participant_achievements")) return result();

    throw new Error("Unexpected YDB query: " + queryText);
  };

  const sql = (strings, ...values) => execute(strings, values);
  sql.begin = async (_options, callback) => {
    insideTransaction = true;
    try {
      return await callback(sql);
    } finally {
      insideTransaction = false;
    }
  };

  const repository = createYdbEconomyRepository(sql);
  const response = await repository.recordAchievementEvent({
    event: "map_run_completed",
    eventKey: "unit-achievement-event-001",
  }, { userId: PARTICIPANT_ID });

  const definitionsRead = calls.find(call => call.queryText.includes("FROM achievements WHERE is_active = true"));
  assert.ok(definitionsRead, "active achievement definitions must be read");
  assert.equal(definitionsRead.insideTransaction, false, "full achievements scan must happen outside the write transaction");

  const progressReads = calls.filter(call => call.queryText.includes("FROM achievement_progress"));
  assert.equal(progressReads.length, 1, "all matching progress rows should be read in one batched query");
  const earnedReads = calls.filter(call => call.queryText.includes("FROM participant_achievements"));
  assert.equal(earnedReads.length, 1, "already earned achievements should be read in one batched query");
  assert.match(earnedReads[0].queryText, /VIEW idx_participant_achievements_participant_achievement/,
    "earned-achievement lookup must use the participant-scoped YDB index");

  assert.equal(response.success, true);
  assert.equal(response.duplicate, false);
  assert.deepEqual(response.unlocked.map(item => ({
    code: item.code, level: item.level, reward_points: item.reward_points,
  })), [{ code: "map_run", level: 1, reward_points: 5 }]);
});


test("admin participant list filters ledger balances to the rendered participant page", async () => {
  const calls = [];
  const participantA = "00000000-0000-4000-8000-000000000101";
  const participantB = "00000000-0000-4000-8000-000000000102";
  const adminId = "00000000-0000-4000-8000-000000000199";

  const execute = async (strings, values) => {
    const queryText = strings.join(" $ ");
    calls.push({ queryText, values });
    if (queryText.includes("SELECT role, is_active FROM staff_profiles")) {
      return result([{ role: "admin", is_active: true }]);
    }
    if (queryText.includes("FROM participants ORDER BY full_name LIMIT 1000")) {
      return result([
        { id: participantA, full_name: "А", nickname: "a", username: "a", status: "active", access_role: "participant" },
        { id: participantB, full_name: "Б", nickname: "b", username: "b", status: "active", access_role: "winter_test" },
      ]);
    }
    if (queryText.includes("FROM staff_profiles") && queryText.includes("WHERE user_id IN")) {
      return result([{ user_id: adminId, role: "admin", is_active: true }]);
    }
    if (queryText.includes("FROM point_transactions") && queryText.includes("WHERE participant_id IN")) {
      return result([
        { participant_id: participantA, wallet_type: "regular", balance: 37 },
        { participant_id: participantB, wallet_type: "winter_test", balance: 12 },
      ]);
    }
    throw new Error("Unexpected query: " + queryText);
  };
  const sql = (strings, ...values) => execute(strings, values);
  sql.begin = async (_options, callback) => callback(sql);

  const repository = createYdbEconomyRepository(sql);
  const response = await repository.listAdminParticipants({}, { userId: adminId });

  assert.equal(response.success, true);
  assert.equal(response.participants.length, 2);
  assert.equal(response.participants[0].balance, 37);
  assert.equal(response.participants[0].winter_test_balance, 0);
  assert.equal(response.participants[1].balance, 0);
  assert.equal(response.participants[1].winter_test_balance, 12);

  const ledgerQuery = calls.find(call => call.queryText.includes("FROM point_transactions"));
  assert.ok(ledgerQuery);
  assert.match(ledgerQuery.queryText, /WHERE participant_id IN/);
  const participantIdParameter = ledgerQuery.values.find(Array.isArray);
  assert.ok(participantIdParameter, "participant ID list must be bound as one array parameter");
  assert.equal(participantIdParameter.length, 2, "only the rendered participant IDs should be sent to the ledger query");
});
