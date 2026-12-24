import test from "node:test";
import assert from "node:assert/strict";
import { createApiClient } from "./api-client.js";

function jsonResponse(status, payload) {
  return new Response(JSON.stringify(payload), {
    status,
    headers: { "content-type": "application/json" },
  });
}

test("login does not require a pre-existing CSRF token", async () => {
  const calls = [];
  const api = createApiClient({
    baseUrl: "https://api.example.test/api/v1",
    fetchImpl: async (url, options) => {
      calls.push({ url, options });
      return jsonResponse(200, {
        success: true,
        csrf_token: "csrf-login-token-123456789",
        participant: { id: "participant-1" },
      });
    },
  });

  const result = await api.login({ username: "child", password: "secret" });
  assert.equal(result.success, true);
  assert.equal(calls.length, 1);
  assert.match(calls[0].url, /\/auth\/login$/);
  assert.equal(calls[0].options.credentials, "include");
  assert.equal(calls[0].options.headers.has("X-CSRF-Token"), false);
});

test("mutating authenticated requests fetch and attach CSRF token", async () => {
  const calls = [];
  const api = createApiClient({
    baseUrl: "/api/v1",
    fetchImpl: async (url, options) => {
      calls.push({ url, options });
      if (String(url).endsWith("/auth/csrf")) {
        return jsonResponse(200, { success: true, csrf_token: "csrf-token-123456789" });
      }
      return jsonResponse(200, { success: true });
    },
  });

  await api.post("/profile/me", { nickname: "Tester" });
  assert.equal(calls.length, 2);
  assert.match(calls[0].url, /\/auth\/csrf$/);
  assert.equal(calls[1].options.headers.get("X-CSRF-Token"), "csrf-token-123456789");
  assert.equal(calls[1].options.credentials, "include");
  assert.equal(calls[1].options.cache, "no-store");
});

test("temporary password change is allowed before a session exists", async () => {
  const calls = [];
  const api = createApiClient({
    fetchImpl: async (url, options) => {
      calls.push({ url, options });
      return jsonResponse(200, { success: true });
    },
  });

  await api.changeTemporaryPassword({
    username: "child",
    temporary_password: "temporary",
    new_password: "new-password",
  });
  assert.equal(calls.length, 1);
  assert.match(calls[0].url, /\/auth\/change-temporary-password$/);
  assert.equal(calls[0].options.headers.has("X-CSRF-Token"), false);
});

test("HTTP errors preserve status and safe error code", async () => {
  const api = createApiClient({
    fetchImpl: async () => jsonResponse(403, {
      success: false,
      error: { code: "FORBIDDEN", message: "Недостаточно прав." },
    }),
  });

  await assert.rejects(api.get("/admin/participants"), error => {
    assert.equal(error.status, 403);
    assert.equal(error.code, "FORBIDDEN");
    assert.equal(error.message, "Недостаточно прав.");
    return true;
  });
});

test("admin economy methods send the snake_case contract expected by the YDB API", async () => {
  const calls = [];
  const api = createApiClient({
    fetchImpl: async (url, options) => {
      calls.push({ url: String(url), options });
      if (String(url).endsWith("/auth/csrf")) {
        return jsonResponse(200, { success: true, csrf_token: "csrf-admin-token-123456789" });
      }
      return jsonResponse(200, { success: true });
    },
  });

  await api.adminAwardPoints({
    participantId: "participant-uuid",
    amount: 25,
    reason: "Награда",
    idempotencyKey: "award-key-12345678",
  });
  await api.adminDeductPoints({
    participant_id: "participant-uuid",
    amount: 5,
    reason: "Штраф",
    idempotency_key: "penalty-key-12345678",
  });

  const requests = calls.filter(call => call.url.includes("/economy/admin/"));
  assert.equal(requests.length, 2);
  assert.deepEqual(JSON.parse(requests[0].options.body), {
    participant_id: "participant-uuid",
    amount: 25,
    reason: "Награда",
    idempotency_key: "award-key-12345678",
  });
  assert.deepEqual(JSON.parse(requests[1].options.body), {
    participant_id: "participant-uuid",
    amount: 5,
    description: "Штраф",
    idempotency_key: "penalty-key-12345678",
  });
});


