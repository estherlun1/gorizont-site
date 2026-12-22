import { createHmac } from "node:crypto";
import { normalizeUsername } from "./auth-core.js";

const MINUTE = 60 * 1000;
const HOUR = 60 * MINUTE;

const POLICIES = Object.freeze({
  login: [
    { key: "username", limit: 8, windowMs: 15 * MINUTE },
    { key: "ip", limit: 40, windowMs: 15 * MINUTE },
  ],
  register: [
    { key: "ip", limit: 5, windowMs: HOUR },
  ],
  temporaryPassword: [
    { key: "username", limit: 5, windowMs: 15 * MINUTE },
    { key: "ip", limit: 20, windowMs: 15 * MINUTE },
  ],
  adminReset: [
    { key: "user", limit: 10, windowMs: HOUR },
    { key: "ip", limit: 30, windowMs: HOUR },
  ],
  passwordResetRequest: [
    { key: "username", limit: 3, windowMs: 24 * HOUR },
    { key: "ip", limit: 20, windowMs: 24 * HOUR },
  ],
  changePassword: [
    { key: "user", limit: 5, windowMs: HOUR },
    { key: "ip", limit: 20, windowMs: HOUR },
  ],
  refresh: [
    { key: "ip", limit: 90, windowMs: 15 * MINUTE },
  ],
  economyWrite: [
    { key: "user", limit: 60, windowMs: MINUTE },
    { key: "ip", limit: 120, windowMs: MINUTE },
  ],
  economyRead: [
    { key: "user", limit: 60, windowMs: MINUTE },
    { key: "ip", limit: 120, windowMs: MINUTE },
  ],
  adminWrite: [
    { key: "user", limit: 30, windowMs: MINUTE },
    { key: "ip", limit: 60, windowMs: MINUTE },
  ],
  supportSubmit: [
    { key: "user", limit: 5, windowMs: HOUR },
    { key: "ip", limit: 20, windowMs: HOUR },
  ],
  supportRead: [
    { key: "user", limit: 60, windowMs: MINUTE },
    { key: "ip", limit: 120, windowMs: MINUTE },
  ],
  notificationsRead: [
    { key: "user", limit: 60, windowMs: MINUTE },
    { key: "ip", limit: 120, windowMs: MINUTE },
  ],
  notificationsWrite: [
    { key: "user", limit: 30, windowMs: MINUTE },
    { key: "ip", limit: 60, windowMs: MINUTE },
  ],
  socialRead: [
    { key: "user", limit: 60, windowMs: MINUTE },
    { key: "ip", limit: 120, windowMs: MINUTE },
  ],
  socialWrite: [
    { key: "user", limit: 20, windowMs: MINUTE },
    { key: "ip", limit: 40, windowMs: MINUTE },
  ],
});

function rateLimitError(retryAfter) {
  return Object.assign(new Error("Слишком много попыток. Попробуй позже."), {
    statusCode: 429,
    retryAfter,
  });
}

function requireValue(value, label) {
  if (typeof value !== "string" || !value.trim()) {
    throw Object.assign(new Error("Сервис авторизации временно недоступен."), { statusCode: 503 });
  }
  return value.trim();
}

export function trustedClientIp(event) {
  // Only API Gateway's structured source IP is trusted. Never parse X-Forwarded-For.
  const value = event?.requestContext?.identity?.sourceIp ??
    event?.requestContext?.http?.sourceIp;
  return typeof value === "string" && value.trim() ? value.trim().toLowerCase() : null;
}

export function createRateLimiter(repository, secret, now = () => new Date()) {
  if (!repository || typeof repository.consumeRateLimit !== "function") {
    throw new TypeError("A rate-limit repository is required");
  }
  if (typeof secret !== "string" || Buffer.byteLength(secret, "utf8") < 32) {
    throw new TypeError("AUTH_RATE_LIMIT_HMAC_KEY must contain at least 32 bytes");
  }

  return {
    async consume(policyName, { username, userId, ip }) {
      const policies = POLICIES[policyName];
      if (!policies) throw new TypeError("Unknown rate-limit policy");
      const normalizedUsername = username == null ? null : normalizeUsername(username);
      const values = {
        username: normalizedUsername || "__invalid_username__",
        user: userId == null ? null : String(userId),
        ip: ip == null ? null : String(ip).trim().toLowerCase(),
      };
      const current = now();
      const nowMs = current instanceof Date ? current.getTime() : new Date(current).getTime();
      if (!Number.isFinite(nowMs)) throw new TypeError("Invalid rate-limit clock");

      // Username and IP buckets are independent keys. Consume both in
      // parallel so a login is not delayed by two serial YDB round trips.
      const checks = await Promise.all(policies.map(async policy => {
        const subject = requireValue(values[policy.key], policy.key);
        const windowStartMs = Math.floor(nowMs / policy.windowMs) * policy.windowMs;
        const windowStart = new Date(windowStartMs);
        const scope = [policyName, policy.key, subject, windowStartMs].join(":");
        const bucketHash = createHmac("sha256", secret).update(scope, "utf8").digest("hex");
        const count = await repository.consumeRateLimit({
          bucket_hash: bucketHash,
          window_start: windowStart,
        });
        if (!Number.isInteger(count) || count < 1) {
          throw Object.assign(new Error("Сервис авторизации временно недоступен."), { statusCode: 503 });
        }
        return { count, policy, windowStartMs };
      }));
      for (const { count, policy, windowStartMs } of checks) {
        if (count > policy.limit) {
          const retryAfter = Math.max(1, Math.ceil((windowStartMs + policy.windowMs - nowMs) / 1000));
          throw rateLimitError(retryAfter);
        }
      }
      return { allowed: true };
    },
  };
}

export const rateLimitPolicies = POLICIES;
