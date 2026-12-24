/** Browser-side Yandex API adapter used only by the explicit Yandex preview. */
import "./yandex-api-config.js";
const DEFAULT_BASE_URL = "/api/v1";
const MUTATING_METHODS = new Set(["POST", "PUT", "PATCH", "DELETE"]);
const CSRF_EXEMPT_PATHS = new Set(["/auth/login", "/auth/register", "/auth/change-temporary-password", "/auth/password-reset-requests", "/auth/password-reset/complete"]);
const TEST_SESSION_STORAGE_KEY = "gorizont-yandex-test-session-v1";
const TEST_TOKEN_RE = /^[A-Za-z0-9_-]{20,200}$/;
const API_REQUEST_TIMEOUT_MS = 50_000;

function apiRequestSignal() {
  return typeof AbortSignal !== "undefined" &&
    typeof AbortSignal.timeout === "function"
    ? AbortSignal.timeout(API_REQUEST_TIMEOUT_MS)
    : undefined;
}

function normalizeBaseUrl(value) {
  if (value === null) return null;
  const raw = typeof value === "string" && value.trim() ? value.trim() : DEFAULT_BASE_URL;
  return raw.replace(/\/+$/, "");
}

function defaultBaseUrl() {
  try {
    if (globalThis.sessionStorage?.getItem("gorizont-auth-backend-preview") === "yandex") {
      return globalThis.GORIZONT_API_BASE_URL ?? null;
    }
  } catch {
    // A blocked sessionStorage must not silently route a Yandex request to the old site host.
    return null;
  }
  return globalThis.GORIZONT_API_BASE_URL ?? DEFAULT_BASE_URL;
}

function resolveSessionStorage(candidate) {
  if (candidate !== undefined) return candidate;
  try { return globalThis.sessionStorage; }
  catch { return null; }
}

function requireConfiguredBase(base) {
  if (!base) {
    throw new Error(globalThis.GORIZONT_API_CONFIG_ERROR ||
      "Yandex API Gateway ещё не настроен для этой preview-ссылки.");
  }
}
function makeHttpError(status, payload) {
  const serverMessage = payload?.error?.message ??
    payload?.message ??
    payload?.error ??
    "Не удалось выполнить запрос. Попробуйте ещё раз.";
  const timedOut = /signal timed out|operation was aborted due to timeout/i.test(String(serverMessage));
  const error = new Error(timedOut
    ? "Сервер не успел завершить запрос. Проверь подключение и повтори действие."
    : serverMessage);
  error.name = timedOut ? "ApiTimeoutError" : "ApiError";
  error.status = status;
  error.code = timedOut ? "API_TIMEOUT" : (payload?.error?.code ?? payload?.code ?? "HTTP_ERROR");
  error.payload = payload;
  return error;
}

