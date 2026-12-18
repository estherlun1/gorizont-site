import {
  adminResetParticipantPassword,
  changeParticipantPassword,
  changeTemporaryPassword,
  loginWithLegacyBcrypt,
  registerParticipant,
} from "./auth-core.js";
import { createRateLimiter, trustedClientIp } from "./rate-limit-core.js";
import {
  logoutWithAccessToken,
  refreshSession,
  validateAccessToken,
} from "./session-core.js";

const MAX_BODY_BYTES = 16 * 1024;
const ROUTE_METHODS = new Map([
  ["/auth/register", ["POST"]],
  ["/auth/login", ["POST"]],
  ["/auth/refresh", ["POST"]],
  ["/auth/logout", ["POST"]],
  ["/auth/me", ["GET"]],
  ["/auth/change-password", ["POST"]],
  ["/auth/change-temporary-password", ["POST"]],
  ["/auth/admin/reset-password", ["POST"]],
]);

function httpError(message, statusCode) {
  return Object.assign(new Error(message), { statusCode });
}

function getMethod(event) {
  return String(event?.httpMethod ?? event?.requestContext?.http?.method ?? "GET").toUpperCase();
}

function getPath(event) {
  const raw = event?.path ?? event?.rawPath ?? event?.requestContext?.http?.path ?? "/";
  const path = String(raw).split("?")[0].replace(/\/+$/, "") || "/";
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
  if (!event?.body) return {};
  const contentType = getHeader(event?.headers, "content-type").split(";")[0].trim().toLowerCase();
  if (contentType !== "application/json") {
    throw httpError("Для запроса требуется Content-Type: application/json.", 415);
  }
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

function getBearerToken(event) {
  const value = getHeader(event?.headers, "authorization");
  const match = /^Bearer\s+([A-Za-z0-9_-]{20,200})$/i.exec(value);
  if (!match) throw httpError("Требуется авторизация.", 401);
  return match[1];
}

function response(statusCode, payload, origin = "", allowedOrigins = []) {
  const headers = {
    "content-type": "application/json; charset=utf-8",
    "cache-control": "no-store",
    "x-content-type-options": "nosniff",
    "vary": "Origin",
  };
  if (origin && allowedOrigins.includes(origin)) {
    headers["access-control-allow-origin"] = origin;
    headers["access-control-allow-methods"] = "GET, POST, OPTIONS";
    headers["access-control-allow-headers"] = "Content-Type, Authorization";
    headers["access-control-max-age"] = "600";
  }
  return { statusCode, headers, body: JSON.stringify(payload) };
}

function publicError(error) {
  const status = Number(error?.statusCode);
  if (status >= 400 && status < 500) {
    return { statusCode: status, message: error.message, retryAfter: error.retryAfter };
  }
  // Do not expose database errors, stack traces, SQL, credentials, or tokens.
  return { statusCode: 500, message: "Внутренняя ошибка сервера." };
}

export function createAuthHttpHandler(repository, options = {}) {
  if (!repository) throw new TypeError("An auth repository is required");
  const allowedOrigins = Array.isArray(options.allowedOrigins)
    ? options.allowedOrigins.filter(value => typeof value === "string" && value.length > 0)
    : [];
  const rateLimiter = options.rateLimitSecret
    ? createRateLimiter(repository, options.rateLimitSecret)
    : null;

  return async function authHttpHandler(event) {
    const origin = getHeader(event?.headers, "origin");
    if (origin && !allowedOrigins.includes(origin)) {
      return response(403, { error: "Origin is not allowed." });
    }

    const method = getMethod(event);
    if (method === "OPTIONS") {
      const preflight = response(204, {}, origin, allowedOrigins);
      preflight.body = "";
      return preflight;
    }

    try {
      const path = getPath(event);
      const supportedMethods = ROUTE_METHODS.get(path);
      if (!supportedMethods) return response(404, { error: "Маршрут не найден." }, origin, allowedOrigins);
      if (!supportedMethods.includes(method)) {
        const result = response(405, { error: "Метод не поддерживается для этого маршрута." }, origin, allowedOrigins);
        result.headers.allow = supportedMethods.join(", ");
        return result;
      }

      const body = method === "POST" ? parseBody(event) : {};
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
        return response(200, await loginWithLegacyBcrypt(body, repository), origin, allowedOrigins);
      }
      if (path === "/auth/refresh") {
        await enforceRateLimit("refresh");
        if (typeof body.refresh_token !== "string") throw httpError("Требуется refresh-токен.", 401);
        return response(200, { success: true, session: await refreshSession(body.refresh_token, repository) }, origin, allowedOrigins);
      }
      if (path === "/auth/logout") {
        const token = getBearerToken(event);
        return response(200, await logoutWithAccessToken(token, repository), origin, allowedOrigins);
      }
      if (path === "/auth/me") {
        const token = getBearerToken(event);
        const identity = await validateAccessToken(token, repository);
        const profile = await repository.getAuthenticatedProfile(identity.user_id);
        if (!profile) throw httpError("Сессия недействительна или истекла.", 401);
        return response(200, { success: true, user: profile }, origin, allowedOrigins);
      }
      if (path === "/auth/change-password") {
        const token = getBearerToken(event);
        const identity = await validateAccessToken(token, repository);
        await enforceRateLimit("changePassword", { userId: identity.user_id });
        return response(200, await changeParticipantPassword(body, repository, identity.user_id), origin, allowedOrigins);
      }
      if (path === "/auth/change-temporary-password") {
        await enforceRateLimit("temporaryPassword", { username: body.username });
        return response(200, await changeTemporaryPassword(body, repository), origin, allowedOrigins);
      }
      if (path === "/auth/admin/reset-password") {
        const token = getBearerToken(event);
        const identity = await validateAccessToken(token, repository);
        await enforceRateLimit("adminReset", { userId: identity.user_id });
        return response(200, await adminResetParticipantPassword(body, repository, identity.user_id), origin, allowedOrigins);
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
