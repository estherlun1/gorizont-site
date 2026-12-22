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
    if (queryText.includes("SELECT progress, level FROM achievement_progress")) return result();
    if (queryText.includes("SELECT id FROM participant_achievements")) return result();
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

  const progressReads = calls.filter(call => call.queryText.includes("SELECT progress, level FROM achievement_progress"));
  assert.equal(progressReads.length, 1, "only matching event definitions should enter the transaction loop");

  assert.equal(response.success, true);
  assert.equal(response.duplicate, false);
  assert.deepEqual(response.unlocked.map(item => ({
    code: item.code, level: item.level, reward_points: item.reward_points,
  })), [{ code: "map_run", level: 1, reward_points: 5 }]);
});