test("support API methods use the YDB request routes and preserve the request contract", async () => {
  const calls = [];
  const api = createApiClient({
    fetchImpl: async (url, options) => {
      calls.push({ url: String(url), options });
      if (String(url).endsWith("/auth/csrf")) {
        return jsonResponse(200, { success: true, csrf_token: "csrf-support-token-123456789" });
      }
      return jsonResponse(200, { success: true });
    },
  });
  await api.supportRequests();
  await api.submitSupportRequest({
    category: "bug", topic: "Ошибка", description: "Описание проблемы",
    attachment_url: "https://disk.yandex.ru/d/example",
  });
  await api.adminSupportRequests();
  await api.adminUpdateSupportRequest({
    request_id: "request-id", status: "in_progress", admin_note: "Проверяем",
  });
  await api.adminReplyToSupportRequest({
    request_id: "request-id", message: "Ответ администрации",
  });

  const requests = calls.filter(call => call.url.includes("/support/"));
  assert.deepEqual(requests.map(call => call.options.method), [
    "GET", "POST", "GET", "PATCH", "POST",
  ]);
  assert.deepEqual(JSON.parse(requests[1].options.body), {
    category: "bug", topic: "Ошибка", description: "Описание проблемы",
    attachment_url: "https://disk.yandex.ru/d/example",
  });
  assert.deepEqual(JSON.parse(requests[3].options.body), {
    request_id: "request-id", status: "in_progress", admin_note: "Проверяем",
  });
  assert.deepEqual(JSON.parse(requests[4].options.body), {
    request_id: "request-id", message: "Ответ администрации",
  });
  assert.ok(requests.filter(call => ["POST", "PATCH"].includes(call.options.method))
    .every(call => call.options.headers.get("X-CSRF-Token") === "csrf-support-token-123456789"));
});


test("notification API methods use user-scoped YDB routes and attach CSRF to writes", async () => {
  const calls = [];
  const api = createApiClient({
    fetchImpl: async (url, options) => {
      calls.push({ url: String(url), options });
      if (String(url).endsWith("/auth/csrf")) {
        return jsonResponse(200, { success: true, csrf_token: "csrf-notifications-token-123456" });
      }
      return jsonResponse(200, { success: true });
    },
  });

  const endpoint = "https://fcm.googleapis.com/fcm/send/subscription-token";
  await api.notifications();
  await api.notificationCount();
  await api.markNotificationRead("00000000-0000-4000-8000-000000000001");
  await api.markAllNotificationsRead();
  await api.notificationPreferences();
  await api.updateNotificationPreference("friend_requests", false);
  await api.savePushSubscription({
    endpoint,
    keys: { p256dh: "p256dh-example-key-1234567890", auth: "auth-example-key-1234567890" },
    user_agent: "Test browser",
  });
  await api.removePushSubscription(endpoint);

  const requests = calls.filter(call => call.url.includes("/notifications"));
  assert.deepEqual(requests.map(call => call.options.method), [
    "GET", "GET", "POST", "POST", "GET", "PATCH", "POST", "POST",
  ]);
  assert.equal(requests[1].url.endsWith("/notifications/unread-count"), true);
  assert.deepEqual(JSON.parse(requests[2].options.body), {
    notification_id: "00000000-0000-4000-8000-000000000001",
  });
  assert.deepEqual(JSON.parse(requests[3].options.body), {});
  assert.deepEqual(JSON.parse(requests[5].options.body), {
    key: "friend_requests", value: false,
  });
  assert.deepEqual(JSON.parse(requests[6].options.body), {
    endpoint,
    keys: { p256dh: "p256dh-example-key-1234567890", auth: "auth-example-key-1234567890" },
    user_agent: "Test browser",
  });
  assert.deepEqual(JSON.parse(requests[7].options.body), { endpoint });
  const writes = requests.filter(call => ["POST", "PATCH"].includes(call.options.method));
  assert.ok(writes.every(call =>
    call.options.headers.get("X-CSRF-Token") === "csrf-notifications-token-123456"
  ));
});


