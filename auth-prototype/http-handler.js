import {
  adminResetParticipantPassword,
  authConstants,
  changeParticipantPassword,
  changeTemporaryPassword,
  loginWithLegacyBcrypt,
  registerParticipant,
} from "./auth-core.js";
import {
  listParticipantPasswordResetRequests,
  processParticipantPasswordResetRequest,
  requestParticipantPasswordReset,
  createParticipantPasswordResetLink,
  completeParticipantPasswordReset,
  adminUpdateParticipantEmail,
} from "./password-reset-core.js";
import { hashOpaqueToken } from "./auth-core.js";
import { buildOwnProfilePatch } from "./profile-core.js";
import { createRateLimiter, trustedClientIp } from "./rate-limit-core.js";
import {
  refreshSession,
  validateAccessToken,
} from "./session-core.js";
import {
  ACCESS_COOKIE_NAME,
  REFRESH_COOKIE_NAME,
  clearAuthCookies,
  createCsrfToken,
  readAuthCookies,
  serializeAuthCookie,
  verifyCsrfToken,
} from "./cookie-session.js";

// Password reset tokens are one-time, non-expiring, and stored as hashes in YDB.
const MAX_BODY_BYTES = 16 * 1024;
const ROUTE_METHODS = new Map([
  ["/auth/register", ["POST"]],
  ["/auth/login", ["POST"]],
  ["/auth/refresh", ["POST"]],
  ["/auth/logout", ["POST"]],
  ["/auth/me", ["GET"]],
  ["/profile/me", ["GET"]],
  ["/profile/me/avatar-config", ["PATCH"]],
  ["/profile/me/avatar", ["POST"]],
  ["/auth/csrf", ["GET"]],
  ["/auth/change-password", ["POST"]],
  ["/auth/change-temporary-password", ["POST"]],
  ["/auth/admin/reset-password", ["POST"]],
  ["/auth/password-reset-requests", ["POST"]],
  ["/auth/password-reset/complete", ["POST"]],
  ["/auth/admin/password-reset-link", ["POST"]],
  ["/auth/admin/update-participant-email", ["POST"]],
  ["/auth/admin/password-reset-requests", ["GET", "POST"]],
  ["/auth/update-nickname", ["POST"]],
  ["/auth/admin/update-participant-nickname", ["POST"]],
  ["/economy/daily-game", ["POST"]],
  ["/economy/me/transactions", ["GET"]],
  ["/economy/stereograms/progress", ["GET"]],
  ["/economy/stereograms/answer", ["POST"]],
  ["/economy/hint", ["POST"]],
  ["/economy/achievement", ["POST"]],
  ["/economy/achievement/rewards/process", ["POST"]],
  ["/economy/admin/penalty", ["POST"]],
  ["/economy/admin/award", ["POST"]],
  ["/economy/admin/transactions", ["POST"]],
  ["/site/access", ["GET"]],
  ["/site/appearance", ["GET"]],
  ["/site/appearance/admin", ["GET", "POST"]],
  ["/site/access/admin", ["GET", "POST"]],
  ["/admin/participants", ["GET"]],
  ["/admin/participants/role", ["POST"]],
  ["/support/requests", ["GET", "POST"]],
  ["/support/admin/requests", ["GET", "PATCH"]],
  ["/support/admin/replies", ["POST"]],
  ["/notifications", ["GET"]],
  ["/notifications/unread-count", ["GET"]],
  ["/notifications/read", ["POST"]],
  ["/notifications/read-all", ["POST"]],
  ["/notifications/preferences", ["GET", "PATCH"]],
  ["/notifications/push-subscriptions", ["POST"]],
  ["/notifications/push-subscriptions/remove", ["POST"]],
  ["/social/friends/search", ["POST"]],
  ["/social/friends", ["GET"]],
  ["/social/friends/requests/incoming", ["GET"]],
  ["/social/friends/requests/outgoing", ["GET"]],
  ["/social/friends/requests", ["POST"]],
  ["/social/friends/requests/respond", ["POST"]],
  ["/social/friends/profile", ["POST"]],
  ["/social/achievements", ["GET"]],
 ]);


// Auth routes are isolated in the Auth Cloud Function. The App API receives
// only its own allowlist and never exposes password/account endpoints.
export const AUTH_ROUTE_ALLOWLIST = Object.freeze([
  "/auth/register",
  "/auth/login",
  "/auth/refresh",
  "/auth/logout",
  "/auth/csrf",
  "/auth/change-password",
  "/auth/change-temporary-password",
  "/auth/admin/reset-password",
  "/auth/password-reset-requests",
  "/auth/password-reset/complete",
  "/auth/admin/password-reset-link",
  "/auth/admin/update-participant-email",
  "/auth/admin/password-reset-requests",
  "/auth/update-nickname",
  "/auth/admin/update-participant-nickname",
]);

