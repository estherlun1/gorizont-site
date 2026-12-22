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
