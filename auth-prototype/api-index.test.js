import test from "node:test";
import assert from "node:assert/strict";
import { CredentialsProvider } from "@ydbjs/auth";
import { createAppApiCloudFunctionHandler } from "./api-index.js";
import { APP_ROUTE_ALLOWLIST } from "./http-handler.js";
import { closeYdbRuntimeClientPool } from "./ydb-runtime-client.js";

const event = {
  version: "1.0",
  path: "/economy/daily-game",
  httpMethod: "POST",
  headers: { Origin: "https://gorizont.example", "Content-Type": "application/json" },
  body: JSON.stringify({ game_slug: "backpack", score: 16 }),
};

const env = {
  YDB_CONNECTION_STRING: "grpcs://ydb.example.test:2135/test-db",
  AUTH_RATE_LIMIT_HMAC_KEY: "test-only-rate-limit-secret-at-least-32-bytes",
  AUTH_CSRF_HMAC_KEY: "test-only-csrf-hmac-secret-with-at-least-32-bytes",
  AUTH_ALLOWED_ORIGINS: "https://gorizont.example https://estherlun1.github.io",
};

test("App API initializes only the restricted session repository plus business repositories", async () => {
  const calls = [];
  let credentialsProvider = null;
  class FakeDriver {
    constructor(connectionString, options) {
      credentialsProvider = options.credentialsProvider;
      calls.push(["driver", connectionString, options.credentialsProvider instanceof CredentialsProvider]);
    }
    async ready() { calls.push(["ready"]); }
    close() { calls.push(["close"]); }
  }
  const run = createAppApiCloudFunctionHandler({
    DriverClass: FakeDriver,
    queryFactory(driver) { calls.push(["query", driver instanceof FakeDriver]); return "sql-client"; },
    sessionRepositoryFactory(sql) { calls.push(["sessionRepository", sql]); return { marker: "session" }; },
    economyRepositoryFactory(sql) { calls.push(["economyRepository", sql]); return { marker: "economy" }; },
    supportRepositoryFactory(sql) { calls.push(["supportRepository", sql]); return { marker: "support" }; },
    notificationsRepositoryFactory(sql) { calls.push(["notificationsRepository", sql]); return { marker: "notifications" }; },
    socialRepositoryFactory(sql) { calls.push(["socialRepository", sql]); return { marker: "social" }; },
    avatarUploaderFactory(options) { calls.push(["avatarUploaderFactory", options.functionId]); return async input => ({ avatar_url: "https://storage.yandexcloud.net/gorizont-avatars/participant-avatars/" + input.userId + "/avatar.webp", size_bytes: 16 }); },
    httpHandlerFactory(repository, options) {
      calls.push(["http", repository.marker, options.allowedRoutes,
        options.economyRepository.marker, options.supportRepository.marker,
        options.notificationsRepository.marker, options.socialRepository.marker,
        typeof options.avatarUploader, options.allowedOrigins]);
      return async receivedEvent => {
        assert.equal(receivedEvent, event);
        return { statusCode: 200, body: JSON.stringify({ success: true }) };
      };
    },
    env,
  });

  const result = await run(event, { token: { access_token: "invocation-iam-token", expires_in: 3600 } });
  assert.equal(result.statusCode, 200);
  assert.deepEqual(calls, [
    ["driver", "grpcs://ydb.example.test:2135/test-db", true],
    ["ready"],
    ["query", true],
    ["sessionRepository", "sql-client"],
    ["economyRepository", "sql-client"],
    ["supportRepository", "sql-client"],
    ["notificationsRepository", "sql-client"],
    ["socialRepository", "sql-client"],
    ["avatarUploaderFactory", undefined],
    ["http", "session", APP_ROUTE_ALLOWLIST, "economy", "support", "notifications", "social", "function", ["https://gorizont.example", "https://estherlun1.github.io"]],
  ]);
  assert.equal(await credentialsProvider.getToken(), "invocation-iam-token");
  closeYdbRuntimeClientPool(FakeDriver);
});

