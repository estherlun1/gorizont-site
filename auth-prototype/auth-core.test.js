import test from "node:test";
import assert from "node:assert/strict";
import bcrypt from "bcryptjs";
import { hashOpaqueToken, loginWithLegacyBcrypt, normalizeUsername, validateRegistration, normalizeNickname, registerParticipant, changeParticipantPassword, changeTemporaryPassword, adminResetParticipantPassword } from "./auth-core.js";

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
  assert.equal(result.session.session_id, pair.session_id);
  assert.equal(result.session.user_id, USER_ID);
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
    email: "parent@example.com", username: " TEST_KID ", password: "correct-horse-42",
  });
  assert.equal(value.full_name, "Test Participant");
  assert.equal(value.nickname, "Test Kid");
  assert.equal(value.username, "test_kid");
  assert.equal(normalizeNickname("Ёжик Test!"), "ёжикtest");
});

test("registration rejects short password and unsafe nickname markup", () => {
  assert.throws(() => validateRegistration({
    full_name: "Test", nickname: "Tester", email: "parent@example.com", username: "test_kid", password: "short",
  }), { statusCode: 400 });
  assert.throws(() => validateRegistration({
    full_name: "Test", nickname: "<b>Bad</b>", email: "parent@example.com", username: "test_kid", password: "correct-horse-42",
  }), { statusCode: 400 });
});


test("registration collapses whitespace and rejects control characters", () => {
  const value = validateRegistration({
    full_name: "Test Participant", nickname: "  Test   Kid  ",
    email: "parent@example.com", username: "test_kid", password: "correct-horse-42",
  });
  assert.equal(value.nickname, "Test Kid");
  assert.throws(() => validateRegistration({
    full_name: "Test Participant", nickname: "Bad\u0000Name",
    email: "parent@example.com", username: "test_kid", password: "correct-horse-42",
  }), { statusCode: 400 });
});

test("registration creates bcrypt account and rejects blocked nickname", async () => {
  let created = null;
  const repository = {
    async findBlockedNicknameTerms() { return ["badword"]; },
    async findAccountByUsername(username) { return null; },
    async findParticipantByNormalizedNickname() { return null; },
    async createParticipantAccount(data) { created = data; },
  };
  const result = await registerParticipant({
    full_name: "Test Participant", nickname: "Friendly Kid",
    email: "parent@example.com", username: "new_kid", password: "correct-horse-42",
  }, repository, NOW);
  assert.equal(result.success, true);
  assert.equal(created.username, "new_kid");
  assert.equal(created.password_hash_scheme, "bcrypt");
  assert.equal(await bcrypt.compare("correct-horse-42", created.password_hash), true);
  await assert.rejects(registerParticipant({
    full_name: "Test Participant", nickname: "Badword123",
    email: "parent@example.com", username: "other_kid", password: "correct-horse-42",
  }, repository, NOW), { statusCode: 400 });
});

test("registration rejects identities already present in migrated account tables", async () => {
  const repository = {
    async findBlockedNicknameTerms() { return []; },
    async findAccountByUsername(username) { return username === "legacy_user" ? { user_id: USER_ID } : null; },
    async findParticipantByNormalizedNickname(value) { return value === "legacykid" ? { id: USER_ID } : null; },
    async createParticipantAccount() { throw new Error("must not create duplicate identity"); },
  };
  await assert.rejects(registerParticipant({
    full_name: "New Participant", nickname: "Fresh Nick",
    email: "fresh@example.com", username: "legacy_user", password: "correct-horse-42",
  }, repository, NOW), { statusCode: 409 });
  await assert.rejects(registerParticipant({
    full_name: "New Participant", nickname: "Legacy Kid",
    email: "legacy@example.com", username: "new_user", password: "correct-horse-42",
  }, repository, NOW), { statusCode: 409 });
});

test("participant can change password only with current password and old sessions are revoked", async () => {
  const account = {
    user_id: USER_ID, username: "test_kid",
    password_hash: await bcrypt.hash("correct-horse-42", 4), auth_state: "active",
  };
  let update = null;
  const repository = {
    async findAccountById(id) { assert.equal(id, USER_ID); return account; },
    async updatePassword(...args) { update = args; },
  };
  await assert.rejects(changeParticipantPassword({
    current_password: "wrong", new_password: "new-secure-pass-43",
  }, repository, USER_ID, NOW), { statusCode: 401 });
  await changeParticipantPassword({
    current_password: "correct-horse-42", new_password: "new-secure-pass-43",
  }, repository, USER_ID, NOW);
  assert.equal(await bcrypt.compare("new-secure-pass-43", update[1]), true);
  assert.equal(update[3].clearTemporary, true);
});

