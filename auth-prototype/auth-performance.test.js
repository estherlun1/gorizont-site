import test from "node:test";
import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";

const [authCore, handler, repository, rateLimiter] = await Promise.all([
  readFile(new URL("./auth-core.js", import.meta.url), "utf8"),
  readFile(new URL("./http-handler.js", import.meta.url), "utf8"),
  readFile(new URL("./ydb-repository.js", import.meta.url), "utf8"),
  readFile(new URL("./rate-limit-core.js", import.meta.url), "utf8"),
]);

test("successful login retains a trusted server-side session ID", () => {
  assert.match(authCore, /session_id: sessionId/);
  assert.match(authCore, /await repository\.createSessionPair\(/);
});

test("login does not re-read the session it just inserted", () => {
  const start = handler.indexOf('if (path === "/auth/login")');
  const end = handler.indexOf('if (path === "/auth/refresh")', start);
  assert.ok(start >= 0 && end > start);
  const loginRoute = handler.slice(start, end);
  assert.match(loginRoute, /createCsrfToken\(result\.session\.session_id, csrfSecret\)/);
  assert.doesNotMatch(loginRoute, /validateAccessToken\(/);
});

test("access and refresh session rows use one multi-row YDB insert", () => {
  const start = repository.indexOf("async createSessionPair(pair)");
  const end = repository.indexOf("async findSessionByTokenHash(", start);
  assert.ok(start >= 0 && end > start);
  const method = repository.slice(start, end);
  assert.equal((method.match(/INSERT INTO auth_sessions/g) || []).length, 1);
  assert.match(method, /"access"/);
  assert.match(method, /"refresh"/);
  assert.match(method, /VALUES[\s\S]*\),[\s\S]*\(/);
});

test("login rate-limit buckets are consumed concurrently", () => {
  assert.match(rateLimiter, /Promise\.all\(policies\.map\(/);
});
