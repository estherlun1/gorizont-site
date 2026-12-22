import test from "node:test";
import assert from "node:assert/strict";
import { Optional } from "@ydbjs/value/optional";
import { createYdbNotificationsRepository } from "./ydb-notifications-repository.js";

const USER_ID = "00000000-0000-4000-8000-000000000001";
const NOTICE_ID = "00000000-0000-4000-8000-000000000002";
const ENDPOINT = "https://fcm.googleapis.com/fcm/send/subscription-token";

function createMockSql(handler) {
  const calls = [];
  const execute = async (strings, values) => {
    const queryText = strings.join(" $ ");
    calls.push({ queryText, values });
    return handler(queryText, values, calls.length);
  };
  const sql = (strings, ...values) => execute(strings, values);
  sql.begin = async (_options, callback) => callback(sql);
  return { sql, calls };
}

function result(rows = []) { return [rows]; }

test("notification list is scoped to the signed-in user and returns the unread count", async () => {
  const mock = createMockSql((queryText) => {
    if (queryText.includes("SELECT id, type, title")) {
      return result([{
        id: NOTICE_ID, type: "friend_request", title: "Заявка",
        body: "Тебя добавили", link: "./index.html", read_at: null,
        created_at: new Date("2026-12-20T08:00:00Z"),
      }]);
    }
    if (queryText.includes("COUNT(*) AS unread_count")) return result([{ unread_count: 3 }]);
    throw new Error("Unexpected query: " + queryText);
  });
  const repository = createYdbNotificationsRepository(mock.sql);
  const response = await repository.listOwnNotifications({}, { userId: USER_ID });

  assert.equal(response.unread_count, 3);
  assert.equal(response.notifications.length, 1);
  assert.equal(response.notifications[0].id, NOTICE_ID);
  assert.ok(mock.calls.every(call => call.values.some(value => String(value) === USER_ID)));
  const unreadQuery = mock.calls.find(call => call.queryText.includes("COUNT(*) AS unread_count"));
  assert.match(unreadQuery.queryText, /VIEW idx_notifications_user_read_created/);
});

test("unread count uses one user-scoped count query without loading notification rows", async () => {
  const mock = createMockSql(queryText => {
    if (queryText.includes("COUNT(*) AS unread_count")) return result([{ unread_count: 7 }]);
    throw new Error("Only the unread count should be queried");
  });
  const repository = createYdbNotificationsRepository(mock.sql);
  const response = await repository.unreadCount({}, { userId: USER_ID });

  assert.deepEqual(response, { success: true, unread_count: 7 });
  assert.equal(mock.calls.length, 1);
  assert.ok(mock.calls[0].values.some(value => String(value) === USER_ID));
  assert.match(mock.calls[0].queryText, /VIEW idx_notifications_user_read_created/);
});

test("marking one notification read only updates a matching owned notification", async () => {
  let updateCalls = 0;
  const mock = createMockSql(queryText => {
    if (queryText.includes("SELECT read_at FROM notifications")) return result([{ read_at: null }]);
    if (queryText.includes("UPDATE notifications SET read_at")) { updateCalls += 1; return result(); }
    throw new Error("Unexpected query: " + queryText);
  });
  const repository = createYdbNotificationsRepository(mock.sql);
  const response = await repository.markNotificationRead({ notification_id: NOTICE_ID }, { userId: USER_ID });
  assert.deepEqual(response, { success: true, updated: true });
  assert.equal(updateCalls, 1);
  const select = mock.calls[0];
  assert.ok(select.values.some(value => String(value) === USER_ID));
  assert.ok(select.values.some(value => String(value) === NOTICE_ID));
});

test("mark all read is scoped to the current account and skips empty updates", async () => {
  const mock = createMockSql(queryText => {
    if (queryText.includes("SELECT id FROM notifications VIEW idx_notifications_user_read_created")) return result([]);
    throw new Error("No update should be issued for an empty unread set");
  });
  const repository = createYdbNotificationsRepository(mock.sql);
  const response = await repository.markAllNotificationsRead({}, { userId: USER_ID });
  assert.deepEqual(response, { success: true, updated_count: 0 });
  assert.equal(mock.calls.length, 1);
  assert.ok(mock.calls[0].values.some(value => String(value) === USER_ID));
});

test("get preferences creates the legacy defaults when no row exists", async () => {
  let selects = 0;
  const mock = createMockSql(queryText => {
    if (queryText.includes("FROM notification_preferences")) {
      selects += 1;
      return selects === 1 ? result() : result([{
        friend_requests: true, friend_accepted: true, messages: true,
        developer_replies: true, admin_bug_reports: false, password_reset_requests: false, push_enabled: false,
        updated_at: new Date("2026-12-20T08:00:00Z"),
      }]);
    }
    if (queryText.includes("INSERT INTO notification_preferences")) return result();
    throw new Error("Unexpected query: " + queryText);
  });
  const repository = createYdbNotificationsRepository(mock.sql);
  const response = await repository.getPreferences({}, { userId: USER_ID });
  assert.deepEqual(response.preferences, {
    friend_requests: true, friend_accepted: true, messages: true,
    developer_replies: true, admin_bug_reports: false, password_reset_requests: false, push_enabled: false,
    updated_at: new Date("2026-12-20T08:00:00Z"),
  });
  const insert = mock.calls.find(call => call.queryText.includes("INSERT INTO notification_preferences"));
  assert.ok(insert);
  assert.equal(selects, 2);
});

