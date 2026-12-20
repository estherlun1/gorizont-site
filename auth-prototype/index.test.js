import test from "node:test";
import assert from "node:assert/strict";
import { createAuthCloudFunctionHandler } from "./index.js";

const event = {
  version: "1.0",
  path: "/auth/me",
  httpMethod: "GET",
  headers: { Origin: "https://gorizont.example" },
};

test("creates a YDB repository using the invocation IAM token and closes the driver", async () => {
  const calls = [];
  class FakeCredentialsProvider {
    constructor(options) { calls.push(["credentials", options.token]); }
  }
  class FakeDriver {
    constructor(connectionString, options) {
      calls.push(["driver", connectionString, options.credentialsProvider instanceof FakeCredentialsProvider]);
    }
    async ready() { calls.push(["ready"]); }
    close() { calls.push(["close"]); }
  }
  const run = createAuthCloudFunctionHandler({
    DriverClass: FakeDriver,
    AccessTokenCredentialsProviderClass: FakeCredentialsProvider,
    queryFactory(driver) { calls.push(["query", driver instanceof FakeDriver]); return "sql-client"; },
    repositoryFactory(sql) { calls.push(["repository", sql]); return { marker: true }; },
    economyRepositoryFactory(sql) { calls.push(["economyRepository", sql]); return { marker: "economy" }; },
    supportRepositoryFactory(sql) { calls.push(["supportRepository", sql]); return { marker: "support" }; },
    notificationsRepositoryFactory(sql) { calls.push(["notificationsRepository", sql]); return { marker: "notifications" }; },
    socialRepositoryFactory(sql) { calls.push(["socialRepository", sql]); return { marker: "social" }; },
    httpHandlerFactory(repository, options) {
      calls.push(["http", repository.marker, options.economyRepository.marker, options.supportRepository.marker, options.notificationsRepository.marker, options.socialRepository.marker, options.allowedOrigins, options.rateLimitSecret, options.csrfSecret]);
      return async receivedEvent => {
        assert.equal(receivedEvent, event);
        return { statusCode: 200, body: JSON.stringify({ success: true }) };
      };
    },
    env: {
      YDB_CONNECTION_STRING: "grpcs://ydb.example.test:2135/test-db",
      AUTH_RATE_LIMIT_HMAC_KEY: "test-only-rate-limit-secret-at-least-32-bytes",
      AUTH_CSRF_HMAC_KEY: "test-only-csrf-hmac-secret-with-at-least-32-bytes",
      AUTH_ALLOWED_ORIGINS: "https://gorizont.example, https://staging.gorizont.example",
    },
  });

  const result = await run(event, { token: { access_token: "invocation-iam-token", expires_in: 3600 } });
  assert.equal(result.statusCode, 200);
  assert.deepEqual(calls, [
    ["credentials", "invocation-iam-token"],
    ["driver", "grpcs://ydb.example.test:2135/test-db", true],
    ["ready"],
    ["query", true],
    ["repository", "sql-client"],
    ["economyRepository", "sql-client"],
    ["supportRepository", "sql-client"],
    ["notificationsRepository", "sql-client"],
    ["socialRepository", "sql-client"],
    ["http", true, "economy", "support", "notifications", "social", ["https://gorizont.example", "https://staging.gorizont.example"], "test-only-rate-limit-secret-at-least-32-bytes", "test-only-csrf-hmac-secret-with-at-least-32-bytes"],
    ["close"],
  ]);
});

test("does not create a driver when connection settings or IAM token are missing", async () => {
  let driverCreated = false;
  class FakeDriver {
    constructor() { driverCreated = true; }
  }
  const run = createAuthCloudFunctionHandler({
    DriverClass: FakeDriver,
    env: { YDB_CONNECTION_STRING: "grpcs://example.test/db", AUTH_RATE_LIMIT_HMAC_KEY: "test-only-rate-limit-secret-at-least-32-bytes" },
  });
  const result = await run(event, {});
  assert.equal(result.statusCode, 503);
  assert.equal(driverCreated, false);
  assert.equal(JSON.parse(result.body).error, "Сервис авторизации временно недоступен.");
});

test("hides YDB connection errors and still closes the driver", async () => {
  let closed = false;
  class FakeCredentialsProvider {}
  class FakeDriver {
    constructor() {}
    async ready() { throw new Error("sensitive database endpoint and credentials"); }
    close() { closed = true; }
  }
  const run = createAuthCloudFunctionHandler({
    DriverClass: FakeDriver,
    AccessTokenCredentialsProviderClass: FakeCredentialsProvider,
    env: {
      YDB_CONNECTION_STRING: "grpcs://example.test/db",
      AUTH_RATE_LIMIT_HMAC_KEY: "test-only-rate-limit-secret-at-least-32-bytes",
      AUTH_CSRF_HMAC_KEY: "test-only-csrf-hmac-secret-with-at-least-32-bytes",
      AUTH_ALLOWED_ORIGINS: "https://gorizont.example",
    },
  });
  const result = await run(event, { token: { access_token: "token" } });
  assert.equal(result.statusCode, 503);
  assert.equal(closed, true);
  assert.equal(result.body.includes("sensitive"), false);
});
