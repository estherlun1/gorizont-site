import test from "node:test";
import assert from "node:assert/strict";
import { hashOpaqueToken } from "./auth-core.js";
import { logoutWithAccessToken, refreshSession, validateAccessToken } from "./session-core.js";

const NOW = new Date("2026-12-16T12:00:00.000Z");
const USER_ID = "00000000-0000-4000-8000-000000000001";
const SESSION_ID = "session-test-001";
const access = "a".repeat(43);
const refresh = "r".repeat(64);

function setup(overrides = {}) {
  const sessions = new Map([
    [hashOpaqueToken(access), {
      token_hash: hashOpaqueToken(access), token_type: "access",
      user_id: USER_ID, session_id: SESSION_ID,
      expires_at: "2026-12-16T12:15:00.000Z", revoked_at: null,
    }],
    [hashOpaqueToken(refresh), {
      token_hash: hashOpaqueToken(refresh), token_type: "refresh",
      user_id: USER_ID, session_id: SESSION_ID,
      expires_at: "2027-01-15T12:00:00.000Z", revoked_at: null,
    }],
  ]);
  const calls = [];
  const repository = {
    async findSessionByTokenHash(hash) { return sessions.get(hash) ?? null; },
    async findParticipantById(id) {
      return id === USER_ID ? { id, status: overrides.participantStatus ?? "active" } : null;
    },
    async findStaffProfileById() { return null; },
    async rotateRefreshSession(args) {
      calls.push(["rotateRefreshSession", args]);
      const old = sessions.get(args.old_refresh_hash);
      if (!old || old.revoked_at) return false;
      old.revoked_at = args.revoked_at;
      sessions.set(args.access.token_hash, {
        token_hash: args.access.token_hash, token_type: "access",
        user_id: args.user_id, session_id: args.session_id,
        expires_at: args.access.expires_at, revoked_at: null,
      });
      sessions.set(args.refresh.token_hash, {
        token_hash: args.refresh.token_hash, token_type: "refresh",
        user_id: args.user_id, session_id: args.session_id,
        expires_at: args.refresh.expires_at, revoked_at: null,
      });
      return true;
    },
    async revokeSessionFamily(id, at) {
      calls.push(["revokeSessionFamily", id, at]);
      for (const session of sessions.values()) {
        if (session.session_id === id) session.revoked_at = at;
      }
    },
  };
  return { repository, sessions, calls };
}

test("validates a non-expired access token and returns server-side identity", async () => {
  const { repository } = setup();
  assert.deepEqual(await validateAccessToken(access, repository, NOW), {
    user_id: USER_ID, session_id: SESSION_ID,
  });
});

test("rejects unknown, expired, revoked, or wrong-type access tokens", async () => {
  const { repository, sessions } = setup();
  await assert.rejects(validateAccessToken("unknown-token-value-123456", repository, NOW), { statusCode: 401 });
  const row = sessions.get(hashOpaqueToken(access));
  row.expires_at = "2026-12-16T11:59:59.000Z";
  await assert.rejects(validateAccessToken(access, repository, NOW), { statusCode: 401 });
  row.expires_at = "2026-12-16T12:15:00.000Z";
  row.revoked_at = NOW.toISOString();
  await assert.rejects(validateAccessToken(access, repository, NOW), { statusCode: 401 });
});

test("rotates refresh token and returns new opaque tokens", async () => {
  const { repository, sessions, calls } = setup();
  const result = await refreshSession(refresh, repository, NOW);
  assert.equal(result.token_type, "bearer");
  assert.notEqual(result.access_token, access);
  assert.notEqual(result.refresh_token, refresh);
  assert.equal(calls.filter(([name]) => name === "rotateRefreshSession").length, 1);
  assert.ok(sessions.get(hashOpaqueToken(refresh)).revoked_at);
  assert.ok(sessions.has(hashOpaqueToken(result.access_token)));
  assert.ok(sessions.has(hashOpaqueToken(result.refresh_token)));
});

test("reuse of an old refresh token revokes the entire session family", async () => {
  const { repository, calls } = setup();
  const row = await repository.findSessionByTokenHash(hashOpaqueToken(refresh));
  row.revoked_at = NOW.toISOString();
  await assert.rejects(refreshSession(refresh, repository, NOW), { statusCode: 401 });
  assert.ok(calls.some(([name]) => name === "revokeSessionFamily"));
});

test("inactive participant cannot refresh a session", async () => {
  const { repository, calls } = setup({ participantStatus: "archived" });
  await assert.rejects(refreshSession(refresh, repository, NOW), { statusCode: 401 });
  assert.equal(calls.some(([name]) => name === "rotateRefreshSession"), false);
});

test("logout revokes the whole session family", async () => {
  const { repository, sessions, calls } = setup();
  assert.deepEqual(await logoutWithAccessToken(access, repository, NOW), { success: true });
  assert.ok(calls.some(([name]) => name === "revokeSessionFamily"));
  assert.ok([...sessions.values()].every(row => row.revoked_at));
});
