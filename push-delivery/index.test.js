import test from "node:test";
import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import {
  isExpiredPushError,
  notificationPreferenceKey,
  processPushOutbox,
  retryDelayMs,
  createPushDeliveryHandler,
} from "./index.js";

const USER_ID = "00000000-0000-4000-8000-000000000001";
const NOTICE_ID = "00000000-0000-4000-8000-000000000002";
const SUBSCRIPTION_ID = "00000000-0000-4000-8000-000000000003";
const NOW = new Date("2026-12-20T12:00:00.000Z");

function createSqlFixture({
  outboxStatus = "pending",
  attempts = 0,
  preferences = {
    friend_requests: true, friend_accepted: true, messages: true,
    developer_replies: true, admin_bug_reports: false, password_reset_requests: false, push_enabled: true,
  },
  subscriptions = [{
    id: SUBSCRIPTION_ID,
    endpoint: "https://fcm.googleapis.com/fcm/send/test-device",
    p256dh: "public-browser-key",
    auth: "browser-auth-secret",
  }],
} = {}) {
  const state = {
    attemptsBySubscription: new Map(),
    outbox: {
      notification_id: NOTICE_ID,
      status: outboxStatus,
      attempts,
      next_attempt_at: new Date(NOW.getTime() - 1000),
      lease_until: outboxStatus === "processing" ? new Date(NOW.getTime() - 1000) : null,
      last_error: null,
    },
    notification: {
      id: NOTICE_ID, user_id: USER_ID, type: "friend_request",
      title: "Заявка в друзья", body: "Тебя хотят добавить",
      link: "./index.html?auth=login",
    },
    preferences: { ...preferences },
    subscriptions: subscriptions.map(item => ({ ...item })),
    sent: [],
    deletedSubscriptions: [],
    queries: [],
  };

  const execute = async (strings, values) => {
    const queryText = strings.join(" $ ");
    state.queries.push({ queryText, values });

    if (queryText.includes("SELECT notification_id")) {
      return [[{ notification_id: NOTICE_ID }]];
    }
    if (queryText.includes("SELECT status, attempts, next_attempt_at, lease_until") &&
        queryText.includes("FROM push_delivery_outbox")) {
      return [[{ ...state.outbox }]];
    }
    if (queryText.includes("SELECT id, user_id, type, title, body, link")) {
      return [[{ ...state.notification }]];
    }
    if (queryText.includes("SELECT friend_requests, friend_accepted, messages")) {
      return [[{ ...state.preferences }]];
    }
    if (queryText.includes("SELECT id, endpoint, p256dh, auth")) {
      return [state.subscriptions.map(item => ({ ...item }))];
    }
    if (queryText.includes("SELECT status, attempts, next_attempt_at, lease_until") &&
        queryText.includes("FROM push_delivery_attempts")) {
      const row = state.attemptsBySubscription.get(String(values[1]));
      return [row ? [{ ...row }] : []];
    }
    if (queryText.includes("INSERT INTO push_delivery_attempts")) {
      const [, subscriptionId, status, attemptCount, nextAttempt, leaseUntil, lastError] = values;
      state.attemptsBySubscription.set(String(subscriptionId), {
        notification_id: NOTICE_ID,
        subscription_id: String(subscriptionId),
        status, attempts: attemptCount, next_attempt_at: nextAttempt,
        lease_until: leaseUntil, last_error: lastError,
      });
      return [[]];
    }
    if (queryText.includes("UPDATE push_delivery_attempts")) {
      const subscriptionId = String(values.at(-1));
      const row = state.attemptsBySubscription.get(subscriptionId);
      if (!row) throw new Error("Missing push attempt row");
      row.status = values[0];
      if (queryText.includes("attempts =")) {
        row.attempts = values[1];
        row.lease_until = values[2];
      } else if (queryText.includes("next_attempt_at =")) {
        row.next_attempt_at = values[1];
        row.lease_until = null;
        row.last_error = values[2];
      } else if (queryText.includes("last_error = NULL")) {
        row.lease_until = null;
        row.last_error = null;
      } else if (queryText.includes("last_error =")) {
        row.lease_until = null;
        row.last_error = values[1];
      }
      return [[]];
    }
    if (queryText.includes("SELECT status, next_attempt_at") &&
        queryText.includes("FROM push_delivery_attempts")) {
      return [[...state.attemptsBySubscription.values()].map(item => ({
        status: item.status, next_attempt_at: item.next_attempt_at,
      }))];
    }
    if (queryText.includes("SELECT id FROM push_subscriptions")) {
      return [state.subscriptions.map(item => ({ id: item.id }))];
    }
    if (queryText.includes("DELETE FROM push_subscriptions")) {
      // The worker sends a YDB UUID wrapper; the mock only models the expired device.
      const expired = state.subscriptions.shift();
      if (expired) state.deletedSubscriptions.push(expired.id);
      return [[]];
    }
    if (queryText.includes("UPDATE notification_preferences")) {
      state.preferences.push_enabled = false;
      return [[]];
    }
    if (queryText.includes("UPDATE push_delivery_outbox")) {
      state.outbox.status = values[0];
      if (queryText.includes("attempts =")) {
        state.outbox.attempts = values[1];
        state.outbox.lease_until = values[2];
        state.outbox.last_error = null;
      } else if (queryText.includes("next_attempt_at =")) {
        state.outbox.next_attempt_at = values[1];
        state.outbox.lease_until = null;
        state.outbox.last_error = values[2];
      } else if (queryText.includes("last_error = NULL")) {
        state.outbox.lease_until = null;
        state.outbox.last_error = null;
      } else if (queryText.includes("last_error =")) {
        state.outbox.lease_until = null;
        state.outbox.last_error = values[1];
      }
      return [[]];
    }
    throw new Error("Unexpected YDB query: " + queryText);
  };

  const sql = (strings, ...values) => execute(strings, values);
  sql.begin = async (_options, callback) => callback(sql);
  return { sql, state };
}

