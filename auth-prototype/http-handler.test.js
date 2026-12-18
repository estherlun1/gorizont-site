import test from "node:test";
import assert from "node:assert/strict";
import bcrypt from "bcryptjs";
import { hashOpaqueToken } from "./auth-core.js";
import { createAuthHttpHandler } from "./http-handler.js";

const USER_ID = "00000000-0000-4000-8000-000000000001";
const ACCESS_TOKEN = "a".repeat(43);
const ALLOWED_ORIGIN = "https://gorizont.example";

function event(method, path, body, headers = {}) {
  return {
    httpMethod: method,
    path,
    headers: body === undefined ? headers : { "Content-Type": "application/json", ...headers },
    requestContext: { identity: { sourceIp: "192.0.2.10" } },
    ...(body === undefined ? {} : { body: JSON.stringify(body) }),
  };
}

test("answers CORS preflight only for configured origins", async () => {
  const handler = createAuthHttpHandler({}, { allowedOrigins: [ALLOWED_ORIGIN] });
  const allowed = await handler(event("OPTIONS", "/auth/login", undefined, { Origin: ALLOWED_ORIGIN }));
  assert.equal(allowed.statusCode, 204);
  assert.equal(allowed.headers["access-control-allow-origin"], ALLOWED_ORIGIN);
  const denied = await handler(event("OPTIONS", "/auth/login", undefined, { Origin: "https://attacker.example" }));
  assert.equal(denied.statusCode, 403);
});

test("rejects malformed, oversized and non-JSON request bodies", async () => {
  const handler = createAuthHttpHandler({});
  const malformed = await handler({ httpMethod: "POST", path: "/auth/login", headers: { "Content-Type": "application/json" }, body: "{" });
  assert.equal(malformed.statusCode, 400);
  const oversized = await handler({
    httpMethod: "POST", path: "/auth/login", headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ password: "x".repeat(17 * 1024) }),
  });
  assert.equal(oversized.statusCode, 413);
  const wrongType = await handler({
    httpMethod: "POST", path: "/auth/login", headers: { "Content-Type": "text/plain" }, body: "{}",
  });
  assert.equal(wrongType.statusCode, 415);
});

test("login endpoint delegates to the legacy bcrypt auth core", async () => {
  const password = "correct-horse-42";
  const account = {
    user_id: USER_ID,
    username: "test_kid",
    password_hash: await bcrypt.hash(password, 4),
    password_hash_scheme: "bcrypt",
    auth_state: "active",
    must_reset_password: false,
  };
  let savedPair = null;
  const repository = {
    async findAccountByUsername(username) { return username === account.username ? account : null; },
    async findParticipantById(id) {
      return id === USER_ID ? {
        id: USER_ID, full_name: "Test", nickname: "Tester",
        username: "test_kid", status: "active",
      } : null;
    },
    async findStaffProfileById() { return null; },
    async createSessionPair(pair) { savedPair = pair; },
    async consumeRateLimit() { return 1; },
  };
  const handler = createAuthHttpHandler(repository, {
    rateLimitSecret: "test-only-rate-limit-secret-at-least-32-bytes",
  });
  const result = await handler(event("POST", "/auth/login", {
    username: "test_kid", password,
  }));
  const payload = JSON.parse(result.body);
  assert.equal(result.statusCode, 200);
  assert.equal(payload.success, true);
  assert.equal(payload.participant.id, USER_ID);
  assert.ok(payload.session.access_token);
  assert.ok(savedPair.access.token_hash);
  assert.notEqual(savedPair.access.token_hash, payload.session.access_token);
  assert.equal(result.headers["cache-control"], "no-store");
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
  const handler = createAuthHttpHandler(repository, {
    rateLimitSecret: "test-only-rate-limit-secret-at-least-32-bytes",
  });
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

test("profile endpoint requires a valid bearer token and reads trusted profile", async () => {
  const repository = {
    async findSessionByTokenHash(hash) {
      return hash === hashOpaqueToken(ACCESS_TOKEN) ? {
        token_type: "access", user_id: USER_ID, session_id: "session-1",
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
  const handler = createAuthHttpHandler(repository);
  const missing = await handler(event("GET", "/auth/me"));
  assert.equal(missing.statusCode, 401);
  const valid = await handler(event("GET", "/auth/me", undefined, {
    Authorization: "Bearer " + ACCESS_TOKEN,
  }));
  assert.equal(valid.statusCode, 200);
  assert.equal(JSON.parse(valid.body).user.participant.nickname, "Tester");
});

test("known routes return 405 for unsupported methods and unknown routes return 404", async () => {
  let called = false;
  const handler = createAuthHttpHandler({
    async createParticipantAccount() { called = true; },
  });
  const wrongMethod = await handler(event("DELETE", "/auth/register"));
  assert.equal(wrongMethod.statusCode, 405);
  assert.equal(wrongMethod.headers.allow, "POST");
  const unknown = await handler(event("GET", "/auth/not-real"));
  assert.equal(unknown.statusCode, 404);
  assert.equal(called, false);
});
