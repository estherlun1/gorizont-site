import test from "node:test";
import assert from "node:assert/strict";
import bcrypt from "bcryptjs";
import { hashOpaqueToken } from "./auth-core.js";
import { createCsrfToken } from "./cookie-session.js";
import { createAuthHttpHandler, AUTH_ROUTE_ALLOWLIST, APP_ROUTE_ALLOWLIST } from "./http-handler.js";

const USER_ID = "00000000-0000-4000-8000-000000000001";
const ACCESS_TOKEN = "a".repeat(43);
const REFRESH_TOKEN = "r".repeat(64);
const ALLOWED_ORIGIN = "https://gorizont.example";
const CSRF_SECRET = "test-only-csrf-hmac-secret-with-at-least-32-bytes";
const RATE_LIMIT_SECRET = "test-only-rate-limit-secret-at-least-32-bytes";
const SESSION_ID = "session-1";

function event(method, path, body, headers = {}, cookies) {
  return {
    httpMethod: method,
    path,
    headers: {
      Origin: ALLOWED_ORIGIN,
      ...(body === undefined ? {} : { "Content-Type": "application/json" }),
      ...headers,
    },
    requestContext: { identity: { sourceIp: "192.0.2.10" } },
    ...(cookies ? { cookies } : {}),
    ...(body === undefined ? {} : { body: JSON.stringify(body) }),
  };
}

function options(extra = {}) {
  return {
    allowedOrigins: [ALLOWED_ORIGIN],
    csrfSecret: CSRF_SECRET,
    ...extra,
  };
}

test("normalizes the public /api/v1 prefix used by Yandex API Gateway", async () => {
  const submitted = [];
  const repository = {
    async consumeRateLimit() { return 1; },
    async createPasswordResetRequest(input) { submitted.push(input); return { created: false }; },
  };
  const handler = createAuthHttpHandler(repository, options({ rateLimitSecret: RATE_LIMIT_SECRET }));
  const result = await handler(event("POST", "/api/v1/auth/password-reset-requests", {
    username: "test_kid", full_name: "Тестовый Участник", nickname: "ТестНик",
  }));
  assert.equal(result.statusCode, 200);
  assert.equal(JSON.parse(result.body).success, true);
  assert.equal(submitted.length, 1);
  assert.equal(submitted[0].username, "test_kid");
});

test("answers credentialed CORS preflight only for configured origins", async () => {
  const handler = createAuthHttpHandler({}, options());
  const allowed = await handler(event("OPTIONS", "/auth/login"));
  assert.equal(allowed.statusCode, 204);
  assert.equal(allowed.headers["access-control-allow-origin"], ALLOWED_ORIGIN);
  assert.equal(allowed.headers["access-control-allow-credentials"], "true");
  assert.match(allowed.headers["access-control-allow-headers"], /X-CSRF-Token/);
  assert.match(allowed.headers["access-control-allow-headers"], /Authorization/);
  assert.match(allowed.headers["access-control-allow-headers"], /X-Gorizont-Refresh-Token/);
  assert.match(allowed.headers["access-control-allow-methods"], /PATCH/);
  const denied = await handler(event("OPTIONS", "/auth/login", undefined, { Origin: "https://attacker.example" }));
  assert.equal(denied.statusCode, 403);
});

test("rejects missing, null and untrusted origins", async () => {
  const handler = createAuthHttpHandler({}, options());
  for (const origin of ["", "null", "https://attacker.example"]) {
    const headers = origin ? { Origin: origin } : { Origin: undefined };
    const result = await handler(event("GET", "/auth/me", undefined, headers));
    assert.equal(result.statusCode, 403);
  }
});

test("rejects malformed, oversized and non-JSON request bodies", async () => {
  const handler = createAuthHttpHandler({}, options());
  const malformed = await handler({
    ...event("POST", "/auth/login", undefined),
    headers: { Origin: ALLOWED_ORIGIN, "Content-Type": "application/json" },
    body: "{",
  });
  assert.equal(malformed.statusCode, 400);
  const oversized = await handler({
    ...event("POST", "/auth/login", undefined),
    headers: { Origin: ALLOWED_ORIGIN, "Content-Type": "application/json" },
    body: JSON.stringify({ password: "x".repeat(17 * 1024) }),
  });
  assert.equal(oversized.statusCode, 413);
  const wrongType = await handler({
    ...event("POST", "/auth/login", undefined),
    headers: { Origin: ALLOWED_ORIGIN, "Content-Type": "text/plain" },
    body: "{}",
  });
  assert.equal(wrongType.statusCode, 415);
});

test("login sets two HttpOnly cookies and never returns raw session tokens", async () => {
  const password = "correct-horse-42";
  const account = {
    user_id: USER_ID,
    username: "test_kid",
    password_hash: await bcrypt.hash(password, 4),
    password_hash_scheme: "bcrypt",
    auth_state: "active",
    must_reset_password: false,
  };
  const sessions = new Map();
  const repository = {
    async findAccountByUsername(username) { return username === account.username ? account : null; },
    async findParticipantById(id) {
      return id === USER_ID ? {
        id: USER_ID, full_name: "Test", nickname: "Tester",
        username: "test_kid", status: "active",
      } : null;
    },
    async findStaffProfileById() { return null; },
    async createSessionPair(pair) {
      sessions.set(pair.access.token_hash, {
        token_type: "access", user_id: pair.user_id, session_id: pair.session_id,
        expires_at: pair.access.expires_at, revoked_at: null,
      });
      sessions.set(pair.refresh.token_hash, {
        token_type: "refresh", user_id: pair.user_id, session_id: pair.session_id,
        expires_at: pair.refresh.expires_at, revoked_at: null,
      });
    },
    async findSessionByTokenHash(hash) { return sessions.get(hash) ?? null; },
    async consumeRateLimit() { return 1; },
  };
  const handler = createAuthHttpHandler(repository, options({ rateLimitSecret: RATE_LIMIT_SECRET }));
  const result = await handler(event("POST", "/auth/login", {
    username: "test_kid", password,
  }));
  const payload = JSON.parse(result.body);
  assert.equal(result.statusCode, 200);
  assert.equal(payload.success, true);
  assert.equal(payload.participant.id, USER_ID);
  assert.equal(payload.session_id, undefined);
  assert.equal(payload.user_id, undefined);
  assert.ok(payload.csrf_token);
  assert.equal(payload.session, undefined);
  assert.equal(payload.access_token, undefined);
  assert.equal(payload.refresh_token, undefined);
  const cookies = result.multiValueHeaders["Set-Cookie"];
  assert.equal(cookies.length, 2);
  assert.ok(cookies.every(value => /Secure/.test(value) && /HttpOnly/.test(value)));
  assert.ok(cookies.some(value => value.startsWith("__Host-gorizont_access=")));
  assert.ok(cookies.some(value => value.startsWith("__Host-gorizont_refresh=")));
  assert.equal(result.headers["access-control-allow-credentials"], "true");
  assert.equal(result.headers["cache-control"], "no-store");
  assert.equal(result.headers["x-content-type-options"], "nosniff");
  assert.equal(result.headers["x-frame-options"], "DENY");
  assert.equal(result.headers["referrer-policy"], "no-referrer");
  assert.equal(result.headers["content-security-policy"], "default-src 'none'; base-uri 'none'; frame-ancestors 'none'");
  assert.match(result.headers["strict-transport-security"], /^max-age=31536000$/);
});