// Avatar upload remains deferred until the dedicated Object Storage Function is deployed.
// Avatar upload is proxied to a private Avatar Function after the App API validates the user session and CSRF token.
const DEFERRED_APP_ROUTES = new Set([]);

export const APP_ROUTE_ALLOWLIST = Object.freeze(
  [...ROUTE_METHODS.keys()].filter(path =>
    !AUTH_ROUTE_ALLOWLIST.includes(path) && !DEFERRED_APP_ROUTES.has(path)
  )
);

function httpError(message, statusCode) {
  return Object.assign(new Error(message), { statusCode });
}

function getMethod(event) {
  return String(event?.httpMethod ?? event?.requestContext?.http?.method ?? "GET").toUpperCase();
}

function getPath(event) {
  const raw = event?.path ?? event?.rawPath ?? event?.requestContext?.http?.path ?? "/";
  const path = String(raw).split("?")[0].replace(/\/+$/, "") || "/";
  if (path.startsWith("/api/v1/")) return path.slice(7);
  return path.startsWith("/api/") ? path.slice(4) : path;
}

function getHeader(headers, name) {
  const target = name.toLowerCase();
  for (const [key, value] of Object.entries(headers ?? {})) {
    if (key.toLowerCase() === target) return String(value);
  }
  return "";
}

function parseBody(event) {
  const contentType = getHeader(event?.headers, "content-type").split(";")[0].trim().toLowerCase();
  if (contentType !== "application/json") {
    throw httpError("Для запроса требуется Content-Type: application/json.", 415);
  }
  if (!event?.body) return {};
  let raw = event.body;
  if (event.isBase64Encoded) raw = Buffer.from(String(raw), "base64").toString("utf8");
  if (typeof raw !== "string") throw httpError("Некорректное тело запроса.", 400);
  if (Buffer.byteLength(raw, "utf8") > MAX_BODY_BYTES) {
    throw httpError("Слишком большой запрос.", 413);
  }
  try {
    const parsed = JSON.parse(raw);
    if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) {
      throw new Error("Expected object");
    }
    return parsed;
  } catch {
    throw httpError("Некорректный JSON.", 400);
  }
}

function response(statusCode, payload, origin = "", allowedOrigins = [], cookies = []) {
  const headers = {
    "content-type": "application/json; charset=utf-8",
    "cache-control": "no-store",
    "x-content-type-options": "nosniff",
    "x-frame-options": "DENY",
    "referrer-policy": "no-referrer",
    "permissions-policy": "camera=(), microphone=(), geolocation=()",
    "content-security-policy": "default-src 'none'; base-uri 'none'; frame-ancestors 'none'",
    "strict-transport-security": "max-age=31536000",
    "vary": "Origin",
  };
  if (origin && allowedOrigins.includes(origin)) {
    headers["access-control-allow-origin"] = origin;
    headers["access-control-allow-credentials"] = "true";
    headers["access-control-allow-methods"] = "GET, POST, PATCH, OPTIONS";
    headers["access-control-allow-headers"] = "Content-Type, X-CSRF-Token, Authorization, X-Gorizont-Refresh-Token";
    headers["access-control-max-age"] = "600";
  }
  const result = { statusCode, headers, body: JSON.stringify(payload) };
  if (cookies.length) result.multiValueHeaders = { "Set-Cookie": cookies };
  return result;
}

function publicError(error) {
  const status = Number(error?.statusCode);
  const domainStatus = new Map([
    ["INVALID_GAME_RESULT", 400], ["INVALID_GAME_ITEMS", 400],
    ["INVALID_HINT_REQUEST", 400], ["INVALID_ACHIEVEMENT_EVENT", 400],
    ["INVALID_IDEMPOTENCY_KEY", 400], ["GAME_NOT_ACTIVE", 409],
    ["PARTICIPANT_NOT_ACTIVE", 403], ["SITE_CLOSED", 403],
    ["WINTER_TEST_ACCESS_REQUIRED", 403], ["FORBIDDEN", 403],
    ["INSUFFICIENT_FUNDS", 409],
    ["INVALID_ACCESS_ROLE", 400], ["INVALID_ACCESS_MODE", 400],
    ["ADMIN_ROLE_PROTECTED", 409], ["PARTICIPANT_NOT_FOUND", 404],
  ]).get(error?.code);
  const safeStatus = status >= 400 && status < 500 ? status : domainStatus;
  if (safeStatus >= 400 && safeStatus < 500) {
    return { statusCode: safeStatus, message: error.message, retryAfter: error.retryAfter };
  }
  // Do not expose database errors, stack traces, SQL, credentials, or tokens.
  return { statusCode: 500, message: "Внутренняя ошибка сервера." };
}

function requireOrigin(origin, allowedOrigins) {
  if (!origin || origin === "null" || !allowedOrigins.includes(origin)) {
    throw httpError("Origin is not allowed.", 403);
  }
}

function requireCsrfSecret(secret) {
  if (typeof secret !== "string" || Buffer.byteLength(secret, "utf8") < 32) {
    throw httpError("Сервис авторизации временно недоступен.", 503);
  }
}