test("App API does not create a driver when connection settings or IAM token are missing", async () => {
  let driverCreated = false;
  class FakeDriver {
    constructor() { driverCreated = true; }
  }
  const run = createAppApiCloudFunctionHandler({
    DriverClass: FakeDriver,
    env: { YDB_CONNECTION_STRING: "grpcs://example.test/db" },
  });
  const result = await run(event, {});
  assert.equal(result.statusCode, 503);
  assert.equal(driverCreated, false);
  assert.equal(JSON.parse(result.body).error, "Сервис сайта временно недоступен.");
});

test("App API hides YDB connection errors and still closes the driver", async () => {
  let closed = false;
  class FakeDriver {
    constructor() {}
    async ready() { throw new Error("sensitive database endpoint and credentials"); }
    close() { closed = true; }
  }
  const run = createAppApiCloudFunctionHandler({
    DriverClass: FakeDriver,
    env,
  });
  const result = await run(event, { token: { access_token: "invocation-iam-token-for-error-test-123456789" } });
  assert.equal(result.statusCode, 503);
  assert.equal(closed, true);
  assert.equal(result.body.includes("sensitive"), false);
});


test("App API enables bearer sessions only when the isolated test flag is explicit", async () => {
  let receivedOptions = null;
  class FakeDriver { async ready() {} close() {} }
  const run = createAppApiCloudFunctionHandler({
    DriverClass: FakeDriver,
    queryFactory() { return "sql"; },
    sessionRepositoryFactory() { return {}; },
    economyRepositoryFactory() { return {}; },
    supportRepositoryFactory() { return {}; },
    notificationsRepositoryFactory() { return {}; },
    socialRepositoryFactory() { return {}; },
    avatarUploaderFactory() { return async () => ({}); },
    httpHandlerFactory(_repository, options) {
      receivedOptions = options;
      return async () => ({ statusCode: 200, body: "{}" });
    },
    env: { ...env, AUTH_ALLOW_BEARER_TEST_SESSIONS: "true" },
  });
  const result = await run(event, { token: { access_token: "iam-token-for-test-123456789" } });
  assert.equal(result.statusCode, 200);
  assert.equal(receivedOptions.allowBearerTestSessions, true);
});


test("App API reuses a warm YDB Driver and refreshes the IAM token between invocations", async () => {
  const calls = [];
  let provider;
  class FakeDriver {
    constructor(connectionString, options) {
      provider = options.credentialsProvider;
      calls.push(["driver", connectionString]);
    }
    async ready() { calls.push(["ready"]); }
    close() { calls.push(["close"]); }
  }
  const run = createAppApiCloudFunctionHandler({
    DriverClass: FakeDriver,
    queryFactory(driver) { calls.push(["query", driver instanceof FakeDriver]); return "warm-sql"; },
    sessionRepositoryFactory(sql) { calls.push(["session", sql]); return {}; },
    economyRepositoryFactory(sql) { calls.push(["economy", sql]); return {}; },
    supportRepositoryFactory(sql) { calls.push(["support", sql]); return {}; },
    notificationsRepositoryFactory(sql) { calls.push(["notifications", sql]); return {}; },
    socialRepositoryFactory(sql) { calls.push(["social", sql]); return {}; },
    avatarUploaderFactory() { return async () => ({}); },
    httpHandlerFactory() { return async () => ({ statusCode: 200, body: "{}" }); },
    env,
  });

  await run(event, { token: { access_token: "first-invocation-iam-token-123456789" } });
  await run(event, { token: { access_token: "second-invocation-iam-token-123456789" } });

  assert.equal(calls.filter(item => item[0] === "driver").length, 1);
  assert.equal(calls.filter(item => item[0] === "ready").length, 1);
  assert.equal(calls.filter(item => item[0] === "query").length, 1);
  assert.equal(calls.filter(item => item[0] === "close").length, 0);
  assert.equal(await provider.getToken(), "second-invocation-iam-token-123456789");
  closeYdbRuntimeClientPool(FakeDriver);
});