test("social API methods map the legacy friend actions to authenticated YDB endpoints", async () => {
  const calls = [];
  const api = createApiClient({
    fetchImpl: async (url, options) => {
      calls.push({ url: String(url), options });
      if (String(url).endsWith("/auth/csrf")) {
        return jsonResponse(200, { success: true, csrf_token: "csrf-social-token-123456789" });
      }
      return jsonResponse(200, { success: true });
    },
  });
  const friendId = "00000000-0000-4000-8000-000000000001";
  const requestId = "00000000-0000-4000-8000-000000000002";

  await api.searchFriends("Ромашка");
  await api.friends();
  await api.incomingFriendRequests();
  await api.outgoingFriendRequests();
  await api.sendFriendRequest(friendId);
  await api.respondFriendRequest(requestId, true);
  await api.friendProgress(friendId);
  await api.updateNickname("НовыйНик");
  await api.myAchievements();
  await api.recordAchievementEvent("letter_opened", "letter-event-2026-12-20");
  await api.processPendingAchievementRewards();

  const requests = calls.filter(call => call.url.includes("/social/") || call.url.includes("/auth/update-nickname") || call.url.includes("/economy/achievement"));
  assert.deepEqual(requests.map(call => call.options.method), [
    "POST", "GET", "GET", "GET", "POST", "POST", "POST", "POST", "GET", "POST", "POST",
  ]);
  assert.deepEqual(JSON.parse(requests[0].options.body), { query: "Ромашка" });
  assert.deepEqual(JSON.parse(requests[4].options.body), { participant_id: friendId });
  assert.deepEqual(JSON.parse(requests[5].options.body), { request_id: requestId, accept: true });
  assert.deepEqual(JSON.parse(requests[6].options.body), { participant_id: friendId });
  assert.deepEqual(JSON.parse(requests[7].options.body), { nickname: "НовыйНик" });
  assert.deepEqual(JSON.parse(requests[9].options.body), {
    event: "letter_opened", event_key: "letter-event-2026-12-20",
  });
  assert.deepEqual(JSON.parse(requests[10].options.body), {});
  const writes = requests.filter(call => call.options.method === "POST");
  assert.ok(writes.every(call =>
    call.options.headers.get("X-CSRF-Token") === "csrf-social-token-123456789"
  ));
});


test("password reset request is public and does not require an existing CSRF cookie", async () => {
  const calls = [];
  const api = createApiClient({
    fetchImpl: async (url, options) => {
      calls.push({ url: String(url), options });
      return jsonResponse(200, {
        success: true,
        message: "Если данные совпадают с активным аккаунтом, запрос будет передан администратору.",
      });
    },
  });
  const result = await api.requestPasswordReset({
    username: "child_01", full_name: "Иван Иванов", nickname: "Ромашка",
  });
  assert.equal(result.success, true);
  assert.equal(calls.length, 1);
  assert.match(calls[0].url, /\/auth\/password-reset-requests$/);
  assert.equal(calls[0].options.method, "POST");
  assert.equal(calls[0].options.headers.has("X-CSRF-Token"), false);
  assert.deepEqual(JSON.parse(calls[0].options.body), {
    username: "child_01", full_name: "Иван Иванов", nickname: "Ромашка",
  });
});

test("admin password reset queue reads and actions use the protected Auth endpoints", async () => {
  const calls = [];
  const api = createApiClient({
    fetchImpl: async (url, options) => {
      calls.push({ url: String(url), options });
      if (String(url).endsWith("/auth/csrf")) {
        return jsonResponse(200, { success: true, csrf_token: "csrf-password-reset-token-123456" });
      }
      return jsonResponse(200, { success: true, requests: [] });
    },
  });

  await api.adminPasswordResetRequests();
  await api.adminProcessPasswordResetRequest({
    request_id: "00000000-0000-4000-8000-000000000001",
    action: "mark_in_progress",
    admin_note: "Проверяем",
  });
  const callsToRoute = calls.filter(call => call.url.includes("/auth/admin/password-reset-requests"));
  assert.deepEqual(callsToRoute.map(call => call.options.method), ["GET", "POST"]);
  assert.deepEqual(JSON.parse(callsToRoute[1].options.body), {
    request_id: "00000000-0000-4000-8000-000000000001",
    action: "mark_in_progress",
    admin_note: "Проверяем",
  });
  assert.equal(callsToRoute[1].options.headers.get("X-CSRF-Token"), "csrf-password-reset-token-123456");
});