async function activeIdentityForRefreshToken(token, repository, now = new Date()) {
  if (typeof token !== "string") throw httpError("Требуется авторизация.", 401);
  const session = await repository.findSessionByTokenHash(hashOpaqueToken(token));
  if (!session || session.token_type !== "refresh" || session.revoked_at ||
      new Date(session.expires_at).getTime() <= now.getTime()) {
    throw httpError("Сессия недействительна или истекла.", 401);
  }
  const [participant, staff] = await Promise.all([
    repository.findParticipantById(session.user_id),
    repository.findStaffProfileById(session.user_id),
  ]);
  if (participant?.status !== "active" && staff?.is_active !== true) {
    throw httpError("Сессия недействительна или истекла.", 401);
  }
  return { user_id: session.user_id, session_id: session.session_id };
}

function addTestBearerSessionCookies(event) {
  const headers = event?.headers ?? {};
  const authorization = getHeader(headers, "authorization");
  const refreshHeader = getHeader(headers, "x-gorizont-refresh-token");
  const accessMatch = typeof authorization === "string"
    ? authorization.match(/^Bearer\s+([A-Za-z0-9_-]{20,200})$/i)
    : null;
  const refreshToken = typeof refreshHeader === "string" &&
    /^[A-Za-z0-9_-]{20,200}$/.test(refreshHeader) ? refreshHeader : null;
  const accessToken = accessMatch?.[1] ?? null;
  if (!accessToken && !refreshToken) return event;

  const cookieHeader = getHeader(headers, "cookie");
  const existingCookies = Array.isArray(event?.cookies)
    ? [...event.cookies]
    : typeof cookieHeader === "string" && cookieHeader
      ? cookieHeader.split(";").map(value => value.trim()).filter(Boolean)
      : [];
  // In the isolated test stack, the explicitly supplied bearer session must
  // override stale cookies left by an earlier login or failed token rotation.
  const cookies = existingCookies.filter(value => {
    const separator = typeof value === "string" ? value.indexOf("=") : -1;
    const name = separator > 0 ? value.slice(0, separator).trim() : "";
    if (accessToken && name === ACCESS_COOKIE_NAME) return false;
    if (refreshToken && name === REFRESH_COOKIE_NAME) return false;
    return true;
  });
  if (accessToken) cookies.push(ACCESS_COOKIE_NAME + "=" + accessToken);
  if (refreshToken) cookies.push(REFRESH_COOKIE_NAME + "=" + refreshToken);
  return { ...event, cookies };
}

async function cookieIdentity(event, repository, { allowRefresh = false } = {}) {
  const cookies = readAuthCookies(event);
  if (cookies.accessToken) {
    try {
      return await validateAccessToken(cookies.accessToken, repository);
    } catch (error) {
      if (!allowRefresh || !cookies.refreshToken) throw error;
    }
  }
  if (allowRefresh && cookies.refreshToken) {
    return activeIdentityForRefreshToken(cookies.refreshToken, repository);
  }
  throw httpError("Требуется авторизация.", 401);
}

// Active refresh-cookie fallback is safe here because the CSRF token is bound to the resolved session.
async function verifyRequestCsrf(event, repository, secret, { allowRefresh = true } = {}) {
  requireCsrfSecret(secret);
  const identity = await cookieIdentity(event, repository, { allowRefresh });
  const supplied = getHeader(event?.headers, "x-csrf-token");
  if (!verifyCsrfToken(identity.session_id, supplied, secret)) {
    throw httpError("Проверка CSRF не пройдена.", 403);
  }
  return identity;
}

function sessionCookies(accessToken, refreshToken) {
  return [
    serializeAuthCookie(ACCESS_COOKIE_NAME, accessToken, authConstants.accessTtlSeconds),
    serializeAuthCookie(REFRESH_COOKIE_NAME, refreshToken, authConstants.refreshTtlSeconds),
  ];
}

