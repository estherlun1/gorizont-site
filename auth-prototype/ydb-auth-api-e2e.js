import assert from "node:assert/strict";
import { randomBytes } from "node:crypto";
import { Driver } from "@ydbjs/core";
import { EnvironCredentialsProvider } from "@ydbjs/auth/environ";
import { query } from "@ydbjs/query";
import { Uuid } from "@ydbjs/value/primitive";

const connectionString = process.env.YDB_CONNECTION_STRING ?? "";
const gatewayBaseUrl = process.env.YANDEX_TEST_GATEWAY_URL ?? "";
const allowedOrigin = process.env.AUTH_ALLOWED_ORIGIN ?? "";

const EXPECTED_DATABASE_ID = "etnofu6o1378vhl61amp";
const EXPECTED_GATEWAY = "https://d5d8v399dneu5gjjrm0o.pzzsjmlr.apigw.yandexcloud.net";

if (!connectionString.includes(EXPECTED_DATABASE_ID)) {
  throw new Error("Refusing to run: YDB_CONNECTION_STRING is not the isolated gorizont-test database.");
}
if (gatewayBaseUrl !== EXPECTED_GATEWAY) {
  throw new Error("Refusing to run: YANDEX_TEST_GATEWAY_URL is not the verified gorizont-test API Gateway.");
}
if (!/^https:\/\/[A-Za-z0-9.-]+$/.test(allowedOrigin)) {
  throw new Error("AUTH_ALLOWED_ORIGIN must be one HTTPS origin without a path.");
}
if (!process.env.YDB_ACCESS_TOKEN_CREDENTIALS) {
  throw new Error("YDB_ACCESS_TOKEN_CREDENTIALS is required.");
}

const username = "ci_e2e_" + randomBytes(8).toString("hex");
const nickname = "CI E2E " + randomBytes(4).toString("hex");
const password = randomBytes(24).toString("base64url");
const fullName = "CI API E2E Participant";

const credentialsProvider = new EnvironCredentialsProvider(connectionString);
const driver = new Driver(connectionString, {
  credentialsProvider,
  secureOptions: credentialsProvider.secureOptions,
});
const sql = query(driver);

function textValue(value) {
  return value == null ? "" : value instanceof Uint8Array
    ? new TextDecoder().decode(value) : String(value);
}

async function request(path, { method = "GET", body, cookie, csrfToken } = {}) {
  const headers = { Origin: allowedOrigin };
  if (body !== undefined) headers["Content-Type"] = "application/json";
  if (cookie) headers.Cookie = cookie;
  if (csrfToken) headers["X-CSRF-Token"] = csrfToken;

  const response = await fetch(gatewayBaseUrl + path, {
    method,
    headers,
    body: body === undefined ? undefined : JSON.stringify(body),
    redirect: "error",
  });
  const raw = await response.text();
  let data = null;
  try { data = raw ? JSON.parse(raw) : null; } catch { /* retain raw response for diagnostics */ }
  return { response, data, raw };
}

function cookiesFrom(response) {
  const rawCookies = typeof response.headers.getSetCookie === "function"
    ? response.headers.getSetCookie()
    : [response.headers.get("set-cookie") ?? ""];
  const pairs = [];
  for (const raw of rawCookies) {
    for (const match of raw.matchAll(/(__Host-gorizont_(?:access|refresh)=[^;,\s]+)/g)) {
      pairs.push(match[1]);
    }
  }
  const access = pairs.find(value => value.startsWith("__Host-gorizont_access="));
  const refresh = pairs.find(value => value.startsWith("__Host-gorizont_refresh="));
  assert.ok(access, "Auth response must set the access cookie.");
  assert.ok(refresh, "Auth response must set the refresh cookie.");
  return [access, refresh].join("; ");
}

async function findSyntheticAccountId() {
  const result = await sql`SELECT user_id FROM accounts WHERE username = ${username} LIMIT 1`;
  const row = result?.[0]?.[0];
  return row ? textValue(row.user_id) : null;
}

async function cleanupSyntheticAccount(accountId) {
  const id = new Uuid(accountId);

  const resetRows = await sql`SELECT id FROM password_reset_requests WHERE participant_id = ${id}`;
  for (const row of resetRows?.[0] ?? []) {
    await sql`DELETE FROM password_reset_requests WHERE id = ${new Uuid(textValue(row.id))}`;
  }

  const supportRows = await sql`SELECT id FROM developer_requests WHERE participant_id = ${id}`;
  for (const row of supportRows?.[0] ?? []) {
    const requestId = new Uuid(textValue(row.id));
    await sql`DELETE FROM developer_request_replies WHERE request_id = ${requestId}`;
    await sql`DELETE FROM developer_requests WHERE id = ${requestId}`;
  }

  const notices = await sql`SELECT id FROM notifications WHERE user_id = ${id} OR actor_id = ${id}`;
  for (const row of notices?.[0] ?? []) {
    const notificationId = new Uuid(textValue(row.id));
    await sql`DELETE FROM push_delivery_outbox WHERE notification_id = ${notificationId}`;
    await sql`DELETE FROM notifications WHERE id = ${notificationId}`;
  }

  await sql`DELETE FROM friend_requests WHERE sender_id = ${id} OR recipient_id = ${id}`;
  await sql`DELETE FROM participant_friends WHERE user_low = ${id} OR user_high = ${id}`;
  await sql`DELETE FROM nickname_moderation_log WHERE participant_id = ${id} OR actor_id = ${id}`;
  await sql`DELETE FROM push_subscriptions WHERE user_id = ${id}`;
  await sql`DELETE FROM notification_preferences WHERE user_id = ${id}`;
  await sql`DELETE FROM auth_sessions WHERE user_id = ${id}`;
  await sql`DELETE FROM auth_identity_keys WHERE user_id = ${id}`;
  await sql`DELETE FROM staff_profiles WHERE user_id = ${id}`;
  await sql`DELETE FROM participants WHERE id = ${id}`;
  await sql`DELETE FROM accounts WHERE user_id = ${id}`;
}