test("Yandex wallet, game completion and hint methods use participant-scoped economy API", async () => {
  const calls = [];
  const api = createApiClient({
    fetchImpl: async (url, options) => {
      calls.push({ url: String(url), options });
      if (String(url).endsWith("/auth/csrf")) {
        return jsonResponse(200, { success: true, csrf_token: "csrf-economy-token-123456789" });
      }
      return jsonResponse(200, { success: true, balance: 42, points_awarded: 20 });
    },
  });

  const wallet = await api.myTransactions();
  assert.equal(wallet.balance, 42);
  await api.completeDailyGame("backpack", 14, ["good_01", "good_02"]);
  await api.useGameHint("find_difference", "attempt-123", 1, "hint-idempotency-123");

  const requests = calls.filter(call =>
    call.url.includes("/economy/me/transactions") ||
    call.url.includes("/economy/daily-game") ||
    call.url.includes("/economy/hint")
  );
  assert.deepEqual(requests.map(call => call.options.method), ["GET", "POST", "POST"]);
  assert.equal(requests[0].options.headers.has("X-CSRF-Token"), false);
  assert.deepEqual(JSON.parse(requests[1].options.body), {
    game_slug: "backpack",
    score: 14,
    item_ids: ["good_01", "good_02"],
    idempotency_key: JSON.parse(requests[1].options.body).idempotency_key,
  });
  assert.equal(typeof JSON.parse(requests[1].options.body).idempotency_key, "string");
  assert.deepEqual(JSON.parse(requests[2].options.body), {
    game_slug: "find_difference",
    attempt_id: "attempt-123",
    hint_number: 1,
    idempotency_key: "hint-idempotency-123",
  });
  assert.ok(requests.slice(1).every(call =>
    call.options.headers.get("X-CSRF-Token") === "csrf-economy-token-123456789"
  ));
});


test("Yandex preview fails closed when the Gateway base URL is missing", async () => {
  let fetchCalls = 0;
  const api = createApiClient({
    baseUrl: null,
    fetchImpl: async () => {
      fetchCalls += 1;
      return jsonResponse(200, {});
    },
  });
  await assert.rejects(api.me(), /Yandex API Gateway ещё не настроен/);
  await assert.rejects(api.requestPasswordReset({
    username: "child_01", full_name: "Иван Иванов", nickname: "Ромашка",
  }), /Yandex API Gateway ещё не настроен/);
  assert.equal(fetchCalls, 0, "missing Yandex Gateway must never fall back to the old website host");
});


test("Yandex stereogram progress and answer methods call authenticated economy routes", async () => {
  const calls = [];
  const api = createApiClient({
    fetchImpl: async (url, options) => {
      calls.push({ url: String(url), options });
      if (String(url).endsWith("/auth/csrf")) {
        return jsonResponse(200, { success: true, csrf_token: "csrf-stereogram-token-123456789" });
      }
      if (String(url).endsWith("/economy/stereograms/progress")) {
        return jsonResponse(200, { success: true, completed_images: [1, 3], completed_count: 2, all_completed: false });
      }
      return jsonResponse(200, { success: true, status: "correct", points_awarded: 10, completed_count: 3 });
    },
  });

  const progress = await api.stereogramProgress();
  assert.deepEqual(progress.completed_images, [1, 3]);
  const answer = await api.submitStereogramAnswer(2, "Логотип Горизонта");
  assert.equal(answer.status, "correct");

  const requests = calls.filter(call => call.url.includes("/economy/stereograms/"));
  assert.deepEqual(requests.map(call => call.options.method), ["GET", "POST"]);
  assert.equal(requests[0].options.headers.has("X-CSRF-Token"), false);
  assert.deepEqual(JSON.parse(requests[1].options.body), {
    image_number: 2,
    answer: "Логотип Горизонта",
  });
  assert.equal(requests[1].options.headers.get("X-CSRF-Token"), "csrf-stereogram-token-123456789");
});


