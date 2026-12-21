import test from "node:test";
import assert from "node:assert/strict";
import {
  ACCESS_COOKIE_NAME,
  REFRESH_COOKIE_NAME,
  clearAuthCookies,
  createCsrfToken,
  readAuthCookies,
  serializeAuthCookie,
  verifyCsrfToken,
} from "./cookie-session.js";

const ACCESS = "a".repeat(43);
const REFRESH = "r".repeat(64);
const SECRET = "test-only-csrf-hmac-secret-with-at-least-32-bytes";

test("reads API Gateway v2 cookies and ignores unrelated cookies", () => {
  assert.deepEqual(readAuthCookies({
    cookies: [
      `${ACCESS_COOKIE_NAME}=${ACCESS}`,
      "theme=dark",
      `${REFRESH_COOKIE_NAME}=${REFRESH}`,
    ],
  }), { accessToken: ACCESS, refreshToken: REFRESH });
});

test("supports a Cookie header in local and proxy event shapes", () => {
  assert.deepEqual(readAuthCookies({
    headers: { Cookie: `theme=dark; ${ACCESS_COOKIE_NAME}=${ACCESS}` },
  }), { accessToken: ACCESS, refreshToken: null });
});

test("rejects duplicate, malformed and invalid authentication cookies", () => {
  assert.throws(() => readAuthCookies({
    cookies: [`${ACCESS_COOKIE_NAME}=${ACCESS}`, `${ACCESS_COOKIE_NAME}=${ACCESS}`],
  }), { statusCode: 400 });
  assert.throws(() => readAuthCookies({ cookies: ["broken-cookie"] }), { statusCode: 400 });
  assert.throws(() => readAuthCookies({
    cookies: [`${REFRESH_COOKIE_NAME}=not-a-valid-token`],
  }), { statusCode: 400 });
});

test("serializes host-only cookies with Secure, HttpOnly, SameSite and matching TTL", () => {
  const now = new Date("2026-12-18T12:00:00.000Z");
  const cookie = serializeAuthCookie(ACCESS_COOKIE_NAME, ACCESS, 900, now);
  assert.match(cookie, /^__Host-gorizont_access=/);
  assert.match(cookie, /Max-Age=900/);
  assert.match(cookie, /Expires=Fri, 18 Dec 2026 12:15:00 GMT/);
  assert.match(cookie, /Path=\//);
  assert.match(cookie, /Secure/);
  assert.match(cookie, /HttpOnly/);
  assert.match(cookie, /SameSite=None/);
  assert.doesNotMatch(cookie, /Domain=/i);
});

test("clears both host-only authentication cookies with matching attributes", () => {
  const cookies = clearAuthCookies();
  assert.equal(cookies.length, 2);
  assert.ok(cookies.some(value => value.startsWith(`${ACCESS_COOKIE_NAME}=`)));
  assert.ok(cookies.some(value => value.startsWith(`${REFRESH_COOKIE_NAME}=`)));
  for (const cookie of cookies) {
    assert.match(cookie, /Max-Age=0/);
    assert.match(cookie, /Path=\//);
    assert.match(cookie, /Secure/);
    assert.match(cookie, /HttpOnly/);
    assert.match(cookie, /SameSite=None/);
    assert.doesNotMatch(cookie, /Domain=/i);
  }
});

test("creates session-bound CSRF tokens and rejects tampering or another session", () => {
  const token = createCsrfToken("session-123", SECRET);
  assert.equal(verifyCsrfToken("session-123", token, SECRET), true);
  assert.equal(verifyCsrfToken("session-456", token, SECRET), false);
  assert.equal(verifyCsrfToken("session-123", token.slice(0, -1) + "A", SECRET), false);
  assert.equal(verifyCsrfToken("session-123", "not-a-token", SECRET), false);
});

test("requires a separate CSRF secret of at least 32 bytes", () => {
  assert.throws(() => createCsrfToken("session-123", "too-short"), TypeError);
});
