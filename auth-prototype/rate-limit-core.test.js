import test from "node:test";
import assert from "node:assert/strict";
import { createRateLimiter, trustedClientIp } from "./rate-limit-core.js";

const SECRET = "test-only-rate-limit-secret-at-least-32-bytes";

function fakeRepository() {
  const counts = new Map();
  const hashes = [];
  return {
    hashes,
    async consumeRateLimit({ bucket_hash, window_start }) {
      hashes.push(bucket_hash);
      const key = bucket_hash + ":" + window_start.toISOString();
      const count = (counts.get(key) ?? 0) + 1;
      counts.set(key, count);
      return count;
    },
  };
}

test("login limiter counts both normalized username and trusted IP buckets", async () => {
  const repository = fakeRepository();
  const limiter = createRateLimiter(repository, SECRET, () => new Date("2026-12-18T10:00:00.000Z"));
  for (let i = 0; i < 8; i++) {
    await limiter.consume("login", { username: " Kid_One ", ip: "192.0.2.10" });
  }
  await assert.rejects(
    limiter.consume("login", { username: "kid_one", ip: "192.0.2.10" }),
    error => error.statusCode === 429 && error.retryAfter > 0,
  );
  assert.equal(repository.hashes.length, 17);
  assert.ok(repository.hashes.every(value => /^[a-f0-9]{64}$/.test(value)));
});

test("registration limits by IP and starts a new fixed window", async () => {
  const repository = fakeRepository();
  let current = new Date("2026-12-18T10:00:00.000Z");
  const limiter = createRateLimiter(repository, SECRET, () => current);
  for (let i = 0; i < 5; i++) await limiter.consume("register", { ip: "192.0.2.11" });
  await assert.rejects(limiter.consume("register", { ip: "192.0.2.11" }), { statusCode: 429 });
  current = new Date("2026-12-18T11:00:01.000Z");
  await limiter.consume("register", { ip: "192.0.2.11" });
});

test("missing trusted identity fails closed", async () => {
  const repository = fakeRepository();
  const limiter = createRateLimiter(repository, SECRET);
  await assert.rejects(limiter.consume("login", { username: "kid" }), { statusCode: 503 });
});

test("client IP is read only from API Gateway request context", () => {
  assert.equal(trustedClientIp({ headers: { "x-forwarded-for": "203.0.113.1" } }), null);
  assert.equal(trustedClientIp({ requestContext: { identity: { sourceIp: "203.0.113.2" } } }), "203.0.113.2");
  assert.equal(trustedClientIp({ requestContext: { http: { sourceIp: "2001:DB8::1" } } }), "2001:db8::1");
});


test("social read and write actions have separate per-user and per-IP limits", async () => {
  const repository = fakeRepository();
  const limiter = createRateLimiter(repository, SECRET, () => new Date("2026-12-20T10:00:00.000Z"));
  for (let i = 0; i < 60; i++) {
    await limiter.consume("socialRead", { userId: "participant-1", ip: "192.0.2.40" });
  }
  await assert.rejects(
    limiter.consume("socialRead", { userId: "participant-1", ip: "192.0.2.40" }),
    { statusCode: 429 },
  );
  for (let i = 0; i < 20; i++) {
    await limiter.consume("socialWrite", { userId: "participant-2", ip: "192.0.2.41" });
  }
  await assert.rejects(
    limiter.consume("socialWrite", { userId: "participant-2", ip: "192.0.2.41" }),
    { statusCode: 429 },
  );
});


test("password reset requests are limited by normalized username and IP per 24-hour window", async () => {
  const repository = fakeRepository();
  const limiter = createRateLimiter(repository, SECRET, () => new Date("2026-12-21T12:00:00.000Z"));
  for (let i = 0; i < 3; i++) {
    await limiter.consume("passwordResetRequest", {
      username: " Kid_One ", ip: "192.0.2.50",
    });
  }
  await assert.rejects(
    limiter.consume("passwordResetRequest", {
      username: "kid_one", ip: "192.0.2.50",
    }),
    error => error.statusCode === 429 && error.retryAfter > 0,
  );
  assert.equal(repository.hashes.length, 7);
});


test("independent username and IP rate-limit buckets are consumed concurrently", async () => {
  let active = 0;
  let peak = 0;
  const repository = {
    async consumeRateLimit() {
      active += 1;
      peak = Math.max(peak, active);
      await new Promise(resolve => setTimeout(resolve, 15));
      active -= 1;
      return 1;
    },
  };
  const limiter = createRateLimiter(repository, SECRET, () => new Date("2026-12-22T10:00:00Z"));
  await limiter.consume("login", { username: "admin", ip: "192.0.2.60" });
  assert.equal(peak, 2);
});