test("login endpoint returns 429 with Retry-After after the username bucket is exhausted", async () => {
  const counts = new Map();
  const repository = {
    async consumeRateLimit({ bucket_hash }) {
      const count = (counts.get(bucket_hash) ?? 0) + 1;
      counts.set(bucket_hash, count);
      return count;
    },
    async findAccountByUsername() { return null; },
  };
  const handler = createAuthHttpHandler(repository, options({ rateLimitSecret: RATE_LIMIT_SECRET }));
  for (let i = 0; i < 8; i++) {
    const result = await handler(event("POST", "/auth/login", {
      username: "test_kid", password: "wrong-password",
    }));
    assert.equal(result.statusCode, 401);
  }
  const blocked = await handler(event("POST", "/auth/login", {
    username: "test_kid", password: "wrong-password",
  }));
  assert.equal(blocked.statusCode, 429);
  assert.ok(Number(blocked.headers["retry-after"]) > 0);
  assert.match(JSON.parse(blocked.body).error, /Слишком много попыток/);
});

test("profile endpoint authenticates from API Gateway v2 cookies", async () => {
  const repository = {
    async findSessionByTokenHash(hash) {
      return hash === hashOpaqueToken(ACCESS_TOKEN) ? {
        token_type: "access", user_id: USER_ID, session_id: SESSION_ID,
        expires_at: "2099-01-01T00:00:00.000Z", revoked_at: null,
      } : null;
    },
    async findParticipantById(id) { return id === USER_ID ? { id, status: "active" } : null; },
    async findStaffProfileById() { return null; },
    async getAuthenticatedProfile(id) {
      assert.equal(id, USER_ID);
      return { participant: { id: USER_ID, nickname: "Tester" }, staff: null };
    },
  };
  const handler = createAuthHttpHandler(repository, options());
  const missing = await handler(event("GET", "/auth/me"));
  assert.equal(missing.statusCode, 401);
  const bearerOnly = await handler(event("GET", "/auth/me", undefined, {
    Authorization: "Bearer " + ACCESS_TOKEN,
  }));
  assert.equal(bearerOnly.statusCode, 401);
  const valid = await handler(event("GET", "/auth/me", undefined, {}, [
    `__Host-gorizont_access=${ACCESS_TOKEN}`,
  ]));
  assert.equal(valid.statusCode, 200);
  assert.equal(JSON.parse(valid.body).user.participant.nickname, "Tester");
});

test("CSRF endpoint can reissue a session-bound token after page reload", async () => {
  const repository = {
    async findSessionByTokenHash(hash) {
      return hash === hashOpaqueToken(REFRESH_TOKEN) ? {
        token_type: "refresh", user_id: USER_ID, session_id: SESSION_ID,
        expires_at: "2099-01-01T00:00:00.000Z", revoked_at: null,
      } : null;
    },
    async findParticipantById(id) { return id === USER_ID ? { id, status: "active" } : null; },
    async findStaffProfileById() { return null; },
  };
  const handler = createAuthHttpHandler(repository, options());
  const result = await handler(event("GET", "/auth/csrf", undefined, {}, [
    `__Host-gorizont_refresh=${REFRESH_TOKEN}`,
  ]));
  assert.equal(result.statusCode, 200);
  assert.equal(JSON.parse(result.body).csrf_token, createCsrfToken(SESSION_ID, CSRF_SECRET));
});

test("known routes return 405 for unsupported methods and unknown routes return 404", async () => {
  const handler = createAuthHttpHandler({}, options());
  const wrongMethod = await handler(event("DELETE", "/auth/register"));
  assert.equal(wrongMethod.statusCode, 405);
  assert.equal(wrongMethod.headers.allow, "POST");
  const unknown = await handler(event("GET", "/auth/not-real"));
  assert.equal(unknown.statusCode, 404);
});


test("logout requires CSRF, revokes the session family and clears both cookies", async () => {
  let revoked = null;
  const repository = {
    async findSessionByTokenHash(hash) {
      return hash === hashOpaqueToken(ACCESS_TOKEN) ? {
        token_type: "access", user_id: USER_ID, session_id: SESSION_ID,
        expires_at: "2099-01-01T00:00:00.000Z", revoked_at: null,
      } : null;
    },
    async findParticipantById(id) { return id === USER_ID ? { id, status: "active" } : null; },
    async findStaffProfileById() { return null; },
    async revokeSessionFamily(sessionId, at) { revoked = { sessionId, at }; },
  };
  const handler = createAuthHttpHandler(repository, options());
  const cookies = [`__Host-gorizont_access=${ACCESS_TOKEN}`];
  const rejected = await handler(event("POST", "/auth/logout", {}, {}, cookies));
  assert.equal(rejected.statusCode, 403);
  assert.equal(revoked, null);

  const csrf = createCsrfToken(SESSION_ID, CSRF_SECRET);
  const accepted = await handler(event("POST", "/auth/logout", {}, {
    "X-CSRF-Token": csrf,
  }, cookies));
  assert.equal(accepted.statusCode, 200);
  assert.deepEqual(revoked.sessionId, SESSION_ID);
  assert.equal(accepted.multiValueHeaders["Set-Cookie"].length, 2);
  assert.ok(accepted.multiValueHeaders["Set-Cookie"].every(value => /Max-Age=0/.test(value)));
  assert.equal(JSON.parse(accepted.body).success, true);
});


test("refresh rejects access and refresh cookies from different session families", async () => {
  let rotated = false;
  const repository = {
    async consumeRateLimit() { return 1; },
    async findSessionByTokenHash(hash) {
      if (hash === hashOpaqueToken(ACCESS_TOKEN)) {
        return {
          token_type: "access", user_id: USER_ID, session_id: SESSION_ID,
          expires_at: "2099-01-01T00:00:00.000Z", revoked_at: null,
        };
      }
      if (hash === hashOpaqueToken(REFRESH_TOKEN)) {
        return {
          token_type: "refresh", user_id: USER_ID, session_id: "another-session",
          expires_at: "2099-01-01T00:00:00.000Z", revoked_at: null,
        };
      }
      return null;
    },
    async findParticipantById(id) { return id === USER_ID ? { id, status: "active" } : null; },
    async findStaffProfileById() { return null; },
    async rotateRefreshSession() { rotated = true; return true; },
  };
  const handler = createAuthHttpHandler(repository, options({ rateLimitSecret: RATE_LIMIT_SECRET }));
  const result = await handler(event("POST", "/auth/refresh", {}, {
    "X-CSRF-Token": createCsrfToken(SESSION_ID, CSRF_SECRET),
  }, [
    `__Host-gorizont_access=${ACCESS_TOKEN}`,
    `__Host-gorizont_refresh=${REFRESH_TOKEN}`,
  ]));
  assert.equal(result.statusCode, 401);
  assert.equal(rotated, false);
});