test("avatar upload sends raw WebP bytes with CSRF and profile config updates through the App API", async () => {
  const calls = [];
  const api = createApiClient({
    fetchImpl: async (url, options) => {
      calls.push({ url: String(url), options });
      if (String(url).endsWith("/auth/csrf")) {
        return jsonResponse(200, { success: true, csrf_token: "csrf-avatar-token-12345678901234567890" });
      }
      if (String(url).endsWith("/profile/me/avatar")) {
        return jsonResponse(200, {
          success: true,
          profile: { avatar_url: "https://storage.yandexcloud.net/gorizont-avatars/participant-avatars/00000000-0000-4000-8000-000000000001/avatar.webp" },
        });
      }
      return jsonResponse(200, { success: true, profile: { avatar_config: { version: 2 } } });
    },
  });
  const image = new Blob([Buffer.from("RIFF0000WEBPVP8 ")], { type: "image/webp" });
  await api.uploadAvatar(image);
  const avatarConfig = {
    version: 2, character: "bear", top: 4, topKind: "tshirts",
    bottom: 3, bottomKind: "pants", shoes: 2,
    personality: { primary: "curious", secondary: "calm" },
    personality_changed_at: "2026-12-21T09:00:00.000Z",
  };
  await api.updateAvatarConfig(avatarConfig);

  const uploadCall = calls.find(call => call.url.endsWith("/profile/me/avatar"));
  assert.ok(uploadCall);
  assert.equal(uploadCall.options.method, "POST");
  const uploadHeaders = new Headers(uploadCall.options.headers);
  assert.equal(uploadHeaders.get("Content-Type"), "image/webp");
  assert.equal(uploadHeaders.get("X-CSRF-Token"), "csrf-avatar-token-12345678901234567890");
  assert.equal(uploadCall.options.body, image);
  const configCall = calls.find(call => call.url.endsWith("/profile/me/avatar-config"));
  assert.equal(configCall.options.method, "PATCH");
  assert.deepEqual(JSON.parse(configCall.options.body), { avatar_config: avatarConfig });
});

test("avatar upload rejects non-WebP and oversized files before any network request", async () => {
  let requests = 0;
  const api = createApiClient({
    fetchImpl: async () => { requests += 1; return jsonResponse(200, {}); },
  });
  await assert.rejects(api.uploadAvatar(new Blob(["not-webp"], { type: "image/png" })), TypeError);
  await assert.rejects(api.uploadAvatar(new Blob([new Uint8Array(2 * 1024 * 1024 + 1)], { type: "image/webp" })), TypeError);
  assert.equal(requests, 0);
});


test("Yandex-only test sessions persist in tab storage and authenticate later pages without third-party cookies", async () => {
  const values = new Map();
  const storage = {
    getItem(key) { return values.get(key) ?? null; },
    setItem(key, value) { values.set(key, String(value)); },
    removeItem(key) { values.delete(key); },
  };
  const calls = [];
  const session = {
    access_token: "access-token-for-yandex-test-branch-123456",
    refresh_token: "refresh-token-for-yandex-test-branch-123456789",
  };
  const firstPage = createApiClient({
    baseUrl: "https://api.example.test/api/v1",
    testSessionMode: true,
    storage,
    fetchImpl: async (url, options) => {
      calls.push({ url: String(url), options });
      if (String(url).endsWith("/auth/login")) {
        return jsonResponse(200, {
          success: true, csrf_token: "csrf-login-token-123456789",
          participant: { id: "participant-1" }, test_session: session,
        });
      }
      return jsonResponse(200, { success: true });
    },
  });

  await firstPage.login({ username: "kid", password: "secret" });
  const stored = JSON.parse(storage.getItem("gorizont-yandex-test-session-v1"));
  assert.deepEqual(stored, session);

  // Simulate a page navigation/reload: a new API client reads the same tab session.
  const nextPage = createApiClient({
    baseUrl: "https://api.example.test/api/v1",
    testSessionMode: true,
    storage,
    fetchImpl: async (url, options) => {
      calls.push({ url: String(url), options });
      if (String(url).endsWith("/auth/csrf")) {
        return jsonResponse(200, { success: true, csrf_token: "csrf-restored-token-123456789" });
      }
      if (String(url).endsWith("/auth/me")) {
        return jsonResponse(200, {
          success: true, user: { participant: { id: "participant-1" }, staff: null },
        });
      }
      return jsonResponse(200, { success: true });
    },
  });

  const restored = await nextPage.me();
  assert.equal(restored.participant.id, "participant-1");
  await nextPage.updateNickname("НовыйНик");

  const meCall = calls.find(call => call.url.endsWith("/auth/me"));
  const csrfCall = calls.find(call => call.url.endsWith("/auth/csrf"));
  const writeCall = calls.find(call => call.url.endsWith("/auth/update-nickname"));
  for (const call of [meCall, csrfCall, writeCall]) {
    assert.equal(call.options.headers.get("Authorization"), "Bearer " + session.access_token);
    assert.equal(call.options.headers.get("X-Gorizont-Refresh-Token"), session.refresh_token);
  }
  assert.equal(writeCall.options.headers.get("X-CSRF-Token"), "csrf-restored-token-123456789");
});

