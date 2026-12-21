import { createHmac, timingSafeEqual } from "node:crypto";

export const ACCESS_COOKIE_NAME = "__Host-gorizont_access";
export const REFRESH_COOKIE_NAME = "__Host-gorizont_refresh";

const COOKIE_NAME_RE = /^[!#$%&'*+.^_`|~0-9A-Za-z-]+$/;
const TOKEN_RE = /^[A-Za-z0-9_-]{20,200}$/;

function invalidCookie() {
  return Object.assign(new Error("Некорректные данные cookie."), { statusCode: 400 });
}

function requireCsrfSecret(secret) {
  if (typeof secret !== "string" || Buffer.byteLength(secret, "utf8") < 32) {
    throw new TypeError("AUTH_CSRF_HMAC_KEY must contain at least 32 bytes");
  }
}

function cookieEntries(event) {
  if (Array.isArray(event?.cookies)) return event.cookies;
  const header = Object.entries(event?.headers ?? {})
    .find(([name]) => name.toLowerCase() === "cookie")?.[1];
  if (typeof header !== "string" || !header) return [];
  return header.split(";");
}

/**
 * Read only the two authentication cookies. API Gateway HTTP API payload v2
 * supplies them as event.cookies; the Cookie-header fallback supports local
 * tests and compatible proxy events. Duplicate auth-cookie names fail closed.
 */
export function readAuthCookies(event) {
  const values = new Map();
  for (const rawEntry of cookieEntries(event)) {
    if (typeof rawEntry !== "string" || rawEntry.length > 4096) throw invalidCookie();
    const entry = rawEntry.trim();
    const separator = entry.indexOf("=");
    if (separator <= 0) throw invalidCookie();
    const name = entry.slice(0, separator).trim();
    const value = entry.slice(separator + 1).trim();
    if (!COOKIE_NAME_RE.test(name) || /[\x00-\x20;\x7f]/.test(value)) throw invalidCookie();
    if (name !== ACCESS_COOKIE_NAME && name !== REFRESH_COOKIE_NAME) continue;
    if (!TOKEN_RE.test(value) || values.has(name)) throw invalidCookie();
    values.set(name, value);
  }
  return {
    accessToken: values.get(ACCESS_COOKIE_NAME) ?? null,
    refreshToken: values.get(REFRESH_COOKIE_NAME) ?? null,
  };
}

export function serializeAuthCookie(name, token, maxAgeSeconds, now = new Date()) {
  if (name !== ACCESS_COOKIE_NAME && name !== REFRESH_COOKIE_NAME) {
    throw new TypeError("Unsupported authentication cookie name");
  }
  if (typeof token !== "string" || !TOKEN_RE.test(token)) {
    throw new TypeError("Invalid opaque session token");
  }
  if (!Number.isInteger(maxAgeSeconds) || maxAgeSeconds <= 0) {
    throw new TypeError("Cookie max-age must be a positive integer");
  }
  const expires = new Date(now.getTime() + maxAgeSeconds * 1000).toUTCString();
  return `${name}=${token}; Max-Age=${maxAgeSeconds}; Expires=${expires}; Path=/; Secure; HttpOnly; SameSite=None`;
}

export function clearAuthCookies() {
  const expired = "Thu, 01 Jan 1970 00:00:00 GMT";
  return [ACCESS_COOKIE_NAME, REFRESH_COOKIE_NAME].map(
    name => `${name}=; Max-Age=0; Expires=${expired}; Path=/; Secure; HttpOnly; SameSite=None`,
  );
}

export function createCsrfToken(sessionId, secret) {
  requireCsrfSecret(secret);
  if (typeof sessionId !== "string" || !sessionId || sessionId.length > 256) {
    throw new TypeError("A valid session id is required");
  }
  return createHmac("sha256", secret).update(sessionId, "utf8").digest("base64url");
}

export function verifyCsrfToken(sessionId, suppliedToken, secret) {
  requireCsrfSecret(secret);
  if (typeof suppliedToken !== "string" || !/^[A-Za-z0-9_-]{43}$/.test(suppliedToken)) return false;
  let expected;
  try {
    expected = createCsrfToken(sessionId, secret);
  } catch {
    return false;
  }
  const actualBytes = Buffer.from(suppliedToken, "base64url");
  const expectedBytes = Buffer.from(expected, "base64url");
  return actualBytes.length === expectedBytes.length && timingSafeEqual(actualBytes, expectedBytes);
}