export function createApiClient({
  baseUrl = defaultBaseUrl(),
  fetchImpl = globalThis.fetch,
  onAuthChange = null,
  testSessionMode = globalThis.GORIZONT_YANDEX_TEST_MODE === true,
  storage: suppliedStorage,
} = {}) {
  if (typeof fetchImpl !== "function") throw new TypeError("fetch implementation is required");

  const storage = resolveSessionStorage(suppliedStorage);
  const base = normalizeBaseUrl(baseUrl);
  let csrfToken = null;
  let refreshPromise = null;
  let mePromise = null;
  let authUser = null;
  let testSession = null;

  function readTestSession() {
    if (!testSessionMode) return null;
    try {
      const stored = storage?.getItem(TEST_SESSION_STORAGE_KEY);
      if (!stored) return null;
      const parsed = JSON.parse(stored);
      if (TEST_TOKEN_RE.test(parsed?.access_token || "") &&
          TEST_TOKEN_RE.test(parsed?.refresh_token || "")) return parsed;
    } catch { /* Missing or inaccessible tab storage means no local test session. */ }
    return null;
  }

  function saveTestSession(value) {
    if (!testSessionMode) return false;
    if (!TEST_TOKEN_RE.test(value?.access_token || "") ||
        !TEST_TOKEN_RE.test(value?.refresh_token || "")) return false;
    testSession = {
      access_token: value.access_token,
      refresh_token: value.refresh_token,
    };
    try { storage?.setItem(TEST_SESSION_STORAGE_KEY, JSON.stringify(testSession)); }
    catch { /* The in-memory test session remains valid until this page closes. */ }
    return true;
  }

  function clearTestSession() {
    testSession = null;
    if (!testSessionMode) return;
    try { storage?.removeItem(TEST_SESSION_STORAGE_KEY); } catch { /* Best effort. */ }
  }

  function withTestSessionHeaders(headers) {
    if (!testSessionMode || !testSession) return headers;
    headers.set("Authorization", "Bearer " + testSession.access_token);
    headers.set("X-Gorizont-Refresh-Token", testSession.refresh_token);
    return headers;
  }

  testSession = readTestSession();

  async function requestFetch(...args) {
    try {
      return await fetchImpl(...args);
    } catch (error) {
      if (error?.name === "TimeoutError" || error?.name === "AbortError" ||
          /signal timed out|operation was aborted due to timeout/i.test(String(error?.message || ""))) {
        const timeout = new Error(
          "Сервис отвечает слишком долго. Проверь подключение и повтори действие чуть позже.",
        );
        timeout.name = "ApiTimeoutError";
        timeout.code = "API_TIMEOUT";
        timeout.cause = error;
        throw timeout;
      }
      throw error;
    }
  }

  function notifyAuthChange(user) {
    authUser = user ?? null;
    if (typeof onAuthChange === "function") onAuthChange(authUser);
    if (typeof globalThis.dispatchEvent === "function" && typeof globalThis.CustomEvent === "function") {
      globalThis.dispatchEvent(new CustomEvent("gorizont:auth-changed", {
        detail: { user: authUser },
      }));
    }
  }

  async function decode(response) {
    const raw = await response.text();
    let payload = {};
    if (raw) {
      try { payload = JSON.parse(raw); }
      catch { payload = { message: "Сервер вернул некорректный ответ." }; }
    }
    if (!response.ok) throw makeHttpError(response.status, payload);
    return payload;
  }

  async function rawRequest(path, {
    method = "GET",
    body,
    headers = {},
    retryAuth = true,
  } = {}) {
    requireConfiguredBase(base);
    const upperMethod = method.toUpperCase();
    const requestHeaders = withTestSessionHeaders(new Headers(headers));
    if (body !== undefined && !requestHeaders.has("Content-Type")) {
      requestHeaders.set("Content-Type", "application/json");
    }
    if (MUTATING_METHODS.has(upperMethod) && !CSRF_EXEMPT_PATHS.has(path)) {
      const token = await ensureCsrfToken();
      requestHeaders.set("X-CSRF-Token", token);
    }

    const response = await requestFetch(`${base}${path.startsWith("/") ? path : `/${path}`}`, {
      method: upperMethod,
      headers: requestHeaders,
      credentials: testSessionMode ? "omit" : "include",
      cache: "no-store",
      signal: apiRequestSignal(),
      body: body === undefined ? undefined : JSON.stringify(body),
    });

    const canAttemptRefresh = !testSessionMode || Boolean(testSession);
    if (response.status === 401 && canAttemptRefresh && retryAuth &&
        path !== "/auth/login" && path !== "/auth/register" && path !== "/auth/refresh") {
      await refreshSession();
      return rawRequest(path, { method: upperMethod, body, headers, retryAuth: false });
    }
    return decode(response);
  }

  async function ensureCsrfToken(force = false) {
    requireConfiguredBase(base);
    if (csrfToken && !force) return csrfToken;
    const response = await requestFetch(`${base}/auth/csrf`, {
      method: "GET",
      headers: withTestSessionHeaders(new Headers()),
      credentials: testSessionMode ? "omit" : "include",
      cache: "no-store",
      signal: apiRequestSignal(),
    });
    const payload = await decode(response);
    if (typeof payload.csrf_token !== "string" || payload.csrf_token.length < 16) {
      throw new Error("Сервер не выдал CSRF token.");
    }
    csrfToken = payload.csrf_token;
    return csrfToken;
  }

  async function refreshSession() {
    if (!refreshPromise) {
      refreshPromise = (async () => {
        csrfToken = null;
        const token = await ensureCsrfToken(true);
        const refreshHeaders = withTestSessionHeaders(new Headers({
          "X-CSRF-Token": token, "Content-Type": "application/json",
        }));
        const response = await requestFetch(`${base}/auth/refresh`, {
          method: "POST",
          headers: refreshHeaders,
          credentials: testSessionMode ? "omit" : "include",
          cache: "no-store",
          signal: apiRequestSignal(),
          body: "{}",
        });
        const payload = await decode(response);
        if (payload.test_session) saveTestSession(payload.test_session);
        csrfToken = payload.csrf_token ?? null;
        return payload;
      })().catch(error => {
        csrfToken = null;
        // A temporary outage, rate limit, CORS failure or server error must
        // never erase a still-valid refresh credential from the browser.
        // Clear the local session only after the refresh endpoint explicitly
        // rejects that credential as unauthorized.
        if (error?.status === 401) {
          clearTestSession();
          notifyAuthChange(null);
        }
        throw error;
      }).finally(() => {
        refreshPromise = null;
      });
    }
    return refreshPromise;
  }

  const api = {
    request: rawRequest,
    get(path, options = {}) { return rawRequest(path, { ...options, method: "GET" }); },
    post(path, body = {}, options = {}) { return rawRequest(path, { ...options, method: "POST", body }); },
    patch(path, body = {}, options = {}) { return rawRequest(path, { ...options, method: "PATCH", body }); },
    put(path, body = {}, options = {}) { return rawRequest(path, { ...options, method: "PUT", body }); },
    delete(path, options = {}) { return rawRequest(path, { ...options, method: "DELETE" }); },

    async login(credentials) {
      csrfToken = null;
      const payload = await rawRequest("/auth/login", { method: "POST", body: credentials, retryAuth: false });
      if (testSessionMode) {
        if (payload.test_session) {
          saveTestSession(payload.test_session);
        } else if (payload.must_change_password === true) {
          clearTestSession();
        } else {
          throw new Error("Yandex test API не вернул данные сессии. Вход не завершён.");
        }
      }
      csrfToken = payload.csrf_token ?? null;
      const authenticatedUser = payload.user ?? (payload.csrf_token
        ? { participant: payload.participant ?? null, staff: payload.staff ?? null }
        : null);
      notifyAuthChange(authenticatedUser);
      return payload;
    },

    async register(details) {
      const payload = await rawRequest("/auth/register", { method: "POST", body: details, retryAuth: false });
      return payload;
    },

    async me() {
      if (!mePromise) {
        mePromise = (async () => {
          const payload = await rawRequest("/auth/me");
          notifyAuthChange(payload.user ?? null);
          return payload.user ?? null;
        })().finally(() => {
          mePromise = null;
        });
      }
      return mePromise;
    },

    async uploadAvatar(blob) {
      requireConfiguredBase(base);
      if (!(blob instanceof Blob) || blob.type !== "image/webp" ||
          blob.size <= 0 || blob.size > 2 * 1024 * 1024) {
        throw new TypeError("Аватар должен быть WebP размером не больше 2 МБ.");
      }
      const send = async () => {
        const token = await ensureCsrfToken();
        const headers = new Headers({
          "Content-Type": "image/webp",
          "X-CSRF-Token": token,
        });
        return requestFetch(`${base}/profile/me/avatar`, {
          method: "POST",
          headers: withTestSessionHeaders(headers),
          credentials: testSessionMode ? "omit" : "include",
          cache: "no-store",
          signal: apiRequestSignal(),
          body: blob,
        });
      };
      let response = await send();
      if (response.status === 401) {
        await refreshSession();
        response = await send();
      }
      return decode(response);
    },

    async updateAvatarConfig(avatarConfig) {
      return rawRequest("/profile/me/avatar-config", {
        method: "PATCH",
        body: { avatar_config: avatarConfig },
      });
    },

    async logout() {
      try {
        const payload = await rawRequest("/auth/logout", { method: "POST", body: {} });
        csrfToken = null;
        clearTestSession();
        notifyAuthChange(null);
        return payload;
      } catch (error) {
        if (error.status === 401) {
          csrfToken = null;
          clearTestSession();
          notifyAuthChange(null);
          return { success: true };
        }
        throw error;
      }
    },

    async changePassword(details) {
      const payload = await rawRequest("/auth/change-password", { method: "POST", body: details });
      csrfToken = null;
      clearTestSession();
      notifyAuthChange(null);
      return payload;
    },

    async changeTemporaryPassword(details) {
      const payload = await rawRequest("/auth/change-temporary-password", {
        method: "POST", body: details, retryAuth: false,
      });
      return payload;
    },

    async requestPasswordReset(details) {
      return rawRequest("/auth/password-reset-requests", {
        method: "POST", body: details, retryAuth: false,
      });
    },

    async adminPasswordResetRequests() {
      return rawRequest("/auth/admin/password-reset-requests");
    },    async adminCreatePasswordResetLink(participantId) {
      return rawRequest("/auth/admin/password-reset-link", {
        method: "POST", body: { participant_id: participantId },
      });
    },
    async adminUpdateParticipantEmail(details) {
      return rawRequest("/auth/admin/update-participant-email", {
        method: "POST", body: { participant_id: details.participant_id, email: details.email },
      });
    },

    async completePasswordReset(details) {
      return rawRequest("/auth/password-reset/complete", {
        method: "POST", body: details, retryAuth: false,
      });
    },

    async adminProcessPasswordResetRequest(details) {
      return rawRequest("/auth/admin/password-reset-requests", {
        method: "POST", body: {
          request_id: details.request_id,
          action: details.action,
          admin_note: details.admin_note ?? "",
        },
      });
    },

    async siteAccess() { return rawRequest("/site/access"); },
    async siteAppearance() { return rawRequest("/site/appearance"); },
    async adminSiteAppearance() { return rawRequest("/site/appearance/admin"); },
    async adminSetSiteAppearance(season) { return rawRequest("/site/appearance/admin", { method: "POST", body: { season } }); },
    async adminParticipants() { return rawRequest("/admin/participants"); },
    async adminUpdateParticipantNickname(details) {
      return rawRequest("/auth/admin/update-participant-nickname", {
        method: "POST",
        body: {
          participant_id: details.participant_id ?? details.participantId,
          nickname: details.nickname,
          reason: details.reason,
        },
      });
    },
    async adminSetParticipantRole(participantId, accessRole) {
      return rawRequest("/admin/participants/role", { method: "POST", body: { participant_id: participantId, access_role: accessRole } });
    },
    async adminSiteAccess() { return rawRequest("/site/access/admin"); },
    async adminSetSiteAccess(mode) {
      return rawRequest("/site/access/admin", { method: "POST", body: { mode } });
    },
    async adminAwardPoints(details) {
      const body = {
        participant_id: details.participant_id ?? details.participantId,
        amount: details.amount,
        reason: details.reason,
        idempotency_key: details.idempotency_key ?? details.idempotencyKey,
      };
      return rawRequest("/economy/admin/award", { method: "POST", body });
    },
    async adminDeductPoints(details) {
      const body = {
        participant_id: details.participant_id ?? details.participantId,
        amount: details.amount,
        description: details.description ?? details.reason,
        idempotency_key: details.idempotency_key ?? details.idempotencyKey,
      };
      delete body.reason;
      return rawRequest("/economy/admin/penalty", { method: "POST", body });
    },
    async adminPointTransactions(participantId) {
      return rawRequest("/economy/admin/transactions", { method: "POST", body: { participant_id: participantId } });
    },

    async stereogramProgress() {
      return rawRequest("/economy/stereograms/progress");
    },

    async submitStereogramAnswer(imageNumber, answer) {
      return rawRequest("/economy/stereograms/answer", {
        method: "POST", body: { image_number: imageNumber, answer },
      });
    },
    async myTransactions() {
      return rawRequest("/economy/me/transactions");
    },

    async completeDailyGame(gameSlug, score, itemIds = [], suppliedIdempotencyKey) {
      const idempotencyKey = suppliedIdempotencyKey ||
        globalThis.crypto?.randomUUID?.() ||
        ("gorizont-" + Date.now() + "-" + Math.random().toString(36).slice(2));
      return rawRequest("/economy/daily-game", {
        method: "POST",
        body: { game_slug: gameSlug, score, item_ids: itemIds, idempotency_key: idempotencyKey },
      });
    },

    async useGameHint(gameSlug, attemptId, hintNumber, idempotencyKey) {
      return rawRequest("/economy/hint", {
        method: "POST",
        body: { game_slug: gameSlug, attempt_id: attemptId, hint_number: hintNumber,
          idempotency_key: idempotencyKey ?? (globalThis.crypto?.randomUUID?.() ?? ("hint-" + Date.now())) },
      });
    },
    async supportRequests() { return rawRequest("/support/requests"); },
    async submitSupportRequest(details) {
      return rawRequest("/support/requests", { method: "POST", body: {
        category: details.category,
        topic: details.topic,
        description: details.description,
        attachment_url: details.attachment_url ?? null,
      } });
    },
    async adminSupportRequests() { return rawRequest("/support/admin/requests"); },
    async adminUpdateSupportRequest(details) {
      return rawRequest("/support/admin/requests", { method: "PATCH", body: {
        request_id: details.request_id,
        status: details.status,
        admin_note: details.admin_note ?? "",
      } });
    },
    async adminReplyToSupportRequest(details) {
      return rawRequest("/support/admin/replies", { method: "POST", body: {
        request_id: details.request_id,
        message: details.message,
      } });
    },
    async notifications() { return rawRequest("/notifications"); },
    async notificationCount() { return rawRequest("/notifications/unread-count"); },
    async markNotificationRead(notificationId) {
      return rawRequest("/notifications/read", { method: "POST", body: { notification_id: notificationId } });
    },
    async markAllNotificationsRead() {
      return rawRequest("/notifications/read-all", { method: "POST", body: {} });
    },
    async notificationPreferences() { return rawRequest("/notifications/preferences"); },
    async updateNotificationPreference(key, value) {
      return rawRequest("/notifications/preferences", { method: "PATCH", body: { key, value } });
    },
    async savePushSubscription(subscription) {
      return rawRequest("/notifications/push-subscriptions", { method: "POST", body: {
        endpoint: subscription.endpoint,
        keys: subscription.keys ?? {},
        user_agent: subscription.user_agent ?? null,
      } });
    },
    async removePushSubscription(endpoint) {
      return rawRequest("/notifications/push-subscriptions/remove", { method: "POST", body: { endpoint } });
    },
    async searchFriends(query) {
      return rawRequest("/social/friends/search", { method: "POST", body: { query } });
    },
    async friends() { return rawRequest("/social/friends"); },
    async incomingFriendRequests() { return rawRequest("/social/friends/requests/incoming"); },
    async outgoingFriendRequests() { return rawRequest("/social/friends/requests/outgoing"); },
    async sendFriendRequest(participantId) {
      return rawRequest("/social/friends/requests", { method: "POST", body: { participant_id: participantId } });
    },
    async respondFriendRequest(requestId, accept) {
      return rawRequest("/social/friends/requests/respond", { method: "POST", body: { request_id: requestId, accept } });
    },
    async friendProgress(participantId) {
      return rawRequest("/social/friends/profile", { method: "POST", body: { participant_id: participantId } });
    },
    async updateNickname(nickname) {
      return rawRequest("/auth/update-nickname", { method: "POST", body: { nickname } });
    },
    async myAchievements() { return rawRequest("/social/achievements"); },
    async recordAchievementEvent(event, eventKey) {
      return rawRequest("/economy/achievement", { method: "POST", body: {
        event, event_key: eventKey,
      } });
    },
    async processPendingAchievementRewards() {
      return rawRequest("/economy/achievement/rewards/process", { method: "POST", body: {} });
    },
    getCurrentUser() { return authUser; },
    clearLocalAuthState() { csrfToken = null; clearTestSession(); notifyAuthChange(null); },
  };

  return Object.freeze(api);
}

export const api = createApiClient();