test("test bearer sessions rotate tokens on refresh and clear them on logout", async () => {
  const values = new Map();
  const storage = {
    getItem(key) { return values.get(key) ?? null; },
    setItem(key, value) { values.set(key, String(value)); },
    removeItem(key) { values.delete(key); },
  };
  const oldSession = {
    access_token: "old-access-token-for-yandex-test-123456789",
    refresh_token: "old-refresh-token-for-yandex-test-123456789",
  };
  const newSession = {
    access_token: "new-access-token-for-yandex-test-123456789",
    refresh_token: "new-refresh-token-for-yandex-test-123456789",
  };
  storage.setItem("gorizont-yandex-test-session-v1", JSON.stringify(oldSession));
  const calls = [];
  const api = createApiClient({
    baseUrl: "https://api.example.test/api/v1",
    testSessionMode: true,
    storage,
    fetchImpl: async (url, options) => {
      calls.push({ url: String(url), options });
      if (String(url).endsWith("/auth/csrf")) {
        return jsonResponse(200, { success: true, csrf_token: "csrf-refresh-token-123456789" });
      }
      if (String(url).endsWith("/auth/refresh")) {
        assert.equal(options.headers.get("X-Gorizont-Refresh-Token"), oldSession.refresh_token);
        return jsonResponse(200, { success: true, csrf_token: "csrf-new-token-123456789", test_session: newSession });
      }
      if (String(url).endsWith("/profile/me")) {
        if (options.headers.get("Authorization") === "Bearer " + oldSession.access_token) {
          return jsonResponse(401, { error: "Сессия истекла." });
        }
        return jsonResponse(200, { success: true, profile: { id: "participant-1" } });
      }
      if (String(url).endsWith("/auth/logout")) return jsonResponse(200, { success: true });
      return jsonResponse(200, {});
    },
  });

  await api.get("/profile/me");
  assert.equal(JSON.parse(storage.getItem("gorizont-yandex-test-session-v1")).access_token, newSession.access_token);
  const refreshedProfile = calls.filter(call => call.url.endsWith("/profile/me")).at(-1);
  assert.equal(refreshedProfile.options.headers.get("Authorization"), "Bearer " + newSession.access_token);
  await api.logout();
  assert.equal(storage.getItem("gorizont-yandex-test-session-v1"), null);
});


test("Yandex test mode omits third-party cookies while authenticating with tab-scoped bearer session", async () => {
  const values = new Map();
  const storage = {
    getItem(key) { return values.get(key) ?? null; },
    setItem(key, value) { values.set(key, String(value)); },
    removeItem(key) { values.delete(key); },
  };
  const session = {
    access_token: "access-token-for-yandex-test-branch-123456",
    refresh_token: "refresh-token-for-yandex-test-branch-123456789",
  };
  const calls = [];
  const loginApi = createApiClient({
    baseUrl: "https://api.example.test/api/v1",
    testSessionMode: true,
    storage,
    fetchImpl: async (url, options) => {
      calls.push({ page: "login", url: String(url), options });
      if (String(url).endsWith("/auth/login")) {
        return jsonResponse(200, {
          success: true, csrf_token: "csrf-login-token-123456789", test_session: session,
        });
      }
      return jsonResponse(200, {});
    },
  });

  await loginApi.login({ username: "kid", password: "secret" });

  // A reload creates a fresh API client; it must recover only from tab storage.
  const browserApi = createApiClient({
    baseUrl: "https://api.example.test/api/v1",
    testSessionMode: true,
    storage,
    fetchImpl: async (url, options) => {
      calls.push({ page: "reloaded", url: String(url), options });
      if (String(url).endsWith("/auth/csrf")) {
        return jsonResponse(200, { success: true, csrf_token: "csrf-browser-token-123456789" });
      }
      if (String(url).endsWith("/auth/me")) {
        return jsonResponse(200, { success: true, user: { participant: { id: "kid-1" }, staff: null } });
      }
      return jsonResponse(200, { success: true, balance: 0, transactions: [] });
    },
  });

  await browserApi.me();
  await browserApi.myTransactions();
  await browserApi.updateNickname("НовыйНик");

  assert.ok(calls.length >= 5);
  for (const call of calls) {
    assert.equal(call.options.credentials, "omit", "Test mode must not depend on cross-site cookies.");
  }
  const meCall = calls.find(call => call.url.endsWith("/auth/me"));
  assert.equal(meCall.options.headers.get("Authorization"), "Bearer " + session.access_token);
  assert.equal(meCall.options.headers.get("X-Gorizont-Refresh-Token"), session.refresh_token);
  const csrfCall = calls.find(call => call.url.endsWith("/auth/csrf"));
  assert.equal(csrfCall.options.headers.get("Authorization"), "Bearer " + session.access_token);
  const writeCall = calls.find(call => call.url.endsWith("/auth/update-nickname"));
  assert.equal(writeCall.options.headers.get("X-CSRF-Token"), "csrf-browser-token-123456789");
});