function workerArgs(sql, sendPush, extra = {}) {
  return {
    sql,
    sendPush,
    vapidPrivateKey: "test-private-vapid-key",
    clock: () => NOW,
    ...extra,
  };
}

test("worker public VAPID key matches the key used by the browser UI", async () => {
  const [worker, browser] = await Promise.all([
    readFile(new URL("./index.js", import.meta.url), "utf8"),
    readFile(new URL("../notifications-yandex.js", import.meta.url), "utf8"),
  ]);
  const workerKey = worker.match(/LEGACY_VAPID_PUBLIC_KEY\s*=\s*["']([^"']+)["']/)?.[1];
  const browserKey = browser.match(/VAPID_PUBLIC_KEY\s*=\s*["']([^"']+)["']/)?.[1];
  assert.ok(workerKey, "push worker public VAPID key should be present");
  assert.ok(browserKey, "browser public VAPID key should be present");
  assert.equal(workerKey, browserKey);
  assert.doesNotMatch(worker, /(?:const|let|var)\s+VAPID_PRIVATE_KEY\s*=\s*["']/);
});

test("notification preference mapping covers every notification type", () => {
  assert.equal(notificationPreferenceKey("friend_request"), "friend_requests");
  assert.equal(notificationPreferenceKey("friend_accepted"), "friend_accepted");
  assert.equal(notificationPreferenceKey("message"), "messages");
  assert.equal(notificationPreferenceKey("developer_reply"), "developer_replies");
  assert.equal(notificationPreferenceKey("admin_bug_report"), "admin_bug_reports");
  assert.equal(notificationPreferenceKey("password_reset_request"), "password_reset_requests");
  assert.equal(notificationPreferenceKey("unknown"), null);
});

test("retry delay grows exponentially and is capped at one hour", () => {
  assert.equal(retryDelayMs(1), 60_000);
  assert.equal(retryDelayMs(2), 120_000);
  assert.equal(retryDelayMs(3), 240_000);
  assert.equal(retryDelayMs(99), 60 * 60 * 1000);
});

test("404 and 410 subscriptions are treated as expired", () => {
  assert.equal(isExpiredPushError({ statusCode: 404 }), true);
  assert.equal(isExpiredPushError({ statusCode: 410 }), true);
  assert.equal(isExpiredPushError({ statusCode: 503 }), false);
});

test("sends a push and marks the outbox entry delivered", async () => {
  const { sql, state } = createSqlFixture();
  const summary = await processPushOutbox(workerArgs(sql, async (subscription, payload, options) => {
    state.sent.push({ subscription, payload: JSON.parse(payload), options });
    return { statusCode: 201 };
  }));

  assert.deepEqual(summary, {
    scanned: 1, claimed: 1, delivered: 1, skipped: 0,
    retried: 0, failed: 0, sent: 1, expired: 0,
  });
  assert.equal(state.outbox.status, "delivered");
  assert.equal(state.sent.length, 1);
  assert.equal(state.sent[0].payload.title, "Заявка в друзья");
  assert.equal(state.sent[0].options.vapidDetails.privateKey, "test-private-vapid-key");
});

test("does not send when push is disabled in participant preferences", async () => {
  const { sql, state } = createSqlFixture({
    preferences: {
      friend_requests: true, friend_accepted: true, messages: true,
      developer_replies: true, admin_bug_reports: false, push_enabled: false,
    },
  });
  let sends = 0;
  const summary = await processPushOutbox(workerArgs(sql, async () => { sends += 1; }));

  assert.equal(sends, 0);
  assert.equal(summary.skipped, 1);
  assert.equal(state.outbox.status, "skipped");
});

test("does not send when the notification type preference is disabled", async () => {
  const { sql, state } = createSqlFixture({
    preferences: {
      friend_requests: false, friend_accepted: true, messages: true,
      developer_replies: true, admin_bug_reports: false, push_enabled: true,
    },
  });
  let sends = 0;
  const summary = await processPushOutbox(workerArgs(sql, async () => { sends += 1; }));

  assert.equal(sends, 0);
  assert.equal(summary.skipped, 1);
  assert.equal(state.outbox.status, "skipped");
});

test("a retry after one device fails does not resend to a device already delivered", async () => {
  const secondId = "00000000-0000-4000-8000-000000000004";
  const { sql, state } = createSqlFixture({
    subscriptions: [
      {
        id: SUBSCRIPTION_ID,
        endpoint: "https://fcm.googleapis.com/fcm/send/first-device",
        p256dh: "first-public-key", auth: "first-auth",
      },
      {
        id: secondId,
        endpoint: "https://fcm.googleapis.com/fcm/send/second-device",
        p256dh: "second-public-key", auth: "second-auth",
      },
    ],
  });
  const calls = new Map();
  const sendPush = async subscription => {
    const count = (calls.get(subscription.endpoint) || 0) + 1;
    calls.set(subscription.endpoint, count);
    if (subscription.endpoint.endsWith("/second-device") && count === 1) {
      throw Object.assign(new Error("temporary provider failure"), { statusCode: 503 });
    }
    return { statusCode: 201 };
  };

  const first = await processPushOutbox(workerArgs(sql, sendPush));
  assert.equal(first.retried, 1);
  assert.equal(state.attemptsBySubscription.get(SUBSCRIPTION_ID).status, "delivered");
  assert.equal(state.attemptsBySubscription.get(secondId).status, "pending");

  const second = await processPushOutbox({
    ...workerArgs(sql, sendPush),
    clock: () => new Date(NOW.getTime() + 61_000),
  });
  assert.equal(second.delivered, 1);
  assert.equal(state.outbox.status, "delivered");
  assert.equal(calls.get("https://fcm.googleapis.com/fcm/send/first-device"), 1);
  assert.equal(calls.get("https://fcm.googleapis.com/fcm/send/second-device"), 2);
});

test("expired subscriptions are deleted and the remaining devices are kept", async () => {
  const secondId = "00000000-0000-4000-8000-000000000004";
  const { sql, state } = createSqlFixture({
    subscriptions: [
      {
        id: SUBSCRIPTION_ID,
        endpoint: "https://fcm.googleapis.com/fcm/send/expired",
        p256dh: "expired-public-key", auth: "expired-auth",
      },
      {
        id: secondId,
        endpoint: "https://fcm.googleapis.com/fcm/send/active",
        p256dh: "active-public-key", auth: "active-auth",
      },
    ],
  });
  const summary = await processPushOutbox(workerArgs(sql, async subscription => {
    if (subscription.endpoint.endsWith("/expired")) {
      throw Object.assign(new Error("Gone"), { statusCode: 410 });
    }
    return { statusCode: 201 };
  }));

  assert.equal(summary.delivered, 1);
  assert.equal(summary.expired, 1);
  assert.equal(state.deletedSubscriptions.length, 1);
  assert.equal(state.subscriptions.length, 1);
  assert.equal(state.outbox.status, "delivered");
});

test("a missing browser subscription disables push for that account", async () => {
  const { sql, state } = createSqlFixture({ subscriptions: [] });
  let sends = 0;
  const summary = await processPushOutbox(workerArgs(sql, async () => { sends += 1; }));

  assert.equal(sends, 0);
  assert.equal(summary.skipped, 1);
  assert.equal(state.preferences.push_enabled, false);
  assert.equal(state.outbox.status, "skipped");
});

test("an HTTP timeout is retried rather than treated as a permanent rejection", async () => {
  const { sql, state } = createSqlFixture();
  const summary = await processPushOutbox(workerArgs(sql, async () => {
    throw Object.assign(new Error("request timed out"), { statusCode: 408 });
  }));

  assert.equal(summary.retried, 1);
  assert.equal(state.outbox.status, "pending");
  assert.equal(state.outbox.last_error, "push_delivery_subscription_pending");
  assert.equal(
    state.attemptsBySubscription.get(SUBSCRIPTION_ID).last_error,
    "push_delivery_http_408",
  );
});

test("the eighth failed delivery is marked failed and is not retried again", async () => {
  const { sql, state } = createSqlFixture({ attempts: 7 });
  state.attemptsBySubscription.set(SUBSCRIPTION_ID, {
    notification_id: NOTICE_ID,
    subscription_id: SUBSCRIPTION_ID,
    status: "pending",
    attempts: 7,
    next_attempt_at: new Date(NOW.getTime() - 1000),
    lease_until: null,
    last_error: null,
  });
  const summary = await processPushOutbox(workerArgs(sql, async () => {
    throw Object.assign(new Error("provider unavailable"), { statusCode: 503 });
  }));

  assert.equal(summary.failed, 1);
  assert.equal(state.outbox.status, "failed");
  assert.equal(state.attemptsBySubscription.get(SUBSCRIPTION_ID).attempts, 8);
  assert.equal(state.attemptsBySubscription.get(SUBSCRIPTION_ID).status, "failed");
});

test("temporary provider failures schedule a per-subscription retry with a safe error label", async () => {
  const { sql, state } = createSqlFixture();
  const summary = await processPushOutbox(workerArgs(sql, async () => {
    throw Object.assign(new Error("provider internals and secrets"), { statusCode: 503 });
  }));

  assert.equal(summary.retried, 1);
  assert.equal(state.outbox.status, "pending");
  assert.equal(state.outbox.attempts, 1);
  assert.equal(state.outbox.next_attempt_at.toISOString(), "2026-12-20T12:01:00.000Z");
  assert.equal(state.outbox.last_error, "push_delivery_subscription_pending");
  const attempt = state.attemptsBySubscription.get(SUBSCRIPTION_ID);
  assert.equal(attempt.status, "pending");
  assert.equal(attempt.attempts, 1);
  assert.equal(attempt.last_error, "push_delivery_http_503");
  assert.doesNotMatch(attempt.last_error, /secrets|internals/);
});

test("permanent provider rejection marks the outbox entry failed", async () => {
  const { sql, state } = createSqlFixture();
  const summary = await processPushOutbox(workerArgs(sql, async () => {
    throw Object.assign(new Error("bad VAPID"), { statusCode: 403 });
  }));

  assert.equal(summary.failed, 1);
  assert.equal(state.outbox.status, "failed");
  assert.equal(state.outbox.last_error, null);
  const attempt = state.attemptsBySubscription.get(SUBSCRIPTION_ID);
  assert.equal(attempt.status, "failed");
  assert.equal(attempt.last_error, "push_delivery_http_403");
});

test("does not run without a VAPID private key", async () => {
  const { sql } = createSqlFixture();
  await assert.rejects(
    processPushOutbox({ sql, sendPush: async () => {}, clock: () => NOW }),
    /VAPID private key is not configured/,
  );
});

test("Cloud Function entrypoint accepts the VAPID key only from the authenticated invocation payload", async () => {
  const calls = { driverCreated: 0, ready: 0, closed: 0, providerToken: null };
  class FakeCredentialsProvider {
    constructor(options) { calls.providerToken = options.token; }
  }
  class FakeDriver {
    constructor(connectionString, options) {
      calls.driverCreated += 1;
      calls.connectionString = connectionString;
      calls.driverOptions = options;
    }
    async ready() { calls.ready += 1; }
    async close() { calls.closed += 1; }
  }
  const emptySql = async () => [[]];
  emptySql.begin = async (_options, callback) => callback(emptySql);

  const handler = createPushDeliveryHandler({
    DriverClass: FakeDriver,
    CredentialsProviderClass: FakeCredentialsProvider,
    queryFactory: driver => {
      assert.ok(driver instanceof FakeDriver);
      return emptySql;
    },
    sendPush: async () => {},
    env: {
      YDB_CONNECTION_STRING: "grpcs://ydb.example.test:2135/database",
    },
    clock: () => NOW,
  });

  const result = await handler(
    {},
    {
      token: { access_token: "invocation-iam-token" },
      getPayload: () => ({ vapid_private_key: "test-private-vapid-key" }),
    },
  );
  assert.equal(result.statusCode, 200);
  assert.equal(result.headers["Content-Type"], "application/json; charset=utf-8");
  assert.equal(JSON.parse(result.body).scanned, 0);
  assert.equal(calls.driverCreated, 1);
  assert.equal(calls.ready, 1);
  assert.equal(calls.closed, 1);
  assert.equal(calls.providerToken, "invocation-iam-token");
  assert.equal(calls.connectionString, "grpcs://ydb.example.test:2135/database");
});

test("Cloud Function entrypoint supports an HTTPS JSON body and never needs a VAPID environment variable", async () => {
  const calls = { driverCreated: 0 };
  class FakeDriver {
    constructor() { calls.driverCreated += 1; }
    async ready() {}
    async close() {}
  }
  const emptySql = async () => [[]];
  emptySql.begin = async (_options, callback) => callback(emptySql);
  const handler = createPushDeliveryHandler({
    DriverClass: FakeDriver,
    CredentialsProviderClass: class {},
    queryFactory: () => emptySql,
    env: { YDB_CONNECTION_STRING: "grpcs://ydb.example.test:2135/database" },
  });
  const result = await handler(
    { body: JSON.stringify({ vapid_private_key: "test-private-vapid-key" }) },
    { token: { access_token: "invocation-iam-token" } },
  );
  assert.equal(result.statusCode, 200);
  assert.equal(JSON.parse(result.body).scanned, 0);
  assert.equal(calls.driverCreated, 1);
});

test("Cloud Function entrypoint rejects a missing invocation IAM token before opening YDB", async () => {
  let driverCreated = false;
  class FakeDriver {
    constructor() { driverCreated = true; }
  }
  const handler = createPushDeliveryHandler({
    DriverClass: FakeDriver,
    CredentialsProviderClass: class {},
    queryFactory: () => async () => [[]],
    env: { YDB_CONNECTION_STRING: "grpcs://ydb.example.test:2135/database" },
  });
  await assert.rejects(
    handler({ body: JSON.stringify({ vapid_private_key: "test-private-vapid-key" }) }, {}),
    /configuration is incomplete/,
  );
  assert.equal(driverCreated, false);
});

test("Cloud Function entrypoint rejects a missing or invalid VAPID key before opening YDB", async () => {
  let driverCreated = false;
  class FakeDriver {
    constructor() { driverCreated = true; }
  }
  const handler = createPushDeliveryHandler({
    DriverClass: FakeDriver,
    CredentialsProviderClass: class {},
    queryFactory: () => async () => [[]],
    env: { YDB_CONNECTION_STRING: "grpcs://ydb.example.test:2135/database" },
  });
  for (const payload of [{}, { vapid_private_key: "" }, { vapid_private_key: "x".repeat(1025) }]) {
    await assert.rejects(
      handler({}, {
        token: { access_token: "invocation-iam-token" },
        getPayload: () => payload,
      }),
      /configuration is incomplete/,
    );
  }
  assert.equal(driverCreated, false);
});


test("sends a password reset request push only when the admin-specific preference is enabled", async () => {
  const { sql, state } = createSqlFixture({
    preferences: {
      friend_requests: true, friend_accepted: true, messages: true,
      developer_replies: true, admin_bug_reports: false,
      password_reset_requests: true, push_enabled: true,
    },
  });
  state.notification.type = "password_reset_request";
  state.notification.title = "Запрос на восстановление пароля";
  let sends = 0;
  const summary = await processPushOutbox(workerArgs(sql, async () => {
    sends += 1;
    return { statusCode: 201 };
  }));
  assert.equal(summary.delivered, 1);
  assert.equal(sends, 1);
});
