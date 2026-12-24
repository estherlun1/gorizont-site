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
const siblingUsername = "ci_e2e_" + randomBytes(8).toString("hex");
const siblingNickname = "CI E2E sibling " + randomBytes(4).toString("hex");
const siblingFullName = fullName + " Sibling";
const siblingPassword = randomBytes(24).toString("base64url");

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

async function request(path, {
  method = "GET", body, cookie, csrfToken, testSession, extraHeaders = {},
} = {}) {
  const headers = { Origin: allowedOrigin, ...extraHeaders };
  if (body !== undefined) headers["Content-Type"] = "application/json";
  if (cookie) headers.Cookie = cookie;
  if (testSession) {
    headers.Authorization = "Bearer " + testSession.access_token;
    headers["X-Gorizont-Refresh-Token"] = testSession.refresh_token;
  }
  if (csrfToken) headers["X-CSRF-Token"] = csrfToken;

  const safeToRetry = ["GET", "PATCH"].includes(String(method).toUpperCase());
  let response;
  let raw = "";
  for (let attempt = 0; attempt < (safeToRetry ? 3 : 1); attempt += 1) {
    response = await fetch(gatewayBaseUrl + path, {
      method,
      headers,
      body: body === undefined ? undefined : JSON.stringify(body),
      redirect: "error",
    });
    raw = await response.text();
    if (![502, 503, 504].includes(response.status) || attempt >= (safeToRetry ? 2 : 0)) break;
    console.warn("retrying transient gateway response", method, path, response.status, "attempt", attempt + 1);
    await new Promise(resolve => setTimeout(resolve, 750 * (attempt + 1)));
  }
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

async function findSyntheticAccountId(accountUsername = username) {
  const result = await sql`SELECT user_id FROM accounts WHERE username = ${accountUsername} LIMIT 1`;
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
  const transactions = await sql`SELECT id FROM point_transactions VIEW idx_point_transactions_participant_created WHERE participant_id = ${id}`;
  for (const row of transactions?.[0] ?? []) {
    await sql`DELETE FROM point_transactions WHERE id = ${new Uuid(textValue(row.id))}`;
  }

  const idempotencyRows = await sql`SELECT scope, idempotency_key FROM operation_idempotency WHERE participant_id = ${id}`;
  for (const row of idempotencyRows?.[0] ?? []) {
    await sql`DELETE FROM operation_idempotency WHERE scope = ${textValue(row.scope)} AND idempotency_key = ${textValue(row.idempotency_key)}`;
  }

  // Achievement E2E events use participant-scoped rows and must be removed
  // with the synthetic account; never leave progress or unlock fixtures behind.
  await sql`DELETE FROM achievement_reward_outbox WHERE participant_id = ${id}`;
  await sql`DELETE FROM participant_achievements WHERE participant_id = ${id}`;
  await sql`DELETE FROM achievement_progress WHERE participant_id = ${id}`;
  await sql`DELETE FROM achievement_events WHERE participant_id = ${id}`;
  await sql`DELETE FROM achievement_event_keys WHERE participant_id = ${id}`;

  await sql`DELETE FROM participant_password_reset_tokens WHERE participant_id = ${id}`;
  await sql`DELETE FROM auth_sessions WHERE user_id = ${id}`;
  await sql`DELETE FROM auth_identity_keys WHERE user_id = ${id}`;
  await sql`DELETE FROM staff_profiles WHERE user_id = ${id}`;
  await sql`DELETE FROM participants WHERE id = ${id}`;
  await sql`DELETE FROM accounts WHERE user_id = ${id}`;
}

let syntheticUserId = null;
let syntheticSiblingUserId = null;
let resetLinkToken = null;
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
    if ([fullName, siblingFullName].includes(textValue(profileRows?.[0]?.[0]?.full_name))) {
      await cleanupSyntheticAccount(staleId);
      console.log("progress: removed a stale synthetic API fixture");
    }
  }

  const registration = await request("/api/v1/auth/register", {
    method: "POST",
    body: { full_name: fullName, nickname, username, email: username + "@example.test", password },
  });
  assert.equal(registration.response.status, 201, "Registration must return HTTP 201: " + registration.raw);
  assert.equal(registration.data?.success, true);
  assert.equal(registration.data?.participant?.username, username);
  syntheticUserId = registration.data?.participant?.id;
  assert.match(String(syntheticUserId), /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i);
  console.log("progress: registration through API Gateway passed");

  const siblingRegistration = await request("/api/v1/auth/register", {
    method: "POST",
    body: {
      full_name: siblingFullName,
      nickname: siblingNickname,
      username: siblingUsername,
      email: username + "@example.test",
      password: siblingPassword,
    },
  });
  if (siblingRegistration.response.status === 201) {
    syntheticSiblingUserId = siblingRegistration.data?.participant?.id;
    assert.equal(siblingRegistration.data?.participant?.email, username + "@example.test");
  } else if (siblingRegistration.response.status === 504) {
    // A gateway timeout can arrive after the YDB transaction committed. Reconcile
    // against the isolated database instead of retrying registration and risking a
    // duplicate account or misreporting a successful shared-email insert as a failure.
    const committedSibling = await sql`
      SELECT id, email FROM participants WHERE username = ${siblingUsername} LIMIT 1
    `;
    const row = committedSibling?.[0]?.[0];
    assert.ok(row, "Timed-out sibling registration must either commit or fail cleanly: " + siblingRegistration.raw);
    syntheticSiblingUserId = textValue(row.id);
    assert.equal(textValue(row.email), username + "@example.test");
    console.log("warning: sibling registration response timed out, but YDB confirms the account was committed");
  } else {
    assert.equal(siblingRegistration.response.status, 201,
      "Sibling accounts must be allowed to share a parent email: " + siblingRegistration.raw);
  }
  assert.match(String(syntheticSiblingUserId), /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i);
  console.log("progress: two sibling accounts share one parent email");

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
  assert.ok(login.data?.test_session?.access_token, "Yandex test login must return an isolated bearer session.");
  assert.ok(login.data?.test_session?.refresh_token, "Yandex test login must return an isolated refresh token.");
  let testSession = login.data.test_session;
  console.log("progress: login issued secure cookies and isolated browser bearer session");

  async function assertBrowserPreflight(path, method) {
    const preflight = await fetch(gatewayBaseUrl + path, {
      method: "OPTIONS",
      headers: {
        Origin: allowedOrigin,
        "Access-Control-Request-Method": method,
        "Access-Control-Request-Headers": "authorization,x-gorizont-refresh-token,x-csrf-token,content-type",
      },
      redirect: "error",
    });
    assert.equal(preflight.status, 204, "Browser CORS preflight failed for " + path + ": " + await preflight.text());
    assert.equal(preflight.headers.get("access-control-allow-origin"), allowedOrigin);
    assert.equal(preflight.headers.get("access-control-allow-credentials"), "true");
    const permitted = String(preflight.headers.get("access-control-allow-headers") || "").toLowerCase();
    for (const header of ["authorization", "x-gorizont-refresh-token", "x-csrf-token", "content-type"]) {
      assert.ok(permitted.includes(header), "CORS does not allow " + header + " for " + path);
    }
  }

  // These preflights mirror a browser fetch to the cross-origin Yandex API.
  // GETs carry Authorization and refresh headers; writes additionally carry CSRF.
  for (const [path, method] of [
    ["/api/v1/economy/me/transactions", "GET"],
    ["/api/v1/social/friends", "GET"],
    ["/api/v1/social/friends/requests/incoming", "GET"],
    ["/api/v1/social/achievements", "GET"],
    ["/api/v1/notifications", "GET"],
    ["/api/v1/economy/achievement", "POST"],
    ["/api/v1/economy/admin/award", "POST"],
    ["/api/v1/profile/me/avatar", "POST"],
  ]) {
    await assertBrowserPreflight(path, method);
  }
  console.log("progress: App API and Auth browser CORS preflights passed");

  // Use bearer-only requests with no Cookie header to reproduce the test-site
  // browser session when third-party cookies are blocked or omitted.
  const browserMe = await request("/api/v1/auth/me", { testSession });
  assert.equal(browserMe.response.status, 200, "Bearer-only /auth/me must restore: " + browserMe.raw);
  assert.equal(browserMe.data?.user?.participant?.id, syntheticUserId);

  const browserCsrf = await request("/api/v1/auth/csrf", { testSession });
  assert.equal(browserCsrf.response.status, 200, "Bearer-only CSRF restoration failed: " + browserCsrf.raw);
  csrfToken = browserCsrf.data.csrf_token;
  console.log("progress: bearer-only session survives page navigation without cookies");

  const me = await request("/api/v1/auth/me", { cookie });
  assert.equal(me.response.status, 200, "Authenticated /auth/me must return HTTP 200: " + me.raw);
  assert.equal(me.data?.success, true);
  assert.equal(me.data?.user?.participant?.id, syntheticUserId);
  assert.equal(me.data?.user?.participant?.username, username);
  console.log("progress: authenticated profile lookup passed");

  // A browser reload loses the in-memory CSRF token. Verify that the client can
  // retrieve a fresh one through the public Auth allowlist and Gateway route.
  const csrf = await request("/api/v1/auth/csrf", { cookie });
  assert.equal(csrf.response.status, 200, "CSRF token endpoint must return HTTP 200: " + csrf.raw);
  assert.equal(csrf.data?.success, true);
  assert.equal(typeof csrf.data?.csrf_token, "string");
  assert.ok(csrf.data.csrf_token.length >= 16);
  csrfToken = csrf.data.csrf_token;
  console.log("progress: CSRF token restore after page reload passed");

  const appProfile = await request("/api/v1/profile/me", { testSession });
  assert.equal(appProfile.response.status, 200, "App API profile must return HTTP 200: " + appProfile.raw);
  assert.equal(appProfile.data?.success, true);
  assert.equal(appProfile.data?.profile?.id, syntheticUserId);

  const transactions = await request("/api/v1/economy/me/transactions", { testSession });
  assert.equal(transactions.response.status, 200, "Own economy history must return HTTP 200: " + transactions.raw);
  assert.equal(transactions.data?.success, true);
  assert.ok(Array.isArray(transactions.data?.transactions));
  assert.equal(typeof transactions.data?.balance, "number");

  const stereograms = await request("/api/v1/economy/stereograms/progress", { testSession });
  assert.equal(stereograms.response.status, 200, "Stereogram progress must return HTTP 200: " + stereograms.raw);
  assert.equal(stereograms.data?.success, true);
  assert.ok(Array.isArray(stereograms.data?.completed_images));

  const notifications = await request("/api/v1/notifications", { testSession });
  assert.equal(notifications.response.status, 200, "Notification list must return HTTP 200: " + notifications.raw);
  assert.equal(notifications.data?.success, true);
  assert.ok(Array.isArray(notifications.data?.notifications));

  const unread = await request("/api/v1/notifications/unread-count", { testSession });
  assert.equal(unread.response.status, 200, "Unread count must return HTTP 200: " + unread.raw);
  assert.equal(unread.data?.success, true);
  assert.equal(typeof unread.data?.unread_count, "number");

  const preferences = await request("/api/v1/notifications/preferences", { testSession });
  assert.equal(preferences.response.status, 200, "Notification preferences must return HTTP 200: " + preferences.raw);
  assert.equal(preferences.data?.success, true);
  assert.equal(typeof preferences.data?.preferences?.friend_requests, "boolean");

  const preferenceUpdate = await request("/api/v1/notifications/preferences", {
    method: "PATCH",
    testSession,
    csrfToken,
    body: { key: "friend_requests", value: false },
  });
  assert.equal(preferenceUpdate.response.status, 200, "CSRF-protected preference update must return HTTP 200: " + preferenceUpdate.raw);

  const updatedPreferences = await request("/api/v1/notifications/preferences", { testSession });
  assert.equal(updatedPreferences.response.status, 200);
  assert.equal(updatedPreferences.data?.preferences?.friend_requests, false);

  const friends = await request("/api/v1/social/friends", { testSession });
  assert.equal(friends.response.status, 200, "Friend list must return HTTP 200: " + friends.raw);
  assert.equal(friends.data?.success, true);
  assert.ok(Array.isArray(friends.data?.results));

  const incoming = await request("/api/v1/social/friends/requests/incoming", { testSession });
  assert.equal(incoming.response.status, 200, "Incoming friend requests must return HTTP 200: " + incoming.raw);
  assert.equal(incoming.data?.success, true);

  const outgoing = await request("/api/v1/social/friends/requests/outgoing", { testSession });
  assert.equal(outgoing.response.status, 200, "Outgoing friend requests must return HTTP 200: " + outgoing.raw);
  assert.equal(outgoing.data?.success, true);

  const achievements = await request("/api/v1/social/achievements", { testSession });
  assert.equal(achievements.response.status, 200, "Achievement list must return HTTP 200: " + achievements.raw);
  assert.equal(achievements.data?.success, true);
  assert.ok(Array.isArray(achievements.data?.achievements));

  const achievementCodes = achievements.data.achievements.map(item => item.code);
  assert.equal(achievementCodes.length, 30, "The profile must return the 30 real achievement cards.");
  assert.equal(new Set(achievementCodes).size, 30, "Achievement codes must be unique.");
  assert.ok(achievementCodes.includes("letter_from_nowhere"));
  assert.ok(achievementCodes.includes("stereograms_master"));
  assert.equal(achievementCodes.some(code => String(code).startsWith("ci_")), false,
    "Synthetic CI achievement fixtures must never appear in participant profiles.");

  const backpackCard = achievements.data.achievements.find(item => item.code === "backpack_repeat");
  assert.equal(backpackCard?.name, "Собираемся снова");
  assert.equal(backpackCard?.icon_path, "assets/achievements/pack-again.png");

  const secretDefinitions = await sql`
    SELECT code, is_active, is_secret, reward_points, criteria
    FROM achievements
    WHERE code IN (
      ${"backpack_wrong_item"}, ${"letter_from_nowhere"},
      ${"curiosity_fires"}, ${"maze_recovery"}
    )
  `;
  const secretByCode = new Map((secretDefinitions?.[0] ?? [])
    .map(row => [textValue(row.code), row]));
  const expectedSecretEvents = new Map([
    ["backpack_wrong_item", ["backpack_forbidden_attempt", 5]],
    ["letter_from_nowhere", ["letter_opened", 10]],
    ["curiosity_fires", ["fires_button_clicked", 10]],
    ["maze_recovery", ["maze_recovery", 10]],
  ]);
  assert.equal(secretByCode.size, expectedSecretEvents.size,
    "All four legacy secret achievement definitions must exist in YDB.");
  for (const [code, [event, reward]] of expectedSecretEvents) {
    const definition = secretByCode.get(code);
    assert.equal(definition.is_active, true, code + " must remain active.");
    assert.equal(definition.is_secret, true, code + " must remain secret.");
    assert.equal(Number(definition.reward_points), reward);
    const criteria = JSON.parse(textValue(definition.criteria));
    assert.equal(criteria.event, event);
    assert.deepEqual(criteria.thresholds, [1]);
  }

  const repeatRows = await sql`
    SELECT id, name, reward_points, icon_path, is_active, criteria
    FROM achievements WHERE code = ${"backpack_repeat"} LIMIT 1
  `;
  const repeatDefinition = repeatRows?.[0]?.[0];
  assert.ok(repeatDefinition, "The live backpack-repeat definition must exist.");
  assert.equal(repeatDefinition.is_active, true);
  assert.equal(textValue(repeatDefinition.name), "Собираемся снова");
  assert.equal(textValue(repeatDefinition.icon_path), "assets/achievements/pack-again.png");
  assert.equal(Number(repeatDefinition.reward_points), 15);
  const repeatCriteria = JSON.parse(textValue(repeatDefinition.criteria));
  assert.equal(repeatCriteria.event, "backpack_completed");
  assert.deepEqual(repeatCriteria.thresholds, [10, 25, 50]);
  assert.deepEqual(repeatCriteria.rewards, [5, 10, 15]);

  const supportBefore = await request("/api/v1/support/requests", { testSession });
  assert.equal(supportBefore.response.status, 200, "Own support request list must return HTTP 200: " + supportBefore.raw);
  assert.equal(supportBefore.data?.success, true);
  assert.ok(Array.isArray(supportBefore.data?.requests));

  const supportCreate = await request("/api/v1/support/requests", {
    method: "POST",
    testSession,
    csrfToken,
    body: {
      category: "question",
      topic: "Yandex API E2E synthetic request",
      description: "Synthetic request created by the live API integration test.",
    },
  });
  assert.equal(supportCreate.response.status, 201, "Support request must return HTTP 201: " + supportCreate.raw);
  assert.equal(supportCreate.data?.success, true);
  const supportRequestId = supportCreate.data?.request?.id;
  assert.match(String(supportRequestId), /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i);

  const supportAfter = await request("/api/v1/support/requests", { testSession });
  assert.equal(supportAfter.response.status, 200);
  assert.ok(supportAfter.data?.requests?.some(item => item.id === supportRequestId));

  const participantAdminList = await request("/api/v1/admin/participants", { testSession });
  assert.equal(participantAdminList.response.status, 403, "Participant must not access the admin participant list: " + participantAdminList.raw);

  const supportAdminList = await request("/api/v1/support/admin/requests", { testSession });
  assert.equal(supportAdminList.response.status, 403, "Participant must not access the admin support queue: " + supportAdminList.raw);

  // Elevate only this synthetic fixture, then verify the exact admin wallet
  // routes used by admin-yandex.html. Cleanup removes its staff row and ledger.
  await sql`INSERT INTO staff_profiles (user_id, display_name, role, is_active, created_at)
    VALUES (${new Uuid(syntheticUserId)}, ${"CI E2E Synthetic Admin"}, ${"admin"}, ${true}, ${new Date()})`;

  const adminParticipants = await request("/api/v1/admin/participants", { testSession });
  assert.equal(adminParticipants.response.status, 200, "Admin participant list must open: " + adminParticipants.raw);
  assert.ok(!adminParticipants.data?.participants?.some(item => item.id === syntheticUserId),
    "CI fixture accounts must not appear in the admin participant list");  const updatedEmail = "recovery_" + username + "@example.test";
  const emailUpdate = await request("/api/v1/auth/admin/update-participant-email", {
    method: "POST", testSession, csrfToken,
    body: { participant_id: syntheticSiblingUserId, email: updatedEmail },
  });
  assert.equal(emailUpdate.response.status, 200, "Admin must update participant email: " + emailUpdate.raw);
  assert.equal(emailUpdate.data?.email, updatedEmail);
  const resetLink = await request("/api/v1/auth/admin/password-reset-link", {
    method: "POST", testSession, csrfToken,
    body: { participant_id: syntheticSiblingUserId },
  });
  assert.equal(resetLink.response.status, 200, "Admin must create a password reset link: " + resetLink.raw);
  assert.equal(resetLink.data?.success, true);
  assert.equal(resetLink.data?.email, updatedEmail);
  assert.match(String(resetLink.data?.reset_token), /^[A-Za-z0-9_-]{40,100}$/);
  resetLinkToken = resetLink.data.reset_token;
  const replacementResetLink = await request("/api/v1/auth/admin/password-reset-link", {
    method: "POST", testSession, csrfToken,
    body: { participant_id: syntheticUserId },
  });
  assert.equal(replacementResetLink.response.status, 200, "Admin must be able to replace a reset link: " + replacementResetLink.raw);
  assert.notEqual(replacementResetLink.data?.reset_token, resetLinkToken, "New link must use a different random token.");
  const supersededToken = resetLinkToken;
  resetLinkToken = replacementResetLink.data.reset_token;
  console.log("progress: admin reset link generation replaces previous link");
  const siblingLogin = await request("/api/v1/auth/login", {
    method: "POST",
    body: { username: siblingUsername, password: siblingPassword },
  });
  assert.equal(siblingLogin.response.status, 200, "Sibling account must be able to log in before reset: " + siblingLogin.raw);
  const supersededReset = await request("/api/v1/auth/password-reset/complete", {
    method: "POST",
    body: { token: supersededToken, new_password: "superseded-reset-pass-44" },
  });
  assert.equal(supersededReset.response.status, 401, "A replaced reset link must be rejected: " + supersededReset.raw);
  const resetComplete = await request("/api/v1/auth/password-reset/complete", {
    method: "POST",
    body: { token: resetLinkToken, new_password: "reset-secure-pass-45" },
  });
  assert.equal(resetComplete.response.status, 200, "Password reset link must update password: " + resetComplete.raw);
  assert.equal(resetComplete.data?.success, true);
  const resetReplay = await request("/api/v1/auth/password-reset/complete", {
    method: "POST",
    body: { token: resetLinkToken, new_password: "reset-secure-pass-46" },
  });
  assert.equal(resetReplay.response.status, 401, "Used password reset link must be rejected: " + resetReplay.raw);
  const oldSiblingSession = await request("/api/v1/auth/me", { testSession: siblingLogin.data?.test_session });
  assert.equal(oldSiblingSession.response.status, 401, "Password reset must revoke the old session: " + oldSiblingSession.raw);
  const oldSiblingPassword = await request("/api/v1/auth/login", {
    method: "POST",
    body: { username: siblingUsername, password: siblingPassword },
  });
  assert.equal(oldSiblingPassword.response.status, 401, "The old password must stop working after reset: " + oldSiblingPassword.raw);
  const newSiblingLogin = await request("/api/v1/auth/login", {
    method: "POST",
    body: { username: siblingUsername, password: "reset-secure-pass-45" },
  });
  assert.equal(newSiblingLogin.response.status, 200, "The new password must work after reset: " + newSiblingLogin.raw);
  const resetProfile = await request("/api/v1/auth/me", { testSession: newSiblingLogin.data?.test_session });
  assert.equal(resetProfile.response.status, 200, "New password session must be usable: " + resetProfile.raw);
  assert.equal(resetProfile.data?.participant?.id, syntheticSiblingUserId);
  console.log("progress: reset link is single-use, revokes old sessions and enables the new password");

  const awardKey = "ci-e2e-award-" + username;
  const award = await request("/api/v1/economy/admin/award", {
    method: "POST", testSession, csrfToken,
    body: {
      participant_id: syntheticUserId, amount: 10,
      reason: "CI E2E administrator award", idempotency_key: awardKey,
    },
  });
  assert.equal(award.response.status, 200, "Admin award must return HTTP 200: " + award.raw);
  assert.equal(award.data?.success, true);
  assert.equal(award.data?.amount, 10);

  const penalty = await request("/api/v1/economy/admin/penalty", {
    method: "POST", testSession, csrfToken,
    body: {
      participant_id: syntheticUserId, amount: 5,
      description: "CI E2E administrator penalty",
      idempotency_key: "ci-e2e-penalty-" + username,
    },
  });
  assert.equal(penalty.response.status, 200, "Admin penalty must return HTTP 200: " + penalty.raw);
  assert.equal(penalty.data?.deducted, 5);

  const adminBalance = await request("/api/v1/economy/me/transactions", { testSession });
  assert.equal(adminBalance.response.status, 200, "Admin wallet history must load: " + adminBalance.raw);
  assert.equal(adminBalance.data?.balance, 5, "Synthetic admin award/penalty should leave a balance of 5.");
  console.log("progress: admin participant list, award and penalty routes passed");

  // Exercise the real legacy thresholds [10, 25, 50] through the deployed API.
  // Level 1 must unlock on event 10; event 25 must grant only level 2.
  let levelOneUnlock = null;
  let levelTwoUnlock = null;
  let finalAchievementEventKey = "";
  for (let attempt = 1; attempt <= 25; attempt += 1) {
    const eventKey = "ci-e2e-backpack-" + username + "-" + attempt;
    const response = await request("/api/v1/economy/achievement", {
      method: "POST",
      testSession,
      csrfToken,
      body: { event: "backpack_completed", event_key: eventKey },
    });
    assert.equal(response.response.status, 200,
      "Achievement event " + attempt + " must return HTTP 200: " + response.raw);
    // This endpoint returns { unlocked, duplicate } without a generic success flag.
    assert.ok(Array.isArray(response.data?.unlocked));

    const backpackRepeat = response.data.unlocked.filter(item => item.code === "backpack_repeat");
    if (attempt === 10) {
      assert.equal(backpackRepeat.length, 1, "The first repeat level must unlock exactly on completion 10.");
      assert.equal(backpackRepeat[0].level, 1);
      assert.equal(backpackRepeat[0].reward_points, 5);
      assert.equal(backpackRepeat[0].name, "Собираемся снова");
      assert.equal(backpackRepeat[0].icon_path, "assets/achievements/pack-again.png");
      levelOneUnlock = backpackRepeat[0];
    } else if (attempt === 25) {
      assert.equal(backpackRepeat.length, 1, "Completion 25 must unlock only the next level.");
      assert.equal(backpackRepeat[0].level, 2);
      assert.equal(backpackRepeat[0].reward_points, 10);
      assert.equal(backpackRepeat[0].name, "Собираемся снова");
      assert.equal(backpackRepeat[0].icon_path, "assets/achievements/pack-again.png");
      finalAchievementEventKey = eventKey;
      levelTwoUnlock = backpackRepeat[0];
    } else {
      assert.equal(backpackRepeat.length, 0,
        "No backpack-repeat level should be announced before its configured threshold.");
    }
  }
  assert.ok(levelOneUnlock && levelTwoUnlock, "Both real backpack-repeat levels must unlock.");

  const duplicateAchievement = await request("/api/v1/economy/achievement", {
    method: "POST",
    testSession,
    csrfToken,
    body: { event: "backpack_completed", event_key: finalAchievementEventKey },
  });
  assert.equal(duplicateAchievement.response.status, 200);
  assert.equal(duplicateAchievement.data?.duplicate, true);
  assert.deepEqual(duplicateAchievement.data?.unlocked, [],
    "Replaying the final event key must not announce or reward a level again.");

  const pendingRewards = await sql`
    SELECT achievement_code, level, amount, processed_at
    FROM achievement_reward_outbox WHERE participant_id = ${new Uuid(syntheticUserId)}
  `;
  assert.equal(pendingRewards?.[0]?.length ?? 0, 2,
    "Both unlocked levels must be durably queued before wallet credit.");
  assert.ok((pendingRewards?.[0] ?? []).every(row => row.processed_at == null),
    "Unlock persistence must not wait for wallet credit.");
  const uncreditedLedger = await sql`
    SELECT idempotency_key FROM point_transactions VIEW idx_point_transactions_participant_created
    WHERE participant_id = ${new Uuid(syntheticUserId)}
  `;
  assert.equal((uncreditedLedger?.[0] ?? []).filter(row =>
    String(textValue(row.idempotency_key) || "").startsWith("achievement:" + syntheticUserId + ":")
  ).length, 0, "Achievement events must commit before their wallet transactions.");
  const rewardProcessing = await request("/api/v1/economy/achievement/rewards/process", {
    method: "POST", testSession, csrfToken, body: {},
  });
  assert.equal(rewardProcessing.response.status, 200,
    "Separate reward processing endpoint must return HTTP 200: " + rewardProcessing.raw);
  assert.deepEqual(rewardProcessing.data, { processed: 2, points_awarded: 15 });
  const rewardReplay = await request("/api/v1/economy/achievement/rewards/process", {
    method: "POST", testSession, csrfToken, body: {},
  });
  assert.equal(rewardReplay.response.status, 200);
  assert.deepEqual(rewardReplay.data, { processed: 0, points_awarded: 0 },
    "Outbox processing must be idempotent after the reward rows are marked complete.");
  console.log("progress: unlocks commit independently and durable wallet rewards process exactly once");

  const backpackAchievementId = repeatDefinition?.id;
  assert.ok(backpackAchievementId, "The real backpack-repeat achievement definition must exist.");
  const backpackProgress = await sql`
    SELECT progress, level FROM achievement_progress
    WHERE participant_id = ${new Uuid(syntheticUserId)}
      AND achievement_id = ${new Uuid(textValue(backpackAchievementId))}
    LIMIT 1
  `;
  assert.equal(Number(backpackProgress?.[0]?.[0]?.progress), 25);
  assert.equal(Number(backpackProgress?.[0]?.[0]?.level), 2);
  const backpackEarned = await sql`
    SELECT level FROM participant_achievements
    WHERE participant_id = ${new Uuid(syntheticUserId)}
      AND achievement_id = ${new Uuid(textValue(backpackAchievementId))}
    LIMIT 1
  `;
  assert.equal(Number(backpackEarned?.[0]?.[0]?.level), 2);

  const achievementLedger = await sql`
    SELECT amount, idempotency_key
    FROM point_transactions VIEW idx_point_transactions_participant_created
    WHERE participant_id = ${new Uuid(syntheticUserId)}
  `;
  const repeatLevelOne = (achievementLedger?.[0] ?? []).filter(row =>
    textValue(row.idempotency_key) === "achievement:" + syntheticUserId + ":backpack_repeat:1"
  );
  const repeatLevelTwo = (achievementLedger?.[0] ?? []).filter(row =>
    textValue(row.idempotency_key) === "achievement:" + syntheticUserId + ":backpack_repeat:2"
  );
  assert.equal(repeatLevelOne.length, 1, "Level-one reward must be written once.");
  assert.equal(Number(repeatLevelOne[0].amount), 5);
  assert.equal(repeatLevelTwo.length, 1, "Level-two reward must be written once.");
  assert.equal(Number(repeatLevelTwo[0].amount), 10);
  console.log("progress: 30-card catalog, secret achievement data, 10/25-level unlocks and idempotent ledger passed");

  console.log("progress: App API profile, economy, notification, social and support routes passed");

  const refresh = await request("/api/v1/auth/refresh", {
    method: "POST",
    testSession,
    csrfToken,
    body: {},
  });
  assert.equal(refresh.response.status, 200, "Refresh must return HTTP 200: " + refresh.raw);
  assert.equal(refresh.data?.success, true);
  assert.equal(typeof refresh.data?.csrf_token, "string");
  assert.ok(refresh.data?.test_session?.access_token, "Bearer refresh must return a rotated access token.");
  assert.ok(refresh.data?.test_session?.refresh_token, "Bearer refresh must return a rotated refresh token.");
  testSession = refresh.data.test_session;
  csrfToken = refresh.data.csrf_token;

  const afterRefresh = await request("/api/v1/auth/me", { testSession });
  assert.equal(afterRefresh.response.status, 200, "Rotated session must remain valid: " + afterRefresh.raw);
  assert.equal(afterRefresh.data?.user?.participant?.id, syntheticUserId);
  console.log("progress: refresh rotation and new cookie pair passed");

  const logout = await request("/api/v1/auth/logout", {
    method: "POST",
    testSession,
    csrfToken,
    body: {},
  });
  assert.equal(logout.response.status, 200, "Logout must return HTTP 200: " + logout.raw);
  assert.equal(logout.data?.success, true);

  const afterLogout = await request("/api/v1/auth/me", { testSession });
  assert.equal(afterLogout.response.status, 401, "Revoked session must return HTTP 401: " + afterLogout.raw);
  console.log("progress: logout revoked the session family");



  console.log(JSON.stringify({
    integration: "passed",
    target: "gorizont-test",
    registration: "passed",
    login_and_secure_cookies: "passed",
    authenticated_profile: "passed",
    csrf_restore: "passed",
    app_api_economy_notifications_social_support: "passed",
    refresh_rotation: "passed",
    logout_revocation: "passed",
    production_data_touched: false,
  }));
} catch (error) {
  testError = error;
} finally {
  try {
    const accountId = syntheticUserId ?? await findSyntheticAccountId(username);
    const siblingId = syntheticSiblingUserId ?? await findSyntheticAccountId(siblingUsername);
    if (accountId) await cleanupSyntheticAccount(accountId);
    if (siblingId) await cleanupSyntheticAccount(siblingId);
    const remaining = await sql`SELECT user_id FROM accounts WHERE username IN (${username}, ${siblingUsername})`;
    assert.equal(remaining?.[0]?.length ?? 0, 0, "Synthetic sibling accounts must be fully removed after the E2E test.");
    console.log("progress: both synthetic accounts and related records cleaned");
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