test("Yandex test session survives a temporary refresh API failure", async () => {
  const values = new Map();
  const storage = {
    getItem(key) { return values.get(key) ?? null; },
    setItem(key, value) { values.set(key, String(value)); },
    removeItem(key) { values.delete(key); },
  };
  const session = {
    access_token: "access-token-preserved-after-temporary-api-failure-123",
    refresh_token: "refresh-token-preserved-after-temporary-api-failure-123",
  };
  storage.setItem("gorizont-yandex-test-session-v1", JSON.stringify(session));
  const calls = [];
  const api = createApiClient({
    baseUrl: "https://api.example.test/api/v1",
    testSessionMode: true,
    storage,
    fetchImpl: async (url, options) => {
      calls.push({ url: String(url), options });
      if (String(url).endsWith("/profile/me")) {
        return jsonResponse(401, { error: "Требуется обновление сессии." });
      }
      if (String(url).endsWith("/auth/csrf")) {
        return jsonResponse(200, { success: true, csrf_token: "csrf-temporary-failure-123456789" });
      }
      if (String(url).endsWith("/auth/refresh")) {
        return jsonResponse(503, { error: "Сервис временно недоступен." });
      }
      return jsonResponse(500, {});
    },
  });

  await assert.rejects(api.get("/profile/me"), error => error.status === 503);
  assert.deepEqual(JSON.parse(storage.getItem("gorizont-yandex-test-session-v1")), session);
  assert.equal(calls.some(call => call.url.endsWith("/auth/refresh")), true);
});

test("Yandex test client does not attempt refresh when no local session exists", async () => {
  const values = new Map();
  const storage = {
    getItem(key) { return values.get(key) ?? null; },
    setItem(key, value) { values.set(key, String(value)); },
    removeItem(key) { values.delete(key); },
  };
  const calls = [];
  const api = createApiClient({
    baseUrl: "https://api.example.test/api/v1",
    testSessionMode: true,
    storage,
    fetchImpl: async (url, options) => {
      calls.push({ url: String(url), options });
      return jsonResponse(401, { error: "Требуется авторизация." });
    },
  });

  await assert.rejects(api.me(), error => error.status === 401);
  assert.deepEqual(calls.map(call => new URL(call.url).pathname), ["/api/v1/auth/me"]);
  assert.equal(storage.getItem("gorizont-yandex-test-session-v1"), null);
});

test("Yandex test session is cleared only when refresh explicitly returns unauthorized", async () => {
  const values = new Map();
  const storage = {
    getItem(key) { return values.get(key) ?? null; },
    setItem(key, value) { values.set(key, String(value)); },
    removeItem(key) { values.delete(key); },
  };
  const session = {
    access_token: "access-token-clear-after-explicit-unauthorized-123",
    refresh_token: "refresh-token-clear-after-explicit-unauthorized-123",
  };
  storage.setItem("gorizont-yandex-test-session-v1", JSON.stringify(session));
  const api = createApiClient({
    baseUrl: "https://api.example.test/api/v1",
    testSessionMode: true,
    storage,
    fetchImpl: async url => {
      if (String(url).endsWith("/auth/csrf")) {
        return jsonResponse(200, { success: true, csrf_token: "csrf-unauthorized-test-123456789" });
      }
      if (String(url).endsWith("/profile/me")) {
        return jsonResponse(401, { error: "Сессия истекла." });
      }
      if (String(url).endsWith("/auth/refresh")) {
        return jsonResponse(401, { error: "Сессия недействительна." });
      }
      return jsonResponse(500, {});
    },
  });

  await assert.rejects(api.get("/profile/me"), error => error.status === 401);
  assert.equal(storage.getItem("gorizont-yandex-test-session-v1"), null);
});


