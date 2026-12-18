import assert from "node:assert/strict";
import { randomUUID, randomBytes } from "node:crypto";
import bcrypt from "bcryptjs";
import { Driver } from "@ydbjs/core";
import { EnvironCredentialsProvider } from "@ydbjs/auth/environ";
import { query } from "@ydbjs/query";
import { Uuid } from "@ydbjs/value/primitive";
import { loginWithLegacyBcrypt, registerParticipant, changeParticipantPassword, changeTemporaryPassword, adminResetParticipantPassword } from "./auth-core.js";
import { logoutWithAccessToken, refreshSession, validateAccessToken } from "./session-core.js";
import { createYdbAuthRepository } from "./ydb-repository.js";

const connectionString = process.env.YDB_CONNECTION_STRING;
if (!connectionString) throw new Error("YDB_CONNECTION_STRING is required");
if (!process.env.YDB_ACCESS_TOKEN_CREDENTIALS) throw new Error("YDB_ACCESS_TOKEN_CREDENTIALS is required");

const credentialsProvider = new EnvironCredentialsProvider(connectionString);
const driver = new Driver(connectionString, {
  credentialsProvider,
  secureOptions: credentialsProvider.secureOptions,
});

const userId = randomUUID();
const userUuid = new Uuid(userId);
const username = "ci_" + randomBytes(8).toString("hex");
const syntheticNickname = "CI" + randomBytes(8).toString("hex");
const normalizedNickname = syntheticNickname.toLowerCase();
const testPassword = randomBytes(24).toString("base64url");
const now = new Date();
const sessionIds = new Set();
let registeredUserId = null;
let staffOnlyId = null;