test("economy routes derive participant identity from the HttpOnly session, not request JSON", async () => {
  const calls = [];
  const repository = {
    async findSessionByTokenHash(hash) {
      return hash === hashOpaqueToken(ACCESS_TOKEN) ? {
        token_type: "access", user_id: USER_ID, session_id: SESSION_ID,
        expires_at: "2099-01-01T00:00:00.000Z", revoked_at: null,
      } : null;
    },
    async findParticipantById(id) { return id === USER_ID ? { id, status: "active" } : null; },
    async findStaffProfileById() { return null; },
    async updateOwnNickname(input, userId) { calls.push(["auth-nickname", input.nickname, userId]); return { success: true, nickname: input.nickname }; },
    async consumeRateLimit() { return 1; },
  };
  const economyRepository = {
    async awardDailyGame(input, principal) {
      calls.push({ operation: "daily", input, principal });
      return { pointsAwarded: 20 };
    },
    async deductRegularPoints(input, principal) {
      calls.push({ operation: "penalty", input, principal });
      return { deducted: input.amount };
    },
  };
  const handler = createAuthHttpHandler(repository, options({
    rateLimitSecret: RATE_LIMIT_SECRET, economyRepository,
  }));
  const cookies = [`__Host-gorizont_access=${ACCESS_TOKEN}`];
  const csrf = createCsrfToken(SESSION_ID, CSRF_SECRET);
  const daily = await handler(event("POST", "/economy/daily-game", {
    game_slug: "backpack", score: 16, idempotency_key: "daily-test-123",
    participant_id: "00000000-0000-4000-8000-000000000099",
    wallet_type: "winter_test", reward_points: 99999,
  }, { "X-CSRF-Token": csrf }, cookies));
  assert.equal(daily.statusCode, 200);
  assert.equal(calls[0].principal.userId, USER_ID);
  assert.equal(calls[0].input.participantId, undefined);
  assert.equal(calls[0].input.walletType, undefined);
  assert.equal(calls[0].input.rewardPoints, undefined);

  const penalty = await handler(event("POST", "/economy/admin/penalty", {
    participant_id: "00000000-0000-4000-8000-000000000099",
    amount: 10, idempotency_key: "penalty-test-123",
    admin_id: "00000000-0000-4000-8000-000000000099",
  }, { "X-CSRF-Token": csrf }, cookies));
  assert.equal(penalty.statusCode, 200);
  assert.equal(calls[1].principal.userId, USER_ID);
  assert.equal(calls[1].input.adminId, undefined);
  assert.equal(calls[1].input.participantId, "00000000-0000-4000-8000-000000000099");
});


test("profile GET and avatar-config PATCH use the authenticated session identity", async () => {
  const calls = [];
  const profile = {
    id: USER_ID, nickname: "Tester", username: "test_kid",
    avatar_url: null, avatar_config: {},
  };
  const repository = {
    async findSessionByTokenHash(hash) {
      return hash === hashOpaqueToken(ACCESS_TOKEN) ? {
        token_type: "access", user_id: USER_ID, session_id: SESSION_ID,
        expires_at: "2099-01-01T00:00:00.000Z", revoked_at: null,
      } : null;
    },
    async findParticipantById(id) { return id === USER_ID ? { id, status: "active" } : null; },
    async findStaffProfileById() { return null; },
    async getOwnProfile(id) {
      calls.push(["get", id]);
      assert.equal(id, USER_ID);
      return profile;
    },
    async updateOwnAvatarConfig(id, config) {
      calls.push(["update", id, config]);
      assert.equal(id, USER_ID);
      profile.avatar_config = config;
      return profile;
    },
  };
  const handler = createAuthHttpHandler(repository, options());
  const cookies = [`__Host-gorizont_access=${ACCESS_TOKEN}`];
  const loaded = await handler(event("GET", "/profile/me", undefined, {}, cookies));
  assert.equal(loaded.statusCode, 200);
  assert.equal(JSON.parse(loaded.body).profile.id, USER_ID);
  const versioned = await handler(event("GET", "/api/v1/profile/me", undefined, {}, cookies));
  assert.equal(versioned.statusCode, 200);

  const avatarConfig = {
    version: 2, character: "bear", top: 2, topKind: "tshirts",
    bottom: 3, bottomKind: "pants", shoes: 1,
    personality: { primary: "curious", secondary: "dreamy" },
  };
  const denied = await handler(event("PATCH", "/profile/me/avatar-config", {
    avatar_config: avatarConfig,
  }, {}, cookies));
  assert.equal(denied.statusCode, 403);

  const saved = await handler(event("PATCH", "/profile/me/avatar-config", {
    avatar_config: avatarConfig,
    participant_id: "00000000-0000-4000-8000-000000000099",
  }, { "X-CSRF-Token": createCsrfToken(SESSION_ID, CSRF_SECRET) }, cookies));
  assert.equal(saved.statusCode, 400, "unknown fields must be rejected");

  const valid = await handler(event("PATCH", "/profile/me/avatar-config", {
    avatar_config: avatarConfig,
  }, { "X-CSRF-Token": createCsrfToken(SESSION_ID, CSRF_SECRET) }, cookies));
  assert.equal(valid.statusCode, 200);
  assert.equal(calls.at(-1)[1], USER_ID);
  assert.deepEqual(calls.at(-1)[2], avatarConfig);
});

test("profile routes reject caller-supplied identity and arbitrary avatar URLs", async () => {
  const repository = {
    async findSessionByTokenHash(hash) {
      return hash === hashOpaqueToken(ACCESS_TOKEN) ? {
        token_type: "access", user_id: USER_ID, session_id: SESSION_ID,
        expires_at: "2099-01-01T00:00:00.000Z", revoked_at: null,
      } : null;
    },
    async findParticipantById(id) { return id === USER_ID ? { id, status: "active" } : null; },
    async findStaffProfileById() { return null; },
  };
  const handler = createAuthHttpHandler(repository, options());
  const result = await handler(event("PATCH", "/profile/me/avatar-config", {
    avatar_url: "https://attacker.example/avatar.webp",
  }, { "X-CSRF-Token": createCsrfToken(SESSION_ID, CSRF_SECRET) }, [
    `__Host-gorizont_access=${ACCESS_TOKEN}`,
  ]));
  assert.equal(result.statusCode, 400);
});


