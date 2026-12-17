import assert from "node:assert/strict";
import { randomUUID, randomBytes } from "node:crypto";
import bcrypt from "bcryptjs";
import { Driver } from "@ydbjs/core";
import { EnvironCredentialsProvider } from "@ydbjs/auth/environ";
import { query } from "@ydbjs/query";
import { Uuid } from "@ydbjs/value/primitive";
import { loginWithLegacyBcrypt } from "./auth-core.js";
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
const testPassword = randomBytes(24).toString("base64url");
const now = new Date();
const sessionIds = new Set();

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
      (${userUuid}, ${username}, ${passwordHash}, ${"bcrypt"},
       ${"active"}, ${false}, ${now}, ${now})
  `;
  await sql`
    INSERT INTO participants
      (id, full_name, nickname, username, status, created_at,
       must_change_password, temporary_password_expires_at,
       temporary_password_claimed_at, avatar_url, avatar_config, access_role)
    VALUES
      (${userUuid}, ${"CI Test Participant"}, ${"CI Test"},
       ${username}, ${"active"}, ${now}, ${false}, NULL,
       NULL, NULL, ${"{}"}, ${"participant"})
  `;

  const login = await loginWithLegacyBcrypt(
    { username, password: testPassword }, repository, now,
  );
  assert.equal(login.success, true);
  assert.equal(login.participant.id, userId);
  const profile = await repository.getAuthenticatedProfile(userId);
  assert.equal(profile.participant.id, userId);
  assert.equal(profile.participant.nickname, "CI Test");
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

  console.log(JSON.stringify({
    integration: "passed",
    fixture: "temporary synthetic account only",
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
    await sql`DELETE FROM participants WHERE id = ${userUuid}`;
    await sql`DELETE FROM accounts WHERE user_id = ${userUuid}`;
  } finally {
    await driver.close();
  }
}
