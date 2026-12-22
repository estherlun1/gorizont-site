import test from "node:test";
import assert from "node:assert/strict";
import { inspect } from "node:util";
import { createYdbAuthRepository } from "./ydb-repository.js";

const ADMIN_ID = "00000000-0000-4000-8000-000000000001";
const TARGET_ID = "00000000-0000-4000-8000-000000000009";

function fakeSql({ role = "admin", blocked = [], duplicate = false, nicknameKey = null } = {}) {
  const calls = [];
  const sql = async (strings, ...values) => {
    const text = strings.join(" ");
    calls.push({ text, values });
    if (text.includes("SELECT role, is_active FROM staff_profiles")) {
      return [[{ role, is_active: true }]];
    }
    if (text.includes("SELECT id, nickname, status FROM participants")) {
      return [[{ id: TARGET_ID, nickname: "Некорректный ник!", status: "active" }]];
    }
    if (text.includes("SELECT term FROM nickname_blocklist")) {
      return [blocked.map(term => ({ term }))];
    }
    if (text.includes("SELECT id FROM participants")) {
      return duplicate ? [[{ id: "another-participant" }]] : [[]];
    }
    if (text.includes("SELECT user_id FROM auth_identity_keys")) {
      return nicknameKey ? [[{ user_id: nicknameKey }]] : [[]];
    }
    return [[]];
  };
  sql.begin = async (_options, callback) => callback(sql);
  return { sql, calls };
}

test("admin nickname correction updates profile, identity key and moderation audit atomically", async () => {
  const { sql, calls } = fakeSql();
  const repository = createYdbAuthRepository(sql);
  const result = await repository.adminUpdateParticipantNickname({
    participant_id: TARGET_ID,
    nickname: " Лесной   Следопыт ",
    reason: "Исправление некорректного ника",
  }, ADMIN_ID);

  assert.equal(result.success, true);
  assert.equal(result.nickname, "Лесной Следопыт");
  assert.ok(calls.some(call => call.text.includes("INSERT INTO auth_identity_keys") &&
    call.values.includes("леснойследопыт")));
  assert.ok(calls.some(call => call.text.includes("UPDATE participants SET nickname")));
  assert.ok(calls.some(call => call.text.includes("DELETE FROM auth_identity_keys") &&
    call.values.includes("некорректныйник")));
  const log = calls.find(call => call.text.includes("INSERT INTO nickname_moderation_log"));
  assert.ok(log);
  assert.ok(log.values.includes("admin_correction"));
  assert.ok(inspect(log.values).includes("Исправление некорректного ника"));
  assert.ok(log.values.some(value => String(value) === ADMIN_ID));
});

test("admin nickname correction rejects callers without an active administrator role", async () => {
  const { sql } = fakeSql({ role: "participant" });
  const repository = createYdbAuthRepository(sql);
  await assert.rejects(repository.adminUpdateParticipantNickname({
    participant_id: TARGET_ID, nickname: "Лесной", reason: "Исправление"
  }, ADMIN_ID), { statusCode: 403 });
});

test("admin nickname correction collapses whitespace and rejects control characters", async () => {
  const { sql, calls } = fakeSql();
  const repository = createYdbAuthRepository(sql);
  const result = await repository.adminUpdateParticipantNickname({
    participant_id: TARGET_ID,
    nickname: "  Лесной" + String.fromCharCode(9) + " Следопыт  ",
    reason: "  Исправление   некорректного   ника ",
  }, ADMIN_ID);
  assert.equal(result.nickname, "Лесной Следопыт");
  assert.ok(calls.some(call => call.text.includes("INSERT INTO auth_identity_keys") &&
    call.values.includes("леснойследопыт")));
  await assert.rejects(repository.adminUpdateParticipantNickname({
    participant_id: TARGET_ID, nickname: "Лесной" + String.fromCharCode(1) + "Следопыт", reason: "Исправление ника"
  }, ADMIN_ID), { statusCode: 400 });
});

test("admin nickname correction rejects duplicate and blocked nicknames", async () => {
  const duplicate = createYdbAuthRepository(fakeSql({ duplicate: true }).sql);
  await assert.rejects(duplicate.adminUpdateParticipantNickname({
    participant_id: TARGET_ID, nickname: "Лесной", reason: "Исправление"
  }, ADMIN_ID), { statusCode: 409 });

  const blocked = createYdbAuthRepository(fakeSql({ blocked: ["лесной"] }).sql);
  await assert.rejects(blocked.adminUpdateParticipantNickname({
    participant_id: TARGET_ID, nickname: "ЛеснойПутник", reason: "Исправление"
  }, ADMIN_ID), { statusCode: 400 });
});
