import test from "node:test";
import assert from "node:assert/strict";
import { CredentialsProvider } from "@ydbjs/auth";
import { createAuthCloudFunctionHandler } from "./index.js";
import { AUTH_ROUTE_ALLOWLIST } from "./http-handler.js";
import { closeYdbRuntimeClientPool } from "./ydb-runtime-client.js";

const event = {
  version: "1.0",
  path: "/auth/login",
  httpMethod: "POST",
  headers: { Origin: "https://gorizont.example", "Content-Type": "application/json" },
  body: JSON.stringify({ username: "test_user", password: "example-password" }),
};

const env = {
  YDB_CONNECTION_STRING: "grpcs://ydb.example.test:2135/test-db",
  AUTH_RATE_LIMIT_HMAC_KEY: "test-only-rate-limit-secret-at-least-32-bytes",
  AUTH_CSRF_HMAC_KEY: "test-only-csrf-hmac-secret-with-at-least-32-bytes",
  AUTH_ALLOWED_ORIGINS: "https://gorizont.example https://staging.gorizont.example",
};

test("Auth function initializes only the password/session repository and enforces the Auth route allowlist", async () => {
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
  const run = createAuthCloudFunctionHandler({
    DriverClass: FakeDriver,
    queryFactory(driver) { calls.push(["query", driver instanceof FakeDriver]); return "sql-client"; },
    repositoryFactory(sql) { calls.push(["authRepository", sql]); return { marker: "auth" }; },
    httpHandlerFactory(repository, options) {
      calls.push(["http", repository.marker, options.allowedRoutes, options.allowedOrigins,
        options.rateLimitSecret, options.csrfSecret,
        options.economyRepository, options.supportRepository,
        options.notificationsRepository, options.socialRepository]);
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
    ["authRepository", "sql-client"],
    ["http", "auth", AUTH_ROUTE_ALLOWLIST,
      ["https://gorizont.example", "https://staging.gorizont.example"],
      env.AUTH_RATE_LIMIT_HMAC_KEY, env.AUTH_CSRF_HMAC_KEY,
      undefined, undefined, undefined, undefined],
  ]);
  assert.equal(await credentialsProvider.getToken(), "invocation-iam-token");
  closeYdbRuntimeClientPool(FakeDriver);
});

test("Auth function does not create a driver when connection settings or IAM token are missing", async () => {
  let driverCreated = false;
  class FakeDriver {
    constructor() { driverCreated = true; }
  }
  const run = createAuthCloudFunctionHandler({
    DriverClass: FakeDriver,
    env: { YDB_CONNECTION_STRING: "grpcs://example.test/db", AUTH_RATE_LIMIT_HMAC_KEY: env.AUTH_RATE_LIMIT_HMAC_KEY },
  });
  const result = await run(event, {});
  assert.equal(result.statusCode, 503);
  assert.equal(driverCreated, false);
  assert.equal(JSON.parse(result.body).error, "Сервис авторизации временно недоступен.");
});

test("Auth function hides YDB connection errors and still closes the driver", async () => {
  let closed = false;
  class FakeDriver {
    constructor() {}
    async ready() { throw new Error("sensitive database endpoint and credentials"); }
    close() { closed = true; }
  }
  const run = createAuthCloudFunctionHandler({
    DriverClass: FakeDriver,
    env,
  });
  const result = await run(event, { token: { access_token: "invocation-iam-token-for-error-test-123456789" } });
  assert.equal(result.statusCode, 503);
  assert.equal(closed, true);
  assert.equal(result.body.includes("sensitive"), false);
});


test("Auth function enables bearer sessions only when the isolated test flag is explicit", async () => {
  let receivedOptions = null;
  class FakeDriver { async ready() {} close() {} }
  const run = createAuthCloudFunctionHandler({
    DriverClass: FakeDriver,
    queryFactory() { return "sql"; },
    repositoryFactory() { return {}; },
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


test("Auth function reuses a warm YDB Driver and refreshes the IAM token between invocations", async () => {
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
  const run = createAuthCloudFunctionHandler({
    DriverClass: FakeDriver,
    queryFactory(driver) { calls.push(["query", driver instanceof FakeDriver]); return "warm-sql"; },
    repositoryFactory(sql) { calls.push(["repo", sql]); return {}; },
    httpHandlerFactory() {
      return async () => ({ statusCode: 200, body: "{}" });
    },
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

test("Auth function shares one in-flight YDB initialization across concurrent cold-start requests", async () => {
  const calls = [];
  let provider;
  let releaseReady;
  const readyGate = new Promise(resolve => { releaseReady = resolve; });
  class FakeDriver {
    constructor(_connectionString, options) {
      provider = options.credentialsProvider;
      calls.push("driver");
    }
    async ready() {
      calls.push("ready");
      await readyGate;
    }
    close() { calls.push("close"); }
  }
  const run = createAuthCloudFunctionHandler({
    DriverClass: FakeDriver,
    queryFactory() { calls.push("query"); return "shared-sql"; },
    repositoryFactory() { return {}; },
    httpHandlerFactory() {
      return async () => ({ statusCode: 200, body: "{}" });
    },
    env,
  });

  const first = run(event, { token: { access_token: "first-concurrent-iam-token-123456789" } });
  const second = run(event, { token: { access_token: "second-concurrent-iam-token-123456789" } });
  await Promise.resolve();
  releaseReady();
  const results = await Promise.all([first, second]);

  assert.deepEqual(results.map(result => result.statusCode), [200, 200]);
  assert.equal(calls.filter(call => call === "driver").length, 1);
  assert.equal(calls.filter(call => call === "ready").length, 1);
  assert.equal(calls.filter(call => call === "query").length, 1);
  assert.equal(await provider.getToken(), "second-concurrent-iam-token-123456789");
  assert.equal(calls.includes("close"), false);
  closeYdbRuntimeClientPool(FakeDriver);
});