try {
  await driver.ready();
  const sql = query(driver);
  const repository = createYdbAuthRepository(sql);
  const passwordHash = await bcrypt.hash(testPassword, 10);

  await sql`
    INSERT INTO accounts
      (user_id, username, password_hash, password_hash_scheme, auth_state,
       must_reset_password, created_at, password_changed_at)
    VALUES
      (${userUuid}, ${username}, ${Buffer.from(passwordHash, "utf8")}, ${"bcrypt"},
       ${"active"}, ${false}, ${now}, ${now})
  `;
  await sql`
    INSERT INTO participants
      (id, full_name, nickname, username, status, created_at,
       must_change_password, temporary_password_expires_at,
       temporary_password_claimed_at, avatar_url, avatar_config, access_role)
    VALUES
      (${userUuid}, ${"CI Test Participant"}, ${syntheticNickname},
       ${username}, ${"active"}, ${now}, ${false}, NULL,
       NULL, NULL, ${"{}"}, ${"participant"})
  `;

  // The repository resolves usernames and nicknames through the indexed identity-key table.
  await sql`
    INSERT INTO auth_identity_keys (identity_type, normalized_value, user_id, created_at)
    VALUES (${"username"}, ${username}, ${userUuid}, ${now})
  `;
  await sql`
    INSERT INTO auth_identity_keys (identity_type, normalized_value, user_id, created_at)
    VALUES (${"nickname"}, ${normalizedNickname}, ${userUuid}, ${now})
  `;
  const nicknameLookup = await repository.findParticipantByNormalizedNickname(normalizedNickname);
  assert.equal(nicknameLookup.id, userId);

  const login = await loginWithLegacyBcrypt(
    { username, password: testPassword }, repository, now,
  );
  assert.equal(login.success, true);
  assert.equal(login.participant.id, userId);
  const profile = await repository.getAuthenticatedProfile(userId);
  assert.equal(profile.participant.id, userId);
  assert.equal(profile.participant.nickname, syntheticNickname);
  assert.equal(profile.participant.status, "active");
  assert.equal(profile.staff, null);
  assert.ok(login.session?.access_token);
  assert.ok(login.session?.refresh_token);

  const firstIdentity = await validateAccessToken(login.session.access_token, repository, now);
  assert.equal(firstIdentity.user_id, userId);
  sessionIds.add(firstIdentity.session_id);

  const rotated = await refreshSession(login.session.refresh_token, repository, now);
  assert.ok(rotated.access_token);
  assert.ok(rotated.refresh_token);
  const secondIdentity = await validateAccessToken(rotated.access_token, repository, now);
  assert.equal(secondIdentity.user_id, userId);

  // Logout is tested before replay detection because replaying a revoked
  // refresh token intentionally revokes the whole session family.
  await logoutWithAccessToken(rotated.access_token, repository, now);
  await assert.rejects(
    validateAccessToken(rotated.access_token, repository, now),
    { statusCode: 401 },
  );

  await assert.rejects(
    refreshSession(login.session.refresh_token, repository, now),
    { statusCode: 401 },
  );

  // A real source account exists with a staff profile but no participant row.
  // Exercise that identity shape using a fully synthetic bcrypt $2a$ credential.
  staffOnlyId = randomUUID();
  const staffOnlyUuid = new Uuid(staffOnlyId);
  const staffOnlyUsername = "ci_staff_" + randomBytes(6).toString("hex");
  const staffOnlyPassword = randomBytes(24).toString("base64url");
  const generatedStaffHash = await bcrypt.hash(staffOnlyPassword, 10);
  // bcryptjs defaults to $2b$; the algorithm is compatible, and replacing only
  // the synthetic prefix exercises the exact legacy $2a$ format from Supabase.
  const staffOnlyHash = generatedStaffHash.slice(0, 2) + "a" + generatedStaffHash.slice(3);
  assert.ok(staffOnlyHash.startsWith("$2a$"), "synthetic fixture must use the legacy $2a$ prefix");
  await sql`
    INSERT INTO accounts
      (user_id, username, password_hash, password_hash_scheme, auth_state,
       must_reset_password, created_at, password_changed_at)
    VALUES
      (${staffOnlyUuid}, ${staffOnlyUsername}, ${Buffer.from(staffOnlyHash, "utf8")}, ${"bcrypt"},
       ${"active"}, ${false}, ${now}, ${now})
  `;
  await sql`
    INSERT INTO staff_profiles (user_id, display_name, role, is_active, created_at)
    VALUES (${staffOnlyUuid}, ${"CI Staff-Only"}, ${"admin"}, ${true}, ${now})
  `;
  await sql`
    INSERT INTO auth_identity_keys (identity_type, normalized_value, user_id, created_at)
    VALUES (${"username"}, ${staffOnlyUsername}, ${staffOnlyUuid}, ${now})
  `;
  const staffLogin = await loginWithLegacyBcrypt(
    { username: staffOnlyUsername, password: staffOnlyPassword }, repository, now,
  );
  assert.equal(staffLogin.success, true);
  assert.equal(staffLogin.participant, null);
  assert.equal(staffLogin.staff?.role, "admin");
  assert.equal(staffLogin.staff?.display_name, "CI Staff-Only");
  const staffProfile = await repository.getAuthenticatedProfile(staffOnlyId);
  assert.equal(staffProfile.participant, null);
  assert.equal(staffProfile.staff?.role, "admin");
  const staffIdentity = await validateAccessToken(staffLogin.session.access_token, repository, now);
  assert.equal(staffIdentity.user_id, staffOnlyId);
  sessionIds.add(staffIdentity.session_id);
  await logoutWithAccessToken(staffLogin.session.access_token, repository, now);

  // Exercise registration, password change, admin reset and one-time temporary password
  // with synthetic identities only. No existing participant rows are modified.
  const registrationPassword = randomBytes(24).toString("base64url");
  const registration = await registerParticipant({
    full_name: "CI Registration Participant",
    nickname: "CI " + randomBytes(4).toString("hex"),
    username: "ci_reg_" + randomBytes(5).toString("hex"),
    password: registrationPassword,
  }, repository, now);
  registeredUserId = registration.participant.id;
  const initialPassword = (await sql`SELECT password_hash FROM accounts WHERE user_id = ${new Uuid(registeredUserId)}`)[0][0].password_hash;
  assert.ok(initialPassword);

  // A normal participant must never be able to invoke the admin reset path.
  await assert.rejects(
    adminResetParticipantPassword({ username: registration.participant.username }, repository, registeredUserId, now),
    { statusCode: 403 },
  );

  // Concurrent duplicate login registration: exactly one transaction may reserve the key.
  const duplicateUsername = "ci_dup_" + randomBytes(5).toString("hex");
  const duplicateAttempts = await Promise.allSettled([1, 2].map(index => registerParticipant({
    full_name: "CI Duplicate " + index,
    nickname: "CI Duplicate " + randomBytes(4).toString("hex"),
    username: duplicateUsername,
    password: randomBytes(24).toString("base64url"),
  }, repository, now)));
  const duplicateWinners = duplicateAttempts.filter(item => item.status === "fulfilled");
  assert.equal(duplicateWinners.length, 1, "concurrent duplicate username registration must have exactly one winner");
  const duplicateUserId = duplicateWinners[0].value.participant.id;
  await sql`DELETE FROM auth_identity_keys WHERE user_id = ${new Uuid(duplicateUserId)}`;
  await sql`DELETE FROM participants WHERE id = ${new Uuid(duplicateUserId)}`;
  await sql`DELETE FROM accounts WHERE user_id = ${new Uuid(duplicateUserId)}`;

  const changedPassword = randomBytes(24).toString("base64url");
  // The registration password is generated explicitly to verify a real password transition.
  const changeResult = await changeParticipantPassword({
    current_password: registrationPassword,
    new_password: changedPassword,
  }, repository, registeredUserId, now);
  assert.equal(changeResult.success, true);

  const afterChangeLogin = await loginWithLegacyBcrypt({
    username: registration.participant.username, password: changedPassword,
  }, repository, now);
  assert.equal(afterChangeLogin.success, true);

  const reset = await adminResetParticipantPassword({
    username: registration.participant.username,
  }, repository, staffOnlyId, now);
  const temporaryLogin = await loginWithLegacyBcrypt({
    username: registration.participant.username, password: reset.temporary_password,
  }, repository, now);
  assert.equal(temporaryLogin.must_change_password, true);
  assert.equal("session" in temporaryLogin, false);

  const finalPassword = randomBytes(24).toString("base64url");
  const temporaryChange = await changeTemporaryPassword({
    username: registration.participant.username,
    temporary_password: reset.temporary_password,
    new_password: finalPassword,
  }, repository, now);
  assert.equal(temporaryChange.success, true);
  await assert.rejects(changeTemporaryPassword({
    username: registration.participant.username,
    temporary_password: reset.temporary_password,
    new_password: randomBytes(24).toString("base64url"),
  }, repository, now), { statusCode: 401 });
  const finalLogin = await loginWithLegacyBcrypt({
    username: registration.participant.username, password: finalPassword,
  }, repository, now);
  assert.equal(finalLogin.success, true);

  console.log(JSON.stringify({
    integration: "passed",
    fixture: "temporary synthetic accounts only",
    registration: "passed",
    password_change: "passed",
    admin_reset: "passed",
    temporary_password_one_time_change: "passed",
    participant_cannot_admin_reset: "passed",
    concurrent_duplicate_username: "passed",
    legacy_bcrypt_2a: "passed",
    staff_only_login_without_participant_profile: "passed",
    staff_admin_reset: "passed",
    login: "passed",
    access_validation: "passed",
    refresh_rotation: "passed",
    old_refresh_reuse_rejected: "passed",
    logout_revocation: "passed",
    production_data_touched: false,
  }));
} finally {
  // Best-effort cleanup of this run's random synthetic fixture only.
  try {
    const sql = query(driver);
    const sessions = await sql`
      SELECT DISTINCT session_id FROM auth_sessions WHERE user_id = ${userUuid}
    `;
    for (const set of sessions ?? []) {
      for (const row of set ?? []) sessionIds.add(String(row.session_id));
    }
    for (const sessionId of sessionIds) {
      await sql`DELETE FROM auth_sessions WHERE session_id = ${sessionId}`;
    }
    if (registeredUserId) {
      await sql`DELETE FROM auth_sessions WHERE user_id = ${new Uuid(registeredUserId)}`;
      await sql`DELETE FROM auth_identity_keys WHERE user_id = ${new Uuid(registeredUserId)}`;
      await sql`DELETE FROM participants WHERE id = ${new Uuid(registeredUserId)}`;
      await sql`DELETE FROM accounts WHERE user_id = ${new Uuid(registeredUserId)}`;
    }
    if (staffOnlyId) {
      const staffUuid = new Uuid(staffOnlyId);
      await sql`DELETE FROM auth_sessions WHERE user_id = ${staffUuid}`;
      await sql`DELETE FROM auth_identity_keys WHERE user_id = ${staffUuid}`;
      await sql`DELETE FROM staff_profiles WHERE user_id = ${staffUuid}`;
      await sql`DELETE FROM accounts WHERE user_id = ${staffUuid}`;
    }
    await sql`DELETE FROM auth_identity_keys WHERE user_id = ${userUuid}`;
    await sql`DELETE FROM participants WHERE id = ${userUuid}`;
    await sql`DELETE FROM accounts WHERE user_id = ${userUuid}`;
  } finally {
    await driver.close();
  }
}