test("temporary password is one-time, expires after 24 hours and requires atomic claim", async () => {
  const temporary = "temporary-secret";
  const hash = await bcrypt.hash(temporary, 4);
  const account = { user_id: USER_ID, username: "test_kid", password_hash: hash,
    auth_state: "active", must_reset_password: true };
  const participant = { id: USER_ID, status: "active", must_change_password: true,
    temporary_password_expires_at: new Date(NOW.getTime() + 86400000).toISOString(),
    temporary_password_claimed_at: null };
  let claimed = false;
  let updated = false;
  const repository = {
    async findAccountByUsername() { return account; },
    async findParticipantById() { return participant; },
    async consumeTemporaryPasswordAndUpdatePassword() { if (claimed) return false; claimed = true; updated = true; return true; },
  };
  const result = await changeTemporaryPassword({
    username: "test_kid", temporary_password: temporary, new_password: "new-secure-pass-43",
  }, repository, NOW);
  assert.equal(result.success, true);
  assert.equal(updated, true);
  await assert.rejects(changeTemporaryPassword({
    username: "test_kid", temporary_password: temporary, new_password: "new-secure-pass-44",
  }, repository, NOW), { statusCode: 409 });
});

test("only active admin can reset participant password", async () => {
  let reset = null;
  const repository = {
    async findStaffProfileById() { return { role: "admin", is_active: true }; },
    async findParticipantByUsername(username) {
      return { id: USER_ID, username, status: "active" };
    },
    async setTemporaryPassword(...args) { reset = args; },
  };
  const result = await adminResetParticipantPassword({ username: "test_kid" }, repository, USER_ID, NOW);
  assert.equal(result.success, true);
  assert.equal(result.expires_at, new Date(NOW.getTime() + 86400000).toISOString());
  assert.equal(await bcrypt.compare(result.temporary_password, reset[1]), true);
  repository.findStaffProfileById = async () => ({ role: "creator", is_active: true });
  await assert.rejects(adminResetParticipantPassword({ username: "test_kid" }, repository, USER_ID, NOW), { statusCode: 403 });
});


test("siblings may share one parent email address", async () => {
  const created = [];
  const repository = {
    async findBlockedNicknameTerms() { return []; },
    async findRegistrationConflicts() { return { login: null, nickname: null }; },
    async createParticipantAccount(data) { created.push(data); },
  };
  for (const [username, nickname] of [["child_one", "First Kid"], ["child_two", "Second Kid"]]) {
    await registerParticipant({
      full_name: "Test Family", nickname, username,
      email: "parent@example.com", password: "correct-horse-42",
    }, repository, NOW);
  }
  assert.equal(created.length, 2);
  assert.ok(created.every(item => item.email === "parent@example.com"));
});


test("registration confirms a committed identity key before normalizing a YDB transaction race to HTTP 409", async () => {
  let conflictLookupCount = 0;
  const transactionRace = Object.assign(new Error("YDB transaction was aborted"), { code: "TRANSACTION_ABORTED" });
  const repository = {
    async findBlockedNicknameTerms() { return []; },
    async findRegistrationConflicts() {
      conflictLookupCount += 1;
      return conflictLookupCount === 1 ? { login: null, nickname: null } : { login: { user_id: "winner" }, nickname: null };
    },
    async createParticipantAccount() { throw transactionRace; },
  };
  await assert.rejects(registerParticipant({
    full_name: "Concurrent Participant", nickname: "Concurrent Kid",
    email: "parent@example.com", username: "concurrent_kid", password: "correct-horse-42",
  }, repository, NOW), { statusCode: 409, message: "Логин или никнейм уже используются." });
  assert.equal(conflictLookupCount, 2);
});

test("registration preserves unrelated YDB errors when no identity key was committed", async () => {
  const databaseError = Object.assign(new Error("YDB temporarily unavailable"), { code: "UNAVAILABLE" });
  const repository = {
    async findBlockedNicknameTerms() { return []; },
    async findRegistrationConflicts() { return { login: null, nickname: null }; },
    async createParticipantAccount() { throw databaseError; },
  };
  await assert.rejects(registerParticipant({
    full_name: "Database Failure", nickname: "Database Kid",
    email: "parent@example.com", username: "database_kid", password: "correct-horse-42",
  }, repository, NOW), error => error === databaseError);
});