test("API timeouts are translated into a clear retryable error", async () => {
  const api = createApiClient({
    baseUrl: "https://api.example.test/api/v1",
    fetchImpl: async () => {
      const error = new Error("signal timed out");
      error.name = "TimeoutError";
      throw error;
    },
  });

  await assert.rejects(api.get("/social/achievements"), error => {
    assert.equal(error.name, "ApiTimeoutError");
    assert.equal(error.code, "API_TIMEOUT");
    assert.match(error.message, /Сервис отвечает слишком долго/);
    return true;
  });
});


test("server-side YDB signal timeout responses become retryable Russian API errors", async () => {
  const api = createApiClient({
    baseUrl: "https://api.example.test/api/v1",
    fetchImpl: async () => jsonResponse(504, { error: "signal timed out" }),
  });

  await assert.rejects(api.get("/social/achievements"), error => {
    assert.equal(error.name, "ApiTimeoutError");
    assert.equal(error.code, "API_TIMEOUT");
    assert.equal(error.status, 504);
    assert.match(error.message, /Сервер не успел завершить запрос/);
    return true;
  });
});

test("completeDailyGame sends the same caller-supplied idempotency key", async () => {
  const calls = [];
  const api = createApiClient({
    fetchImpl: async (url, options) => {
      calls.push({ url: String(url), options });
      if (String(url).endsWith("/auth/csrf")) {
        return jsonResponse(200, { success: true, csrf_token: "csrf-game-token-123456789" });
      }
      return jsonResponse(200, { success: true, pointsAwarded: 20 });
    },
  });

  await api.completeDailyGame("map_hunt", 8, ["map_01"], "stable-map-reward-key-123456");
  const request = calls.find(call => call.url.endsWith("/economy/daily-game"));
  assert.ok(request);
  assert.equal(JSON.parse(request.options.body).idempotency_key, "stable-map-reward-key-123456");
});


test("simultaneous auth/me checks share one network request", async () => {
  let calls = 0;
  let release;
  const api = createApiClient({
    baseUrl: "https://api.example.test/api/v1",
    fetchImpl: async () => {
      calls += 1;
      await new Promise(resolve => { release = resolve; });
      return jsonResponse(200, { user: { participant: { id: "participant-1" } } });
    },
  });

  const first = api.me();
  const second = api.me();
  await new Promise(resolve => setImmediate(resolve));
  assert.equal(calls, 1);
  release();
  const [a, b] = await Promise.all([first, second]);
  assert.equal(a.participant.id, "participant-1");
  assert.equal(b.participant.id, "participant-1");
});


test("achievement event client sends the YDB event and stable idempotency key", async () => {
  const calls = [];
  const api = createApiClient({
    fetchImpl: async (url, options) => {
      calls.push({ url: String(url), options });
      if (String(url).endsWith("/auth/csrf")) {
        return jsonResponse(200, { success: true, csrf_token: "csrf-achievement-token-123456" });
      }
      return jsonResponse(200, { success: true, unlocked: [] });
    },
  });

  await api.recordAchievementEvent("map_run_completed", "stable-map-achievement-event-123456");
  const request = calls.find(call => call.url.endsWith("/economy/achievement"));
  assert.ok(request);
  assert.equal(request.options.method, "POST");
  assert.deepEqual(JSON.parse(request.options.body), {
    event: "map_run_completed",
    event_key: "stable-map-achievement-event-123456",
  });
});


test("Yandex test session works in memory when browser session storage is blocked", async () => {
  const calls = [];
  const api = createApiClient({
    baseUrl: "https://api.example.test/api/v1",
    testSessionMode: true,
    storage: null,
    fetchImpl: async (url, options) => {
      calls.push({ url: String(url), options });
      if (String(url).endsWith("/auth/login")) {
        return jsonResponse(200, {
          success: true,
          test_session: {
            access_token: "access_token_123456789012345",
            refresh_token: "refresh_token_123456789012345",
          },
        });
      }
      if (String(url).endsWith("/auth/me")) {
        return jsonResponse(200, { success: true, user: { participant: { id: "p-1" } } });
      }
      return jsonResponse(200, { success: true });
    },
  });

  await api.login({ username: "child", password: "password" });
  const user = await api.me();
  assert.equal(user.participant.id, "p-1");
  assert.equal(calls[1].options.headers.get("Authorization"),
    "Bearer access_token_123456789012345");
});