export function createAuthHttpHandler(repository, options = {}) {
  if (!repository) throw new TypeError("An auth repository is required");
  const allowedOrigins = Array.isArray(options.allowedOrigins)
    ? options.allowedOrigins.filter(value => typeof value === "string" && value.length > 0)
    : [];
  const csrfSecret = options.csrfSecret;
  const rateLimiter = options.rateLimitSecret
    ? createRateLimiter(repository, options.rateLimitSecret)
    : null;
  const economyRepository = options.economyRepository ?? null;
  const supportRepository = options.supportRepository ?? null;
  const notificationsRepository = options.notificationsRepository ?? null;
  const socialRepository = options.socialRepository ?? null;
  const allowedRoutes = options.allowedRoutes == null
    ? null
    : new Set(options.allowedRoutes);

  return async function authHttpHandler(event, context) {
    if (options.allowBearerTestSessions === true) event = addTestBearerSessionCookies(event);
    const origin = getHeader(event?.headers, "origin");
    const method = getMethod(event);
    if (method === "OPTIONS") {
      const preflightPath = getPath(event);
      if (allowedRoutes && !allowedRoutes.has(preflightPath)) {
        return response(404, { error: "Маршрут не найден." });
      }
      if (!origin || !allowedOrigins.includes(origin)) {
        return response(403, { error: "Origin is not allowed." });
      }
      const preflight = response(204, {}, origin, allowedOrigins);
      preflight.body = "";
      return preflight;
    }

    try {
      requireOrigin(origin, allowedOrigins);
      requireCsrfSecret(csrfSecret);
      const path = getPath(event);
      if (allowedRoutes && !allowedRoutes.has(path)) {
        return response(404, { error: "Маршрут не найден." }, origin, allowedOrigins);
      }
      const supportedMethods = ROUTE_METHODS.get(path);
      if (!supportedMethods) return response(404, { error: "Маршрут не найден." }, origin, allowedOrigins);
      if (!supportedMethods.includes(method)) {
        const result = response(405, { error: "Метод не поддерживается для этого маршрута." }, origin, allowedOrigins);
        result.headers.allow = supportedMethods.join(", ");
        return result;
      }

      const contentType = getHeader(event?.headers, "content-type").split(";")[0].trim().toLowerCase();
      const hasBody = ["POST", "PATCH", "PUT"].includes(method);
      if (hasBody && path !== "/profile/me/avatar" && contentType !== "application/json") {
        throw httpError("Требуется JSON-тело запроса.", 415);
      }
      const body = hasBody && contentType === "application/json" ? parseBody(event) : {};
      const enforceRateLimit = async (policy, identity = {}) => {
        if (!rateLimiter) throw httpError("Сервис авторизации временно недоступен.", 503);
        await rateLimiter.consume(policy, { ...identity, ip: trustedClientIp(event) });
      };

      if (path === "/auth/register") {
        await enforceRateLimit("register");
        return response(201, await registerParticipant(body, repository), origin, allowedOrigins);
      }
      if (path === "/auth/login") {
        await enforceRateLimit("login", { username: body.username });
        const result = await loginWithLegacyBcrypt(body, repository);
        // Temporary-password accounts must change their password before a session is issued.
        if (!result.session) return response(200, result, origin, allowedOrigins);
        // loginWithLegacyBcrypt has just persisted this newly generated
        // token pair successfully. Use its internal session ID directly for
        // the CSRF token instead of issuing an immediate redundant YDB read.
        const csrfToken = createCsrfToken(result.session.session_id, csrfSecret);
        const loginPayload = {
          success: true,
          message: result.message,
          participant: result.participant,
          staff: result.staff,
          expires_in: result.session.expires_in,
          csrf_token: csrfToken,
        };
        // Only the isolated Yandex test stack enables this non-cookie transport.
        // Production keeps opaque session tokens in HttpOnly cookies.
        if (options.allowBearerTestSessions === true) {
          loginPayload.test_session = {
            access_token: result.session.access_token,
            refresh_token: result.session.refresh_token,
          };
        }
        return response(200, loginPayload, origin, allowedOrigins, sessionCookies(
          result.session.access_token, result.session.refresh_token,
        ));
      }
      if (path === "/auth/refresh") {
        await enforceRateLimit("refresh");
        const cookies = readAuthCookies(event);
        if (!cookies.refreshToken) throw httpError("Требуется refresh-сессия.", 401);
        const csrfIdentity = await verifyRequestCsrf(event, repository, csrfSecret, { allowRefresh: true });
        const refreshIdentity = await activeIdentityForRefreshToken(cookies.refreshToken, repository);
        if (csrfIdentity.session_id !== refreshIdentity.session_id) {
          throw httpError("Сессия недействительна или истекла.", 401);
        }
        const rotated = await refreshSession(cookies.refreshToken, repository);
        const nextIdentity = await validateAccessToken(rotated.access_token, repository);
        const csrfToken = createCsrfToken(nextIdentity.session_id, csrfSecret);
        const refreshPayload = {
          success: true, expires_in: rotated.expires_in, csrf_token: csrfToken,
        };
        if (options.allowBearerTestSessions === true) {
          refreshPayload.test_session = {
            access_token: rotated.access_token,
            refresh_token: rotated.refresh_token,
          };
        }
        return response(200, refreshPayload, origin, allowedOrigins,
          sessionCookies(rotated.access_token, rotated.refresh_token));
      }
      if (path === "/auth/logout") {
        const cookies = readAuthCookies(event);
        const identity = await verifyRequestCsrf(event, repository, csrfSecret, { allowRefresh: true });
        if (cookies.refreshToken) {
          const refreshIdentity = await activeIdentityForRefreshToken(cookies.refreshToken, repository);
          if (identity.session_id !== refreshIdentity.session_id) {
            throw httpError("Сессия недействительна или истекла.", 401);
          }
        }
        await repository.revokeSessionFamily(identity.session_id, new Date().toISOString());
        return response(200, { success: true }, origin, allowedOrigins, clearAuthCookies());
      }
      if (path === "/auth/me") {
        const identity = await cookieIdentity(event, repository);
        const profile = await repository.getAuthenticatedProfile(identity.user_id);
        if (!profile) throw httpError("Сессия недействительна или истекла.", 401);
        return response(200, { success: true, user: profile }, origin, allowedOrigins);
      }
      if (path === "/profile/me") {
        const identity = await cookieIdentity(event, repository);
        const profile = await repository.getOwnProfile(identity.user_id);
        if (!profile) throw httpError("Профиль не найден или недоступен.", 404);
        return response(200, { success: true, profile }, origin, allowedOrigins);
      }
      if (path === "/profile/me/avatar") {
        const identity = await verifyRequestCsrf(event, repository, csrfSecret);
        if (typeof options.avatarUploader !== "function") {
          throw httpError("Сервис аватаров временно недоступен.", 503);
        }
        const uploaded = await options.avatarUploader({
          event, context, userId: identity.user_id,
        });
        const profile = await repository.updateOwnAvatarUrl(identity.user_id, uploaded.avatar_url);
        if (!profile) throw httpError("Профиль не найден или недоступен.", 404);
        // The avatar uses a stable per-user object key. PUT replaces the object
        // in place, so this handler never needs Object Storage DELETE permission.
        return response(200, { success: true, profile }, origin, allowedOrigins);
      }
      if (path === "/profile/me/avatar-config") {
        const identity = await verifyRequestCsrf(event, repository, csrfSecret);
        const patch = buildOwnProfilePatch(body);
        const profile = await repository.updateOwnAvatarConfig(identity.user_id, patch.avatar_config);
        if (!profile) throw httpError("Профиль не найден или недоступен.", 404);
        return response(200, { success: true, profile }, origin, allowedOrigins);
      }
      if (path === "/auth/csrf") {
        const identity = await cookieIdentity(event, repository, { allowRefresh: true });
        return response(200, {
          success: true, csrf_token: createCsrfToken(identity.session_id, csrfSecret),
        }, origin, allowedOrigins);
      }
      if (path === "/auth/update-nickname") {
        const identity = await verifyRequestCsrf(event, repository, csrfSecret);
        await enforceRateLimit("socialWrite", { userId: identity.user_id });
        const result = await repository.updateOwnNickname(body, identity.user_id);
        return response(200, result, origin, allowedOrigins);
      }
      if (path === "/auth/admin/update-participant-nickname") {
        const identity = await verifyRequestCsrf(event, repository, csrfSecret);
        await enforceRateLimit("adminWrite", { userId: identity.user_id });
        return response(200, await repository.adminUpdateParticipantNickname(
          body, identity.user_id,
        ), origin, allowedOrigins);
      }
      if (path === "/auth/change-password") {
        const identity = await verifyRequestCsrf(event, repository, csrfSecret);
        await enforceRateLimit("changePassword", { userId: identity.user_id });
        const result = await changeParticipantPassword(body, repository, identity.user_id);
        return response(200, result, origin, allowedOrigins, clearAuthCookies());
      }
      if (path === "/auth/change-temporary-password") {
        await enforceRateLimit("temporaryPassword", { username: body.username });
        return response(200, await changeTemporaryPassword(body, repository), origin, allowedOrigins);
      }
      if (path === "/auth/password-reset-requests") {
        await enforceRateLimit("passwordResetRequest", { username: body.username });
        return response(200, await requestParticipantPasswordReset(body, repository), origin, allowedOrigins);
      }
      if (path === "/auth/password-reset/complete") {
        await enforceRateLimit("passwordResetRequest");
        return response(200, await completeParticipantPasswordReset(body, repository), origin, allowedOrigins);
      }
      if (path === "/auth/admin/password-reset-link") {
        const identity = await verifyRequestCsrf(event, repository, csrfSecret);
        await enforceRateLimit("adminReset", { userId: identity.user_id });
        return response(200, await createParticipantPasswordResetLink(body, repository, identity.user_id), origin, allowedOrigins);
      }
      if (path === "/auth/admin/update-participant-email") {
        const identity = await verifyRequestCsrf(event, repository, csrfSecret);
        await enforceRateLimit("adminReset", { userId: identity.user_id });
        return response(200, await adminUpdateParticipantEmail(body, repository, identity.user_id), origin, allowedOrigins);
      }
      if (path === "/auth/admin/password-reset-requests" && method === "GET") {
        const identity = await cookieIdentity(event, repository);
        await enforceRateLimit("adminWrite", { userId: identity.user_id });
        return response(200, await listParticipantPasswordResetRequests(repository, identity.user_id), origin, allowedOrigins);
      }
      if (path === "/auth/admin/password-reset-requests" && method === "POST") {
        const identity = await verifyRequestCsrf(event, repository, csrfSecret);
        await enforceRateLimit("adminReset", { userId: identity.user_id });
        return response(200, await processParticipantPasswordResetRequest(
          body, repository, identity.user_id,
        ), origin, allowedOrigins);
      }
      if (path === "/auth/admin/reset-password") {
        const identity = await verifyRequestCsrf(event, repository, csrfSecret);
        await enforceRateLimit("adminReset", { userId: identity.user_id });
        return response(200, await adminResetParticipantPassword(body, repository, identity.user_id), origin, allowedOrigins);
      }

      if (path === "/notifications" || path.startsWith("/notifications/")) {
        if (!notificationsRepository) throw httpError("Сервис уведомлений временно недоступен.", 503);
        const isWrite = method === "POST" || method === "PATCH";
        // Social actions may arrive with an expired access cookie while the
        // refresh cookie is still valid. Resolve the active session through
        // refresh here, matching /auth/csrf, then verify the session-bound CSRF.
        const identity = isWrite
          ? await verifyRequestCsrf(event, repository, csrfSecret, { allowRefresh: true })
          : await cookieIdentity(event, repository);
        const principal = { userId: identity.user_id };
        if (path === "/notifications" && method === "GET") {
          await enforceRateLimit("notificationsRead", { userId: identity.user_id });
          return response(200, await notificationsRepository.listOwnNotifications({}, principal), origin, allowedOrigins);
        }
        if (path === "/notifications/unread-count" && method === "GET") {
          await enforceRateLimit("notificationsRead", { userId: identity.user_id });
          return response(200, await notificationsRepository.unreadCount({}, principal), origin, allowedOrigins);
        }
        if (path === "/notifications/read" && method === "POST") {
          await enforceRateLimit("notificationsWrite", { userId: identity.user_id });
          return response(200, await notificationsRepository.markNotificationRead(body, principal), origin, allowedOrigins);
        }
        if (path === "/notifications/read-all" && method === "POST") {
          await enforceRateLimit("notificationsWrite", { userId: identity.user_id });
          return response(200, await notificationsRepository.markAllNotificationsRead({}, principal), origin, allowedOrigins);
        }
        if (path === "/notifications/preferences" && method === "GET") {
          await enforceRateLimit("notificationsRead", { userId: identity.user_id });
          return response(200, await notificationsRepository.getPreferences({}, principal), origin, allowedOrigins);
        }
        if (path === "/notifications/preferences" && method === "PATCH") {
          await enforceRateLimit("notificationsWrite", { userId: identity.user_id });
          return response(200, await notificationsRepository.updatePreference(body, principal), origin, allowedOrigins);
        }
        if (path === "/notifications/push-subscriptions" && method === "POST") {
          await enforceRateLimit("notificationsWrite", { userId: identity.user_id });
          return response(201, await notificationsRepository.savePushSubscription(body, principal), origin, allowedOrigins);
        }
        if (path === "/notifications/push-subscriptions/remove" && method === "POST") {
          await enforceRateLimit("notificationsWrite", { userId: identity.user_id });
          return response(200, await notificationsRepository.removePushSubscription(body, principal), origin, allowedOrigins);
        }
      }

      if (path.startsWith("/social/")) {
        if (!socialRepository) throw httpError("Сервис друзей временно недоступен.", 503);
        const isWrite = method === "POST";
        const identity = isWrite
          ? await verifyRequestCsrf(event, repository, csrfSecret, { allowRefresh: true })
          : await cookieIdentity(event, repository);
        const principal = { userId: identity.user_id };
        if (path === "/social/friends/search" && method === "POST") {
          await enforceRateLimit("socialRead", { userId: identity.user_id });
          return response(200, await socialRepository.searchFriends(body, principal), origin, allowedOrigins);
        }
        if (path === "/social/friends" && method === "GET") {
          await enforceRateLimit("socialRead", { userId: identity.user_id });
          return response(200, await socialRepository.listFriends({}, principal), origin, allowedOrigins);
        }
        if (path === "/social/friends/requests/incoming" && method === "GET") {
          await enforceRateLimit("socialRead", { userId: identity.user_id });
          return response(200, await socialRepository.listFriendRequests({ direction: "incoming" }, principal), origin, allowedOrigins);
        }
        if (path === "/social/friends/requests/outgoing" && method === "GET") {
          await enforceRateLimit("socialRead", { userId: identity.user_id });
          return response(200, await socialRepository.listFriendRequests({ direction: "outgoing" }, principal), origin, allowedOrigins);
        }
        if (path === "/social/friends/requests" && method === "POST") {
          await enforceRateLimit("socialWrite", { userId: identity.user_id });
          return response(201, await socialRepository.sendFriendRequest(body, principal), origin, allowedOrigins);
        }
        if (path === "/social/friends/requests/respond" && method === "POST") {
          await enforceRateLimit("socialWrite", { userId: identity.user_id });
          return response(200, await socialRepository.respondFriendRequest(body, principal), origin, allowedOrigins);
        }
        if (path === "/social/friends/profile" && method === "POST") {
          await enforceRateLimit("socialRead", { userId: identity.user_id });
          return response(200, await socialRepository.getFriendProgress(body, principal), origin, allowedOrigins);
        }
        if (path === "/social/achievements" && method === "GET") {
          await enforceRateLimit("socialRead", { userId: identity.user_id });
          return response(200, await socialRepository.getOwnAchievements({}, principal), origin, allowedOrigins);
        }
      }

      if (path.startsWith("/support/")) {
        if (!supportRepository) throw httpError("Сервис обращений временно недоступен.", 503);
        const identity = method === "POST" || method === "PATCH"
          ? await verifyRequestCsrf(event, repository, csrfSecret)
          : await cookieIdentity(event, repository);
        const principal = { userId: identity.user_id };
        if (path === "/support/requests" && method === "GET") {
          await enforceRateLimit("supportRead", { userId: identity.user_id });
          return response(200, await supportRepository.listOwnRequests({}, principal), origin, allowedOrigins);
        }
        if (path === "/support/requests" && method === "POST") {
          await enforceRateLimit("supportSubmit", { userId: identity.user_id });
          return response(201, await supportRepository.submitRequest(body, principal), origin, allowedOrigins);
        }
        if (path === "/support/admin/requests" && method === "GET") {
          await enforceRateLimit("adminWrite", { userId: identity.user_id });
          return response(200, await supportRepository.listAdminRequests({}, principal), origin, allowedOrigins);
        }
        if (path === "/support/admin/requests" && method === "PATCH") {
          await enforceRateLimit("adminWrite", { userId: identity.user_id });
          return response(200, await supportRepository.updateRequest(body, principal), origin, allowedOrigins);
        }
        if (path === "/support/admin/replies" && method === "POST") {
          await enforceRateLimit("adminWrite", { userId: identity.user_id });
          return response(201, await supportRepository.replyToRequest(body, principal), origin, allowedOrigins);
        }
      }

      if (path === "/site/access") {
        if (!economyRepository) throw httpError("Сервис проверки доступа временно недоступен.", 503);
        return response(200, await economyRepository.getPublicSiteAccessMode(), origin, allowedOrigins);
      }
      if (path === "/site/appearance") {
        if (!economyRepository) throw httpError("Сервис оформления временно недоступен.", 503);
        return response(200, await economyRepository.getPublicSeasonalTheme(), origin, allowedOrigins);
      }
      if (path === "/site/appearance/admin") {
        if (!economyRepository) throw httpError("Административный сервис временно недоступен.", 503);
        const identity = method === "POST" ? await verifyRequestCsrf(event, repository, csrfSecret) : await cookieIdentity(event, repository);
        await enforceRateLimit("adminWrite", { userId: identity.user_id });
        if (method === "GET") return response(200, await economyRepository.getSeasonalTheme({ userId: identity.user_id }), origin, allowedOrigins);
        if (typeof body.season !== "string") throw httpError("Не указан сезон оформления.", 400);
        return response(200, await economyRepository.setSeasonalTheme({ season: body.season }, { userId: identity.user_id }), origin, allowedOrigins);
      }
      if (path === "/admin/participants") {
        if (!economyRepository) throw httpError("Административный сервис временно недоступен.", 503);
        const identity = await cookieIdentity(event, repository);
        await enforceRateLimit("adminWrite", { userId: identity.user_id });
        return response(200, await economyRepository.listAdminParticipants({}, { userId: identity.user_id }), origin, allowedOrigins);
      }
      if (path === "/admin/participants/role") {
        if (!economyRepository) throw httpError("Административный сервис временно недоступен.", 503);
        const identity = await verifyRequestCsrf(event, repository, csrfSecret);
        await enforceRateLimit("adminWrite", { userId: identity.user_id });
        if (typeof body.participant_id !== "string" || typeof body.access_role !== "string") {
          throw httpError("Некорректные данные роли участника.", 400);
        }
        return response(200, await economyRepository.updateParticipantAccessRole({
          participantId: body.participant_id, accessRole: body.access_role,
        }, { userId: identity.user_id }), origin, allowedOrigins);
      }
      if (path === "/site/access/admin") {
        if (!economyRepository) throw httpError("Административный сервис временно недоступен.", 503);
        const identity = method === "POST"
          ? await verifyRequestCsrf(event, repository, csrfSecret)
          : await cookieIdentity(event, repository);
        await enforceRateLimit("adminWrite", { userId: identity.user_id });
        if (method === "GET") {
          return response(200, await economyRepository.getSiteAccessMode({ userId: identity.user_id }), origin, allowedOrigins);
        }
        if (typeof body.mode !== "string") throw httpError("Не указан режим доступа.", 400);
        return response(200, await economyRepository.setSiteAccessMode({ mode: body.mode }, { userId: identity.user_id }), origin, allowedOrigins);
      }

      if (path === "/economy/stereograms/progress" && method === "GET") {
        if (!economyRepository) throw httpError("Экономический сервис временно недоступен.", 503);
        const identity = await cookieIdentity(event, repository);
        await enforceRateLimit("economyRead", { userId: identity.user_id });
        return response(200, await economyRepository.stereogramProgress({}, { userId: identity.user_id }), origin, allowedOrigins);
      }
      if (path === "/economy/me/transactions" && method === "GET") {
        if (!economyRepository) throw httpError("Экономический сервис временно недоступен.", 503);
        const identity = await cookieIdentity(event, repository);
        await enforceRateLimit("economyRead", { userId: identity.user_id });
        return response(200, await economyRepository.listOwnTransactions({}, { userId: identity.user_id }), origin, allowedOrigins);
      }
      if (path.startsWith("/economy/")) {
        if (!economyRepository) throw httpError("Экономический сервис временно недоступен.", 503);
        const identity = await verifyRequestCsrf(event, repository, csrfSecret);
        const principal = { userId: identity.user_id };
        const rateIdentity = { userId: identity.user_id };
        if (path === "/economy/stereograms/answer") {
          await enforceRateLimit("economyWrite", rateIdentity);
          if (!Number.isInteger(body.image_number) || typeof body.answer !== "string") {
            throw httpError("Некорректный ответ на стереокартинку.", 400);
          }
          return response(200, await economyRepository.submitStereogramAnswer({
            image_number: body.image_number, answer: body.answer,
          }, principal), origin, allowedOrigins);
        }

      if (path === "/economy/daily-game") {
          await enforceRateLimit("economyWrite", rateIdentity);
          if (typeof body.game_slug !== "string" || !Number.isInteger(body.score) ||
              typeof body.idempotency_key !== "string") throw httpError("Некорректные данные результата игры.", 400);
          return response(200, await economyRepository.awardDailyGame({
            gameSlug: body.game_slug, score: body.score, itemIds: body.item_ids, idempotencyKey: body.idempotency_key,
          }, principal), origin, allowedOrigins);
        }
        if (path === "/economy/hint") {
          await enforceRateLimit("economyWrite", rateIdentity);
          if (typeof body.game_slug !== "string" || typeof body.attempt_id !== "string" ||
              !Number.isInteger(body.hint_number) || typeof body.idempotency_key !== "string") {
            throw httpError("Некорректные данные подсказки.", 400);
          }
          return response(200, await economyRepository.useGameHint({
            gameSlug: body.game_slug, attemptId: body.attempt_id,
            hintNumber: body.hint_number, idempotencyKey: body.idempotency_key,
          }, principal), origin, allowedOrigins);
        }
        if (path === "/economy/achievement") {
          await enforceRateLimit("economyWrite", rateIdentity);
          if (typeof body.event !== "string" || typeof body.event_key !== "string") {
            throw httpError("Некорректные данные достижения.", 400);
          }
          return response(200, await economyRepository.recordAchievementEvent({
            event: body.event, eventKey: body.event_key,
          }, principal), origin, allowedOrigins);
        }
        if (path === "/economy/achievement/rewards/process") {
          await enforceRateLimit("economyWrite", rateIdentity);
          return response(200, await economyRepository.processPendingAchievementRewards({}, principal), origin, allowedOrigins);
        }
        if (path === "/economy/admin/penalty") {
          await enforceRateLimit("adminWrite", rateIdentity);
          if (typeof body.participant_id !== "string" || !Number.isInteger(body.amount) ||
              typeof body.idempotency_key !== "string") throw httpError("Некорректные данные списания.", 400);
          return response(200, await economyRepository.deductRegularPoints({
            participantId: body.participant_id, amount: body.amount,
            description: typeof body.description === "string" ? body.description : undefined,
            idempotencyKey: body.idempotency_key,
          }, principal), origin, allowedOrigins);
        }
        if (path === "/economy/admin/award") {
          await enforceRateLimit("adminWrite", rateIdentity);
          if (typeof body.participant_id !== "string" || !Number.isInteger(body.amount) ||
              typeof body.reason !== "string" || typeof body.idempotency_key !== "string") {
            throw httpError("Некорректные данные начисления.", 400);
          }
          return response(200, await economyRepository.awardAdminPoints({
            participantId: body.participant_id, amount: body.amount,
            reason: body.reason, idempotencyKey: body.idempotency_key,
          }, principal), origin, allowedOrigins);
        }
        if (path === "/economy/admin/transactions") {
          await enforceRateLimit("adminWrite", rateIdentity);
          if (typeof body.participant_id !== "string") throw httpError("Некорректный участник.", 400);
          return response(200, await economyRepository.listParticipantTransactions({
            participantId: body.participant_id,
          }, principal), origin, allowedOrigins);
        }
      }

      return response(404, { error: "Маршрут не найден." }, origin, allowedOrigins);
    } catch (error) {
      const safe = publicError(error);
      const result = response(safe.statusCode, { error: safe.message }, origin, allowedOrigins);
      if (safe.retryAfter) result.headers["retry-after"] = String(safe.retryAfter);
      return result;
    }
  };
}