test("avatar upload authenticates and calls the private Avatar Function before updating only the own profile", async () => {
  const calls = [];
  const profile = { id: USER_ID, status: "active", avatar_url: "https://storage.yandexcloud.net/gorizont-avatars/participant-avatars/" + USER_ID + "/avatar.webp", avatar_config: {} };
  const repository = {
    async findSessionByTokenHash(hash) { return hash === hashOpaqueToken(ACCESS_TOKEN) ? { token_type: "access", user_id: USER_ID, session_id: SESSION_ID, expires_at: "2099-01-01T00:00:00.000Z", revoked_at: null } : null; },
    async findParticipantById(id) { return id === USER_ID ? { id, status: "active" } : null; },
    async findStaffProfileById() { return null; },
    async updateOwnAvatarUrl(id, url) { assert.equal(id, USER_ID); profile.avatar_url = url; return profile; },
  };
  const handler = createAuthHttpHandler(repository, options({ avatarUploader: async input => { calls.push(input); return { avatar_url: profile.avatar_url, size_bytes: 16 }; } }));
  const bytes = Buffer.alloc(16); bytes.write("RIFF", 0, "ascii"); bytes.write("WEBP", 8, "ascii");
  const uploadEvent = { httpMethod: "POST", path: "/profile/me/avatar", headers: { Origin: ALLOWED_ORIGIN, "Content-Type": "image/webp", "X-CSRF-Token": createCsrfToken(SESSION_ID, CSRF_SECRET) }, cookies: ["__Host-gorizont_access=" + ACCESS_TOKEN], isBase64Encoded: true, body: bytes.toString("base64") };
  const result = await handler(uploadEvent, { token: { access_token: "app-runtime-iam-token" } });
  assert.equal(result.statusCode, 200, `avatar upload response: ${result.body}`);
  assert.equal(calls.length, 1);
  assert.equal(calls[0].userId, USER_ID);
  assert.equal(calls[0].event, uploadEvent);
  assert.equal(calls[0].context.token.access_token, "app-runtime-iam-token");
  assert.equal(profile.avatar_url, "https://storage.yandexcloud.net/gorizont-avatars/participant-avatars/" + USER_ID + "/avatar.webp");
});

test("avatar upload requires a session before invoking the private Avatar Function", async () => {
  let invoked = false;
  const repository = { async findSessionByTokenHash() { return null; }, async findParticipantById() { return null; }, async findStaffProfileById() { return null; } };
  const handler = createAuthHttpHandler(repository, options({ avatarUploader: async () => { invoked = true; return {}; } }));
  const result = await handler(event("POST", "/profile/me/avatar", {}));
  assert.equal(result.statusCode, 401);
  assert.equal(invoked, false);
});

test("admin participant and site-access routes authenticate, enforce CSRF, and delegate to YDB repository", async () => {
  const calls = [];
  const authRepository = {
    async findSessionByTokenHash(hash) {
      return hash === hashOpaqueToken(ACCESS_TOKEN) ? {
        token_type: "access", user_id: USER_ID, session_id: SESSION_ID,
        expires_at: "2099-01-01T00:00:00.000Z", revoked_at: null,
      } : null;
    },
    async findParticipantById(id) { return id === USER_ID ? { id, status: "active" } : null; },
    async findStaffProfileById() { return { role: "admin", is_active: true }; },
    async consumeRateLimit() { return 1; },
  };
  const economyRepository = {
    async listAdminParticipants(_input, principal) {
      calls.push(["list", principal.userId]); return { success: true, participants: [] };
    },
    async updateParticipantAccessRole(input, principal) {
      calls.push(["role", input, principal.userId]); return { success: true, access_role: input.accessRole };
    },
    async getSiteAccessMode(principal) {
      calls.push(["getMode", principal.userId]); return { success: true, mode: "open_all" };
    },
    async setSiteAccessMode(input, principal) {
      calls.push(["setMode", input.mode, principal.userId]); return { success: true, mode: input.mode };
    },
    async getPublicSiteAccessMode() { return { success: true, mode: "closed_profile" }; },
    async getPublicSeasonalTheme() { return { success: true, season: "winter" }; },
    async getSeasonalTheme(principal) { calls.push(["getSeason", principal.userId]); return { success: true, season: "normal" }; },
    async setSeasonalTheme(input, principal) { calls.push(["setSeason", input.season, principal.userId]); return { success: true, season: input.season }; },
  };
  const handler = createAuthHttpHandler(authRepository, options({
    rateLimitSecret: RATE_LIMIT_SECRET, economyRepository,
  }));
  const cookies = [`__Host-gorizont_access=${ACCESS_TOKEN}`];
  const list = await handler(event("GET", "/admin/participants", undefined, {}, cookies));
  assert.equal(list.statusCode, 200);
  assert.deepEqual(JSON.parse(list.body).participants, []);

  const noCsrf = await handler(event("POST", "/admin/participants/role", {
    participant_id: USER_ID, access_role: "participant",
  }, {}, cookies));
  assert.equal(noCsrf.statusCode, 403);

  const csrf = createCsrfToken(SESSION_ID, CSRF_SECRET);
  const role = await handler(event("POST", "/admin/participants/role", {
    participant_id: USER_ID, access_role: "participant",
  }, { "X-CSRF-Token": csrf }, cookies));
  assert.equal(role.statusCode, 200);
  assert.equal(JSON.parse(role.body).access_role, "participant");

  const mode = await handler(event("GET", "/site/access/admin", undefined, {}, cookies));
  assert.equal(mode.statusCode, 200);
  assert.equal(JSON.parse(mode.body).mode, "open_all");
  const setMode = await handler(event("POST", "/site/access/admin", { mode: "open_all" },
    { "X-CSRF-Token": csrf }, cookies));
  assert.equal(setMode.statusCode, 200);
  assert.equal(JSON.parse(setMode.body).mode, "open_all");

  const publicMode = await handler(event("GET", "/site/access"));
  assert.equal(publicMode.statusCode, 200);
  assert.equal(JSON.parse(publicMode.body).mode, "closed_profile");
  const appearance = await handler(event("GET", "/site/appearance"));
  assert.equal(appearance.statusCode, 200);
  assert.equal(JSON.parse(appearance.body).season, "winter");
  const adminAppearance = await handler(event("GET", "/site/appearance/admin", undefined, {}, cookies));
  assert.equal(adminAppearance.statusCode, 200);
  assert.equal(JSON.parse(adminAppearance.body).season, "normal");
  const setAppearance = await handler(event("POST", "/site/appearance/admin", { season: "summer" },
    { "X-CSRF-Token": csrf }, cookies));
  assert.equal(setAppearance.statusCode, 200);
  assert.equal(JSON.parse(setAppearance.body).season, "summer");
  assert.deepEqual(calls.map(call => call[0]), ["list", "role", "getMode", "setMode", "getSeason", "setSeason"]);
});