test("enabling friend notifications also enables reply notifications as in the legacy UI", async () => {
  const state = {
    friend_requests: false, friend_accepted: true, messages: true,
    developer_replies: false, admin_bug_reports: false, password_reset_requests: false, push_enabled: false,
    updated_at: new Date(),
  };
  const mock = createMockSql(queryText => {
    if (queryText.includes("FROM notification_preferences")) return result([{ ...state }]);
    if (queryText.includes("UPDATE notification_preferences")) {
      if (queryText.includes("SET friend_requests =")) state.friend_requests = true;
      if (queryText.includes("SET developer_replies =")) state.developer_replies = true;
      return result();
    }
    throw new Error("Unexpected query: " + queryText);
  });
  const repository = createYdbNotificationsRepository(mock.sql);
  const response = await repository.updatePreference(
    { key: "friend_requests", value: true }, { userId: USER_ID },
  );
  assert.equal(response.preferences.friend_requests, true);
  assert.equal(response.preferences.developer_replies, true);
  assert.equal(mock.calls.filter(call => call.queryText.includes("UPDATE notification_preferences")).length, 2);
});

test("only an active admin can enable admin bug report notifications", async () => {
  const mock = createMockSql(queryText => {
    if (queryText.includes("SELECT role, is_active FROM staff_profiles")) {
      return result([{ role: "creator", is_active: true }]);
    }
    throw new Error("No preference write should happen");
  });
  const repository = createYdbNotificationsRepository(mock.sql);
  await assert.rejects(
    repository.updatePreference({ key: "admin_bug_reports", value: true }, { userId: USER_ID }),
    { statusCode: 403 },
  );
  assert.equal(mock.calls.length, 1);
});

test("push subscriptions accept a valid provider endpoint and store nullable browser metadata as Optional", async () => {
  const mock = createMockSql(queryText => {
    if (queryText.includes("SELECT id, user_id FROM push_subscriptions")) return result();
    if (queryText.includes("FROM notification_preferences")) return result([{
      friend_requests: true, friend_accepted: true, messages: true,
      developer_replies: true, admin_bug_reports: false, push_enabled: false,
      updated_at: new Date(),
    }]);
    return result();
  });
  const repository = createYdbNotificationsRepository(mock.sql);
  const response = await repository.savePushSubscription({
    endpoint: ENDPOINT,
    keys: { p256dh: "p256dh-example-key-1234567890", auth: "auth-example-key-1234567890" },
  }, { userId: USER_ID });
  assert.deepEqual(response, { success: true, push_enabled: true });
  const insert = mock.calls.find(call => call.queryText.includes("INSERT INTO push_subscriptions"));
  assert.ok(insert);
  assert.ok(insert.values[5] instanceof Optional);
});

test("push subscriptions reject insecure or unsupported provider endpoints before writing", async () => {
  let called = false;
  const mock = createMockSql(() => { called = true; return result(); });
  const repository = createYdbNotificationsRepository(mock.sql);
  await assert.rejects(
    repository.savePushSubscription({
      endpoint: "http://127.0.0.1/admin",
      keys: { p256dh: "p256dh-example-key-1234567890", auth: "auth-example-key-1234567890" },
    }, { userId: USER_ID }),
    { statusCode: 400 },
  );
  assert.equal(called, false);
});


test("push can be disabled from settings even when this browser has no local subscription", async () => {
  const state = {
    friend_requests: true, friend_accepted: true, messages: true,
    developer_replies: true, admin_bug_reports: false, password_reset_requests: false, push_enabled: true,
    updated_at: new Date(),
  };
  const mock = createMockSql(queryText => {
    if (queryText.includes("FROM notification_preferences")) return result([{ ...state }]);
    if (queryText.includes("UPDATE notification_preferences")) {
      if (queryText.includes("SET push_enabled =")) state.push_enabled = false;
      return result();
    }
    throw new Error("Unexpected query: " + queryText);
  });
  const repository = createYdbNotificationsRepository(mock.sql);
  const response = await repository.updatePreference(
    { key: "push_enabled", value: false }, { userId: USER_ID },
  );
  assert.equal(response.preferences.push_enabled, false);
});


test("only an active admin can enable password reset request push notifications", async () => {
  const mock = createMockSql(queryText => {
    if (queryText.includes("SELECT role, is_active FROM staff_profiles")) {
      return result([{ role: "creator", is_active: true }]);
    }
    throw new Error("No preference write should happen");
  });
  const repository = createYdbNotificationsRepository(mock.sql);
  await assert.rejects(
    repository.updatePreference({ key: "password_reset_requests", value: true }, { userId: USER_ID }),
    { statusCode: 403 },
  );
  assert.equal(mock.calls.length, 1);
});