let syntheticUserId = null;
let testError = null;
try {
  await driver.ready();
  console.log("progress: connected to isolated gorizont-test YDB");

  // If a previous runner was forcibly stopped, remove only a fixture matching
  // this test's exact reserved username prefix and display name.
  const staleRows = await sql`SELECT user_id, username FROM accounts`;
  for (const row of staleRows?.[0] ?? []) {
    const staleUsername = textValue(row.username);
    if (!/^ci_e2e_[a-f0-9]{16}$/i.test(staleUsername)) continue;
    const staleId = textValue(row.user_id);
    if (!staleId) continue;
    const profileRows = await sql`SELECT full_name FROM participants WHERE id = ${new Uuid(staleId)} LIMIT 1`;
    if (textValue(profileRows?.[0]?.[0]?.full_name) === fullName) {
      await cleanupSyntheticAccount(staleId);
      console.log("progress: removed a stale synthetic API fixture");
    }
  }

  const registration = await request("/api/v1/auth/register", {
    method: "POST",
    body: { full_name: fullName, nickname, username, password },
  });
  assert.equal(registration.response.status, 201, "Registration must return HTTP 201: " + registration.raw);
  assert.equal(registration.data?.success, true);
  assert.equal(registration.data?.participant?.username, username);
  syntheticUserId = registration.data?.participant?.id;
  assert.match(String(syntheticUserId), /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i);
  console.log("progress: registration through API Gateway passed");

  const login = await request("/api/v1/auth/login", {
    method: "POST",
    body: { username, password },
  });
  assert.equal(login.response.status, 200, "Login must return HTTP 200: " + login.raw);
  assert.equal(login.data?.success, true);
  assert.equal(login.data?.participant?.id, syntheticUserId);
  assert.equal(typeof login.data?.csrf_token, "string");
  let cookie = cookiesFrom(login.response);
  let csrfToken = login.data.csrf_token;
  console.log("progress: login issued secure access and refresh cookies");

  const me = await request("/api/v1/auth/me", { cookie });
  assert.equal(me.response.status, 200, "Authenticated /auth/me must return HTTP 200: " + me.raw);
  assert.equal(me.data?.success, true);
  assert.equal(me.data?.user?.participant?.id, syntheticUserId);
  assert.equal(me.data?.user?.participant?.username, username);
  console.log("progress: authenticated profile lookup passed");

  const refresh = await request("/api/v1/auth/refresh", {
    method: "POST",
    cookie,
    csrfToken,
    body: {},
  });
  assert.equal(refresh.response.status, 200, "Refresh must return HTTP 200: " + refresh.raw);
  assert.equal(refresh.data?.success, true);
  assert.equal(typeof refresh.data?.csrf_token, "string");
  cookie = cookiesFrom(refresh.response);
  csrfToken = refresh.data.csrf_token;

  const afterRefresh = await request("/api/v1/auth/me", { cookie });
  assert.equal(afterRefresh.response.status, 200, "Rotated session must remain valid: " + afterRefresh.raw);
  assert.equal(afterRefresh.data?.user?.participant?.id, syntheticUserId);
  console.log("progress: refresh rotation and new cookie pair passed");

  const logout = await request("/api/v1/auth/logout", {
    method: "POST",
    cookie,
    csrfToken,
    body: {},
  });
  assert.equal(logout.response.status, 200, "Logout must return HTTP 200: " + logout.raw);
  assert.equal(logout.data?.success, true);

  const afterLogout = await request("/api/v1/auth/me", { cookie });
  assert.equal(afterLogout.response.status, 401, "Revoked session must return HTTP 401: " + afterLogout.raw);
  console.log("progress: logout revoked the session family");

  console.log(JSON.stringify({
    integration: "passed",
    target: "gorizont-test",
    registration: "passed",
    login_and_secure_cookies: "passed",
    authenticated_profile: "passed",
    refresh_rotation: "passed",
    logout_revocation: "passed",
    production_data_touched: false,
  }));
} catch (error) {
  testError = error;
} finally {
  try {
    const accountId = syntheticUserId ?? await findSyntheticAccountId();
    if (accountId) {
      await cleanupSyntheticAccount(accountId);
      const remaining = await sql`SELECT user_id FROM accounts WHERE username = ${username} LIMIT 1`;
      assert.equal(remaining?.[0]?.length ?? 0, 0, "Synthetic account must be fully removed after the E2E test.");
      console.log("progress: synthetic account and related records cleaned");
    }
  } catch (cleanupError) {
    console.error("CLEANUP_FAILED: synthetic API fixture may require manual cleanup.");
    if (!testError) testError = cleanupError;
  }
  try {
    await driver.close();
  } catch (closeError) {
    if (!testError) testError = closeError;
  }
}
if (testError) throw testError;