test("support routes authenticate from session cookies, require CSRF for writes, and delegate safely", async () => {
  const calls = [];
  const authRepository = {
    async findSessionByTokenHash(hash) {
      return hash === hashOpaqueToken(ACCESS_TOKEN) ? {
        token_type: "access", user_id: USER_ID, session_id: SESSION_ID,
        expires_at: "2099-01-01T00:00:00.000Z", revoked_at: null,
      } : null;
    },
    async findParticipantById(id) { return id === USER_ID ? { id, status: "active" } : null; },
    async findStaffProfileById() { return { role: "admin", is_active: true }; },
    async consumeRateLimit() { return 1; },
  };
  const supportRepository = {
    async listOwnRequests(_input, principal) {
      calls.push(["mine", principal.userId]); return { success: true, requests: [], replies: [] };
    },
    async submitRequest(input, principal) {
      calls.push(["submit", input.category, principal.userId]); return { success: true, request: { id: "request-1" } };
    },
    async listAdminRequests(_input, principal) {
      calls.push(["admin-list", principal.userId]); return { success: true, requests: [], participants: [], replies: [] };
    },
    async updateRequest(input, principal) {
      calls.push(["admin-update", input.status, principal.userId]); return { success: true, request: input };
    },
    async replyToRequest(input, principal) {
      calls.push(["admin-reply", input.message, principal.userId]); return { success: true, reply: input };
    },
  };
  const handler = createAuthHttpHandler(authRepository, options({
    rateLimitSecret: RATE_LIMIT_SECRET, supportRepository,
  }));
  const cookies = [`__Host-gorizont_access=${ACCESS_TOKEN}`];
  const mine = await handler(event("GET", "/support/requests", undefined, {}, cookies));
  assert.equal(mine.statusCode, 200);

  const request = {
    category: "bug", topic: "Ошибка в игре",
    description: "После прохождения лабиринта результат не сохраняется.",
    attachment_url: "https://disk.yandex.ru/d/example",
  };
  const noCsrf = await handler(event("POST", "/support/requests", request, {}, cookies));
  assert.equal(noCsrf.statusCode, 403);
  const csrf = createCsrfToken(SESSION_ID, CSRF_SECRET);
  const submitted = await handler(event("POST", "/support/requests", request,
    { "X-CSRF-Token": csrf }, cookies));
  assert.equal(submitted.statusCode, 201);

  const adminList = await handler(event("GET", "/support/admin/requests", undefined, {}, cookies));
  assert.equal(adminList.statusCode, 200);
  const updated = await handler(event("PATCH", "/support/admin/requests", {
    request_id: "00000000-0000-4000-8000-000000000002",
    status: "in_progress", admin_note: "Проверяем.",
  }, { "X-CSRF-Token": csrf }, cookies));
  assert.equal(updated.statusCode, 200);
  const replied = await handler(event("POST", "/support/admin/replies", {
    request_id: "00000000-0000-4000-8000-000000000002", message: "Исправим в ближайшем обновлении.",
  }, { "X-CSRF-Token": csrf }, cookies));
  assert.equal(replied.statusCode, 201);
  assert.deepEqual(calls.map(call => call[0]), [
    "mine", "submit", "admin-list", "admin-update", "admin-reply",
  ]);
  assert.ok(calls.every(call => call.at(-1) === USER_ID));
});

test("support admin routes reject non-admin staff even when authenticated", async () => {
  const authRepository = {
    async findSessionByTokenHash(hash) {
      return hash === hashOpaqueToken(ACCESS_TOKEN) ? {
        token_type: "access", user_id: USER_ID, session_id: SESSION_ID,
        expires_at: "2099-01-01T00:00:00.000Z", revoked_at: null,
      } : null;
    },
    async findParticipantById(id) { return id === USER_ID ? { id, status: "active" } : null; },
    async findStaffProfileById() { return { role: "creator", is_active: true }; },
    async consumeRateLimit() { return 1; },
  };
  const supportRepository = {
    async listAdminRequests() { const error = new Error("Недостаточно прав."); error.code = "FORBIDDEN"; throw error; },
  };
  const handler = createAuthHttpHandler(authRepository, options({
    rateLimitSecret: RATE_LIMIT_SECRET, supportRepository,
  }));
  const result = await handler(event("GET", "/support/admin/requests", undefined, {}, [
    `__Host-gorizont_access=${ACCESS_TOKEN}`,
  ]));
  assert.equal(result.statusCode, 403);
});


test("notification routes authenticate, enforce CSRF, and delegate all notification actions", async () => {
  const calls = [];
  const authRepository = {
    async findSessionByTokenHash(hash) {
      return hash === hashOpaqueToken(ACCESS_TOKEN) ? {
        token_type: "access", user_id: USER_ID, session_id: SESSION_ID,
        expires_at: "2099-01-01T00:00:00.000Z", revoked_at: null,
      } : null;
    },
    async findParticipantById(id) { return id === USER_ID ? { id, status: "active" } : null; },
    async findStaffProfileById() { return { role: "admin", is_active: true }; },
    async consumeRateLimit() { return 1; },
  };
  const notificationsRepository = {
    async listOwnNotifications(_input, principal) {
      calls.push(["list", principal.userId]); return { success: true, notifications: [], unread_count: 0 };
    },
    async unreadCount(_input, principal) {
      calls.push(["count", principal.userId]); return { success: true, unread_count: 2 };
    },
    async markNotificationRead(input, principal) {
      calls.push(["read", input.notification_id, principal.userId]); return { success: true, updated: true };
    },
    async markAllNotificationsRead(_input, principal) {
      calls.push(["read-all", principal.userId]); return { success: true, updated_count: 2 };
    },
    async getPreferences(_input, principal) {
      calls.push(["preferences", principal.userId]); return { success: true, preferences: { friend_requests: true } };
    },
    async updatePreference(input, principal) {
      calls.push(["update-preference", input.key, input.value, principal.userId]);
      return { success: true, preferences: { [input.key]: input.value } };
    },
    async savePushSubscription(input, principal) {
      calls.push(["save-push", input.endpoint, principal.userId]); return { success: true, push_enabled: true };
    },
    async removePushSubscription(input, principal) {
      calls.push(["remove-push", input.endpoint, principal.userId]); return { success: true, push_enabled: false };
    },
  };
  const handler = createAuthHttpHandler(authRepository, options({
    rateLimitSecret: RATE_LIMIT_SECRET, notificationsRepository,
  }));
  const cookies = [`__Host-gorizont_access=${ACCESS_TOKEN}`];

  const list = await handler(event("GET", "/notifications", undefined, {}, cookies));
  assert.equal(list.statusCode, 200);
  assert.equal(JSON.parse(list.body).unread_count, 0);
  const count = await handler(event("GET", "/notifications/unread-count", undefined, {}, cookies));
  assert.equal(count.statusCode, 200);
  assert.equal(JSON.parse(count.body).unread_count, 2);
  const preferences = await handler(event("GET", "/notifications/preferences", undefined, {}, cookies));
  assert.equal(preferences.statusCode, 200);

  const noCsrf = await handler(event("POST", "/notifications/read-all", {}, {}, cookies));
  assert.equal(noCsrf.statusCode, 403);
  const csrf = createCsrfToken(SESSION_ID, CSRF_SECRET);
  const read = await handler(event("POST", "/notifications/read", {
    notification_id: "00000000-0000-4000-8000-000000000002",
  }, { "X-CSRF-Token": csrf }, cookies));
  assert.equal(read.statusCode, 200);
  const readAll = await handler(event("POST", "/notifications/read-all", {},
    { "X-CSRF-Token": csrf }, cookies));
  assert.equal(JSON.parse(readAll.body).updated_count, 2);
  const updated = await handler(event("PATCH", "/notifications/preferences", {
    key: "friend_requests", value: false,
  }, { "X-CSRF-Token": csrf }, cookies));
  assert.equal(updated.statusCode, 200);
  const endpoint = "https://fcm.googleapis.com/fcm/send/subscription-token";
  const saved = await handler(event("POST", "/notifications/push-subscriptions", {
    endpoint, keys: { p256dh: "p256dh-example-key-1234567890", auth: "auth-example-key-1234567890" },
  }, { "X-CSRF-Token": csrf }, cookies));
  assert.equal(saved.statusCode, 201);
  const removed = await handler(event("POST", "/notifications/push-subscriptions/remove", {
    endpoint,
  }, { "X-CSRF-Token": csrf }, cookies));
  assert.equal(removed.statusCode, 200);

  assert.deepEqual(calls.map(call => call[0]), [
    "list", "count", "preferences", "read", "read-all", "update-preference", "save-push", "remove-push",
  ]);
  assert.ok(calls.every(call => call.at(-1) === USER_ID));
});

