import test from "node:test";
import assert from "node:assert/strict";
import bcrypt from "bcryptjs";
import { hashOpaqueToken, loginWithLegacyBcrypt, normalizeUsername, validateRegistration, normalizeNickname } from "./auth-core.js";

const NOW = new Date("2026-12-16T12:00:00.000Z");
const USER_ID = "00000000-0000-4000-8000-000000000001";

async function setup(overrides = {}) {
  const account = {
    user_id: USER_ID,
    username: "test_kid",
    password_hash: await bcrypt.hash("correct-horse-42", 4),
    password_hash_scheme: "bcrypt",
    auth_state: "active",
    must_reset_password: false,
    ...overrides.account,
  };
  const participant = {
    id: USER_ID, full_name: "Test Participant", nickname: "Tester",
    username: "test_kid", status: "active", must_change_password: false,
    temporary_password_expires_at: null, avatar_url: null, avatar_config: "{}",
    ...overrides.participant,
  };
  const staff = overrides.staff ?? null;
  const calls = [];
  const repository = {
    async findAccountByUsername(username) {
      calls.push(["findAccountByUsername", username]);
      return username === account.username ? account : null;
    },
    async findParticipantById(id) {
      calls.push(["findParticipantById", id]);
      return id === participant.id && participant.status !== "missing" ? participant : null;
    },
    async findStaffProfileById(id) {
      calls.push(["findStaffProfileById", id]);
      return staff && id === USER_ID ? staff : null;
    },
    async createSessionPair(pair) { calls.push(["createSessionPair", pair]); },
  };
  return { repository, calls };
}

test("normalizes usernames", () => assert.equal(normalizeUsername(" TEST_Kid "), "test_kid"));

test("legacy bcrypt login preserves UUID and persists only token hashes", async () => {
  const { repository, calls } = await setup();
  const result = await loginWithLegacyBcrypt(
    { username: " TEST_KID ", password: "correct-horse-42" }, repository, NOW);
  assert.equal(result.participant.id, USER_ID);
  const pair = calls.find(([name]) => name === "createSessionPair")[1];
  assert.match(pair.access.token_hash, /^[a-f0-9]{64}$/);
  assert.match(pair.refresh.token_hash, /^[a-f0-9]{64}$/);
  assert.notEqual(pair.access.token_hash, result.session.access_token);
  assert.notEqual(pair.refresh.token_hash, result.session.refresh_token);
});

test("wrong password returns generic credentials error and creates no session", async () => {
  const { repository, calls } = await setup();
  await assert.rejects(loginWithLegacyBcrypt(
    { username: "test_kid", password: "wrong-password" }, repository, NOW),
    { statusCode: 401, message: "Неверный логин или пароль" });
  assert.equal(calls.some(([name]) => name === "createSessionPair"), false);
});

test("inactive participant cannot log in without active staff record", async () => {
  const { repository, calls } = await setup({ participant: { status: "archived" } });
  await assert.rejects(loginWithLegacyBcrypt(
    { username: "test_kid", password: "correct-horse-42" }, repository, NOW), { statusCode: 401 });
  assert.equal(calls.some(([name]) => name === "createSessionPair"), false);
});

test("staff-only account requires active trusted staff profile", async () => {
  const { repository } = await setup({
    participant: { status: "missing" },
    staff: { user_id: USER_ID, display_name: "Test Admin", role: "admin", is_active: true },
  });
  const result = await loginWithLegacyBcrypt(
    { username: "test_kid", password: "correct-horse-42" }, repository, NOW);
  assert.equal(result.participant, null);
  assert.equal(result.staff.role, "admin");
});

test("temporary password requires change and receives no session", async () => {
  const { repository, calls } = await setup({
    account: { must_reset_password: true },
    participant: { must_change_password: true, temporary_password_expires_at: "2026-12-17T12:00:00.000Z" },
  });
  const result = await loginWithLegacyBcrypt(
    { username: "test_kid", password: "correct-horse-42" }, repository, NOW);
  assert.equal(result.must_change_password, true);
  assert.equal("session" in result, false);
  assert.equal(calls.some(([name]) => name === "createSessionPair"), false);
});

test("expired temporary password is rejected", async () => {
  const { repository } = await setup({
    participant: { must_change_password: true, temporary_password_expires_at: "2026-12-15T12:00:00.000Z" },
  });
  await assert.rejects(loginWithLegacyBcrypt(
    { username: "test_kid", password: "correct-horse-42" }, repository, NOW), { statusCode: 401 });
});

test("invalid username and oversized password are rejected before database access", async () => {
  const { repository, calls } = await setup();
  await assert.rejects(loginWithLegacyBcrypt({ username: "x", password: "abc" }, repository, NOW));
  await assert.rejects(loginWithLegacyBcrypt({ username: "test_kid", password: "x".repeat(73) }, repository, NOW));
  assert.equal(calls.length, 0);
});

test("opaque token hash is deterministic SHA-256", () => {
  assert.equal(hashOpaqueToken("sample"), hashOpaqueToken("sample"));
  assert.notEqual(hashOpaqueToken("sample"), "sample");
});

test("registration validation normalizes username and nickname", () => {
  const value = validateRegistration({
    full_name: "  Test Participant  ", nickname: "  Test   Kid ",
    username: " TEST_KID ", password: "correct-horse-42",
  });
  assert.equal(value.full_name, "Test Participant");
  assert.equal(value.nickname, "Test Kid");
  assert.equal(value.username, "test_kid");
  assert.equal(normalizeNickname("Ёжик Test!"), "ёжикtest");
});

test("registration rejects short password and unsafe nickname markup", () => {
  assert.throws(() => validateRegistration({
    full_name: "Test", nickname: "Tester", username: "test_kid", password: "short",
  }), { statusCode: 400 });
  assert.throws(() => validateRegistration({
    full_name: "Test", nickname: "<b>Bad</b>", username: "test_kid", password: "correct-horse-42",
  }), { statusCode: 400 });
});