test("notification routes reject missing sessions and do not call the repository", async () => {
  let called = false;
  const authRepository = {
    async findSessionByTokenHash() { return null; },
    async consumeRateLimit() { return 1; },
  };
  const notificationsRepository = {
    async listOwnNotifications() { called = true; return { success: true }; },
  };
  const handler = createAuthHttpHandler(authRepository, options({
    rateLimitSecret: RATE_LIMIT_SECRET, notificationsRepository,
  }));
  const result = await handler(event("GET", "/notifications", undefined, {}, [
    `__Host-gorizont_access=${"z".repeat(43)}`,
  ]));
  assert.equal(result.statusCode, 401);
  assert.equal(called, false);
});


test("social routes authenticate, enforce CSRF on writes and use the signed-in user", async () => {
  const calls = [];
  const authRepository = {
    async findSessionByTokenHash(hash) {
      return hash === hashOpaqueToken(ACCESS_TOKEN) ? {
        token_type: "access", user_id: USER_ID, session_id: SESSION_ID,
        expires_at: "2099-01-01T00:00:00.000Z", revoked_at: null,
      } : null;
    },
    async findParticipantById(id) { return id === USER_ID ? { id, status: "active" } : null; },
    async findStaffProfileById() { return null; },
    async updateOwnNickname(input, userId) { calls.push(["auth-nickname", input.nickname, userId]); return { success: true, nickname: input.nickname }; },
    async consumeRateLimit() { return 1; },
  };
  const socialRepository = {
    async searchFriends(input, principal) {
      calls.push(["search", input.query, principal.userId]); return { success: true, results: [] };
    },
    async listFriends(_input, principal) {
      calls.push(["friends", principal.userId]); return { success: true, results: [] };
    },
    async listFriendRequests(input, principal) {
      calls.push([input.direction, principal.userId]); return { success: true, results: [] };
    },
    async sendFriendRequest(input, principal) {
      calls.push(["send", input.participant_id, principal.userId]); return { success: true };
    },
    async respondFriendRequest(input, principal) {
      calls.push(["respond", input.request_id, input.accept, principal.userId]); return { success: true };
    },
    async getFriendProgress(input, principal) {
      calls.push(["profile", input.participant_id, principal.userId]); return { success: true, achievements: [] };
    },
    async updateNickname(input, principal) {
      calls.push(["nickname", input.nickname, principal.userId]); return { success: true, nickname: input.nickname };
    },
    async getOwnAchievements(_input, principal) {
      calls.push(["achievements", principal.userId]); return { success: true, achievements: [] };
    },
  };
  const handler = createAuthHttpHandler(authRepository, options({
    rateLimitSecret: RATE_LIMIT_SECRET, socialRepository,
  }));
  const cookies = [`__Host-gorizont_access=${ACCESS_TOKEN}`];

  for (const [method, path] of [
    ["GET", "/social/friends"],
    ["GET", "/social/friends/requests/incoming"],
    ["GET", "/social/friends/requests/outgoing"],
  ]) {
    const response = await handler(event(method, path, undefined, {}, cookies));
    assert.equal(response.statusCode, 200);
  }
  const noCsrf = await handler(event("POST", "/social/friends/requests", {
    participant_id: "00000000-0000-4000-8000-000000000003",
  }, {}, cookies));
  assert.equal(noCsrf.statusCode, 403);

  const csrf = createCsrfToken(SESSION_ID, CSRF_SECRET);
  const post = (path, body) => handler(event("POST", path, body, {
    "X-CSRF-Token": csrf,
  }, cookies));
  assert.equal((await post("/social/friends/search", { query: "Ром" })).statusCode, 200);
  assert.equal((await post("/social/friends/requests", {
    participant_id: "00000000-0000-4000-8000-000000000003",
  })).statusCode, 201);
  assert.equal((await post("/social/friends/requests/respond", {
    request_id: "00000000-0000-4000-8000-000000000004", accept: true,
  })).statusCode, 200);
  assert.equal((await post("/social/friends/profile", {
    participant_id: "00000000-0000-4000-8000-000000000003",
  })).statusCode, 200);
  assert.equal((await post("/auth/update-nickname", { nickname: "НовыйНик" })).statusCode, 200);
  assert.equal((await handler(event("POST", "/auth/update-nickname", { nickname: "НикБезCSRF" }, {}, cookies))).statusCode, 403);
  assert.equal((await handler(event("GET", "/social/achievements", undefined, {}, cookies))).statusCode, 200);

  assert.deepEqual(calls.map(call => call[0]), [
    "friends", "incoming", "outgoing", "search", "send", "respond", "profile", "auth-nickname", "achievements",
  ]);
  assert.ok(calls.every(call => call.at(-1) === USER_ID));
  assert.ok(calls.some(call => call[0] === "auth-nickname" && call[1] === "НовыйНик" && call[2] === USER_ID));
});

test("social routes reject unauthenticated requests before calling the social repository", async () => {
  let called = false;
  const authRepository = {
    async findSessionByTokenHash() { return null; },
    async consumeRateLimit() { return 1; },
  };
  const socialRepository = {
    async listFriends() { called = true; return { success: true, results: [] }; },
  };
  const handler = createAuthHttpHandler(authRepository, options({
    rateLimitSecret: RATE_LIMIT_SECRET, socialRepository,
  }));
  const response = await handler(event("GET", "/social/friends"));
  assert.equal(response.statusCode, 401);
  assert.equal(called, false);
});


test("route allowlist prevents Auth-only routes from running in the App API", async () => {
  const repository = {
    async findAccountByUsername() { throw new Error("account repository must not be reached"); },
    async consumeRateLimit() { return 1; },
  };
  const handler = createAuthHttpHandler(repository, options({
    rateLimitSecret: RATE_LIMIT_SECRET,
    allowedRoutes: ["/profile/me", "/profile/me/avatar", "/economy/daily-game"],
  }));

  const blockedLogin = await handler(event("POST", "/auth/login", {
    username: "test_kid", password: "example-password",
  }));
  assert.equal(blockedLogin.statusCode, 404);

  const missingAvatarService = await handler(event("POST", "/profile/me/avatar", {}));
  assert.notEqual(missingAvatarService.statusCode, 404);

  const blockedNickname = await handler(event("POST", "/social/nickname", { nickname: "new-name" }));
  assert.equal(blockedNickname.statusCode, 404);

  const blockedPreflight = await handler(event("OPTIONS", "/auth/login"));
  assert.equal(blockedPreflight.statusCode, 404);

  const allowedProfileRoute = await handler(event("GET", "/profile/me"));
  assert.equal(allowedProfileRoute.statusCode, 401);
  assert.notEqual(allowedProfileRoute.statusCode, 404);
});


test("password reset routes are exposed only by the Auth Function", () => {
  assert.ok(AUTH_ROUTE_ALLOWLIST.includes("/auth/password-reset-requests"));
  assert.ok(AUTH_ROUTE_ALLOWLIST.includes("/auth/admin/password-reset-requests"));
  assert.equal(APP_ROUTE_ALLOWLIST.includes("/auth/password-reset-requests"), false);
  assert.equal(APP_ROUTE_ALLOWLIST.includes("/auth/admin/password-reset-requests"), false);
});

test("achievement reward outbox is exposed only through the authenticated App API", async () => {
  const calls = [];
  const repository = {
    async consumeRateLimit() { return 1; },
    async findSessionByTokenHash(hash) {
      return hash === hashOpaqueToken(ACCESS_TOKEN) ? {
        token_type: "access", user_id: USER_ID, session_id: SESSION_ID,
        expires_at: "2099-01-01T00:00:00.000Z", revoked_at: null,
      } : null;
    },
    async findParticipantById(id) { return id === USER_ID ? { id, status: "active" } : null; },
    async findStaffProfileById() { return null; },
  };
  const economyRepository = {
    async processPendingAchievementRewards(input, principal) {
      calls.push({ input, principal });
      return { processed: 1, points_awarded: 15 };
    },
  };
  assert.ok(APP_ROUTE_ALLOWLIST.includes("/economy/achievement/rewards/process"));
  assert.equal(AUTH_ROUTE_ALLOWLIST.includes("/economy/achievement/rewards/process"), false);
  const handler = createAuthHttpHandler(repository, options({ rateLimitSecret: RATE_LIMIT_SECRET, economyRepository }));
  const cookies = [`__Host-gorizont_access=${ACCESS_TOKEN}`];
  const noCsrf = await handler(event("POST", "/economy/achievement/rewards/process", {}, {}, cookies));
  assert.equal(noCsrf.statusCode, 403);
  const csrf = createCsrfToken(SESSION_ID, CSRF_SECRET);
  const result = await handler(event("POST", "/economy/achievement/rewards/process", {}, { "X-CSRF-Token": csrf }, cookies));
  assert.equal(result.statusCode, 200);
  assert.deepEqual(JSON.parse(result.body), { processed: 1, points_awarded: 15 });
  assert.equal(calls.length, 1);
  assert.equal(calls[0].principal.userId, USER_ID);
});

test("public password reset request is rate-limited and does not reveal account existence", async () => {
  const submitted = [];
  const repository = {
    async consumeRateLimit() { return 1; },
    async createPasswordResetRequest(input) { submitted.push(input); return { created: false }; },
  };
  const handler = createAuthHttpHandler(repository, options({ rateLimitSecret: RATE_LIMIT_SECRET }));
  const result = await handler(event("POST", "/auth/password-reset-requests", {
    username: "child_01", full_name: "Иван Иванов", nickname: "Ромашка",
  }));
  assert.equal(result.statusCode, 200);
  const payload = JSON.parse(result.body);
  assert.equal(payload.success, true);
  assert.match(payload.message, /Если данные совпадают/);
  assert.equal(JSON.stringify(payload).includes("created"), false);
  assert.equal(submitted.length, 1);
  assert.equal(submitted[0].username, "child_01");
});

test("admin password reset queue requires an administrator session and CSRF on changes", async () => {
  const actions = [];
  const repository = {
    async consumeRateLimit() { return 1; },
    async findSessionByTokenHash(hash) {
      return hash === hashOpaqueToken(ACCESS_TOKEN) ? {
        token_type: "access", user_id: USER_ID, session_id: SESSION_ID,
        expires_at: "2099-01-01T00:00:00.000Z", revoked_at: null,
      } : null;
    },
    async findParticipantById(id) { return id === USER_ID ? { id, status: "active" } : null; },
    async findStaffProfileById(id) {
      return id === USER_ID ? { user_id: USER_ID, role: "admin", is_active: true } : null;
    },
    async listPasswordResetRequests(id) {
      actions.push(["list", id]);
      return { success: true, requests: [] };
    },
    async markPasswordResetRequestInProgress(input) {
      actions.push(["progress", input]);
    },
  };
  const handler = createAuthHttpHandler(repository, options({ rateLimitSecret: RATE_LIMIT_SECRET }));
  const cookies = [`__Host-gorizont_access=${ACCESS_TOKEN}`];

  const list = await handler(event("GET", "/auth/admin/password-reset-requests", undefined, {}, cookies));
  assert.equal(list.statusCode, 200);
  assert.deepEqual(JSON.parse(list.body).requests, []);

  const denied = await handler(event("POST", "/auth/admin/password-reset-requests", {
    request_id: "00000000-0000-4000-8000-000000000002",
    action: "mark_in_progress",
    admin_note: "Проверяем",
  }, {}, cookies));
  assert.equal(denied.statusCode, 403);
  assert.equal(actions.length, 1);

  const accepted = await handler(event("POST", "/auth/admin/password-reset-requests", {
    request_id: "00000000-0000-4000-8000-000000000002",
    action: "mark_in_progress",
    admin_note: "Проверяем",
  }, { "X-CSRF-Token": createCsrfToken(SESSION_ID, CSRF_SECRET) }, cookies));
  assert.equal(accepted.statusCode, 200);
  assert.deepEqual(JSON.parse(accepted.body), { success: true, status: "in_progress" });
  assert.equal(actions.length, 2);
  assert.equal(actions[1][0], "progress");
  assert.equal(actions[1][1].admin_id, USER_ID);
});


test("isolated test stack can authenticate bearer session headers when third-party cookies are unavailable", async () => {
  const password = "correct-horse-42";
  const account = {
    user_id: USER_ID, username: "test_kid",
    password_hash: await bcrypt.hash(password, 4),
    password_hash_scheme: "bcrypt", auth_state: "active", must_reset_password: false,
  };
  const sessions = new Map();
  const repository = {
    async consumeRateLimit() { return 1; },
    async findAccountByUsername(username) { return username === account.username ? account : null; },
    async findParticipantById(id) {
      return id === USER_ID ? {
        id: USER_ID, full_name: "Test", nickname: "Tester",
        username: "test_kid", status: "active",
      } : null;
    },
    async findStaffProfileById() { return null; },
    async createSessionPair(pair) {
      sessions.set(pair.access.token_hash, {
        token_type: "access", user_id: pair.user_id, session_id: pair.session_id,
        expires_at: pair.access.expires_at, revoked_at: null,
      });
      sessions.set(pair.refresh.token_hash, {
        token_type: "refresh", user_id: pair.user_id, session_id: pair.session_id,
        expires_at: pair.refresh.expires_at, revoked_at: null,
      });
    },
    async findSessionByTokenHash(hash) { return sessions.get(hash) ?? null; },
    async getAuthenticatedProfile(id) {
      assert.equal(id, USER_ID);
      return { participant: { id: USER_ID, nickname: "Tester" }, staff: null };
    },
  };
  const handler = createAuthHttpHandler(repository, options({
    rateLimitSecret: RATE_LIMIT_SECRET,
    allowBearerTestSessions: true,
  }));
  const login = await handler(event("POST", "/auth/login", {
    username: "test_kid", password,
  }));
  const payload = JSON.parse(login.body);
  assert.equal(login.statusCode, 200);
  assert.ok(payload.test_session.access_token);
  assert.ok(payload.test_session.refresh_token);

  const restored = await handler(event("GET", "/auth/me", undefined, {
    Authorization: "Bearer " + payload.test_session.access_token,
    "X-Gorizont-Refresh-Token": payload.test_session.refresh_token,
  }));
  assert.equal(restored.statusCode, 200);
  assert.equal(JSON.parse(restored.body).user.participant.nickname, "Tester");
});


test("test bearer session overrides stale cookies after a browser token rotation", async () => {
  const password = "correct-horse-42";
  const account = {
    user_id: USER_ID, username: "test_kid",
    password_hash: await bcrypt.hash(password, 4),
    password_hash_scheme: "bcrypt", auth_state: "active", must_reset_password: false,
  };
  const sessions = new Map();
  const repository = {
    async consumeRateLimit() { return 1; },
    async findAccountByUsername(username) { return username === account.username ? account : null; },
    async findParticipantById(id) {
      return id === USER_ID ? {
        id: USER_ID, full_name: "Test", nickname: "Tester",
        username: "test_kid", status: "active",
      } : null;
    },
    async findStaffProfileById() { return null; },
    async createSessionPair(pair) {
      sessions.set(pair.access.token_hash, {
        token_type: "access", user_id: pair.user_id, session_id: pair.session_id,
        expires_at: pair.access.expires_at, revoked_at: null,
      });
      sessions.set(pair.refresh.token_hash, {
        token_type: "refresh", user_id: pair.user_id, session_id: pair.session_id,
        expires_at: pair.refresh.expires_at, revoked_at: null,
      });
    },
    async findSessionByTokenHash(hash) { return sessions.get(hash) ?? null; },
    async getAuthenticatedProfile(id) {
      assert.equal(id, USER_ID);
      return { participant: { id: USER_ID, nickname: "Tester" }, staff: null };
    },
  };
  const handler = createAuthHttpHandler(repository, options({
    rateLimitSecret: RATE_LIMIT_SECRET, allowBearerTestSessions: true,
  }));
  const login = await handler(event("POST", "/auth/login", {
    username: "test_kid", password,
  }));
  const testSession = JSON.parse(login.body).test_session;
  assert.ok(testSession?.access_token && testSession?.refresh_token);

  const staleAccess = "s".repeat(43);
  const staleRefresh = "t".repeat(64);
  const restored = await handler(event("GET", "/auth/me", undefined, {
    Authorization: "Bearer " + testSession.access_token,
    "X-Gorizont-Refresh-Token": testSession.refresh_token,
  }, [
    "__Host-gorizont_access=" + staleAccess,
    "__Host-gorizont_refresh=" + staleRefresh,
  ]));
  assert.equal(restored.statusCode, 200);
  assert.equal(JSON.parse(restored.body).user.participant.nickname, "Tester");
});


test("admin nickname correction is Auth-only, CSRF-protected and uses the signed-in administrator identity", async () => {
  const calls = [];
  const repository = {
    async findSessionByTokenHash(hash) {
      return hash === hashOpaqueToken(ACCESS_TOKEN) ? {
        token_type: "access", user_id: USER_ID, session_id: SESSION_ID,
        expires_at: "2099-01-01T00:00:00.000Z", revoked_at: null,
      } : null;
    },
    async findParticipantById(id) {
      return id === USER_ID ? { id, status: "active" } : null;
    },
    async findStaffProfileById(id) {
      return id === USER_ID ? { user_id: USER_ID, role: "admin", is_active: true } : null;
    },
    async consumeRateLimit() { return 1; },
    async adminUpdateParticipantNickname(input, actorId) {
      calls.push({ input, actorId });
      return { success: true, participant_id: input.participant_id, nickname: input.nickname };
    },
  };
  assert.ok(AUTH_ROUTE_ALLOWLIST.includes("/auth/admin/update-participant-nickname"));
  assert.equal(APP_ROUTE_ALLOWLIST.includes("/auth/admin/update-participant-nickname"), false);
  const handler = createAuthHttpHandler(repository, options({ rateLimitSecret: RATE_LIMIT_SECRET }));
  const cookies = [`__Host-gorizont_access=${ACCESS_TOKEN}`];
  const body = {
    participant_id: "00000000-0000-4000-8000-000000000009",
    nickname: "НовыйЛеснойНик",
    reason: "Исправление некорректного ника",
  };
  const missingCsrf = await handler(event("POST", "/auth/admin/update-participant-nickname", body, {}, cookies));
  assert.equal(missingCsrf.statusCode, 403);

  const valid = await handler(event("POST", "/auth/admin/update-participant-nickname", body, {
    "X-CSRF-Token": createCsrfToken(SESSION_ID, CSRF_SECRET),
  }, cookies));
  assert.equal(valid.statusCode, 200);
  assert.equal(JSON.parse(valid.body).nickname, body.nickname);
  assert.equal(calls.length, 1);
  assert.equal(calls[0].actorId, USER_ID);
  assert.equal(calls[0].input.participant_id, body.participant_id);
});


test("social friend-request writes accept a valid refresh session when the access cookie has expired", async () => {
  const sessions = new Map([
    [hashOpaqueToken(REFRESH_TOKEN), {
      token_type: "refresh", user_id: USER_ID, session_id: SESSION_ID,
      expires_at: "2099-01-01T00:00:00.000Z", revoked_at: null,
    }],
  ]);
  const repository = {
    async findSessionByTokenHash(hash) { return sessions.get(hash) ?? null; },
    async findParticipantById(id) {
      return id === USER_ID ? { id, status: "active" } : null;
    },
    async findStaffProfileById() { return null; },
    async consumeRateLimit() { return 1; },
  };
  const calls = [];
  const socialRepository = {
    async sendFriendRequest(body, principal) {
      calls.push({ body, principal });
      return { success: true };
    },
  };
  const handler = createAuthHttpHandler(repository, options({
    socialRepository, rateLimitSecret: RATE_LIMIT_SECRET,
  }));
  const result = await handler(event("POST", "/social/friends/requests", {
    participant_id: "00000000-0000-4000-8000-000000000009",
  }, {
    "X-CSRF-Token": createCsrfToken(SESSION_ID, CSRF_SECRET),
  }, [
    "__Host-gorizont_access=" + "x".repeat(43),
    "__Host-gorizont_refresh=" + REFRESH_TOKEN,
  ]));
  assert.equal(result.statusCode, 201);
  assert.equal(calls.length, 1);
  assert.equal(calls[0].principal.userId, USER_ID);
});
