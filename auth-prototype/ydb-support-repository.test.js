import test from "node:test";
import assert from "node:assert/strict";
import { Optional } from "@ydbjs/value/optional";
import { Uuid } from "@ydbjs/value/primitive";
import { createYdbSupportRepository } from "./ydb-support-repository.js";

const USER_ID = "00000000-0000-4000-8000-000000000001";

function createMockSql({ participantStatus = "active", requestCount = 0, staff = { role: "admin", is_active: true } } = {}) {
  const calls = [];
  const execute = async (strings, values) => {
    const queryText = strings.join(" $ ");
    calls.push({ queryText, values });
    if (queryText.includes("SELECT status FROM participants")) {
      return [[{ status: participantStatus }]];
    }
    if (queryText.includes("SELECT role, is_active FROM staff_profiles")) {
      return [[staff]];
    }
    if (queryText.includes("SELECT id FROM developer_requests")) {
      return [Array.from({ length: requestCount }, (_, index) => ({ id: String(index) }))];
    }
    if (queryText.includes("INSERT INTO developer_requests")) return [[]];
    throw new Error("Unexpected query: " + queryText);
  };
  const sql = (strings, ...values) => execute(strings, values);
  sql.begin = async (_options, callback) => callback(sql);
  return { sql, calls };
}

const input = {
  category: "question",
  topic: "Question from the participant",
  description: "This is a test request with enough details.",
};

test("a support request without an attachment uses an explicit optional YDB text value", async () => {
  const mock = createMockSql();
  const repository = createYdbSupportRepository(mock.sql);
  const result = await repository.submitRequest(input, { userId: USER_ID });

  assert.equal(result.request.attachment_url, null);
  const insert = mock.calls.find(call => call.queryText.includes("INSERT INTO developer_requests"));
  assert.ok(insert);
  assert.ok(insert.values.some(value => value instanceof Optional),
    "nullable attachment_url must use an explicit YDB Optional value");
});

test("a support request with an attachment also binds it as optional text", async () => {
  const mock = createMockSql();
  const repository = createYdbSupportRepository(mock.sql);
  const attachmentUrl = "https://disk.yandex.ru/d/ci-fixture";
  const result = await repository.submitRequest({
    ...input,
    attachment_url: attachmentUrl,
  }, { userId: USER_ID });

  assert.equal(result.request.attachment_url, attachmentUrl);
  const insert = mock.calls.find(call => call.queryText.includes("INSERT INTO developer_requests"));
  assert.ok(insert);
  assert.ok(insert.values.some(value => value instanceof Optional),
    "nullable attachment_url must use an explicit YDB Optional value");
});


test("a participant cannot submit a sixth support request within 24 hours", async () => {
  const mock = createMockSql({ requestCount: 5 });
  const repository = createYdbSupportRepository(mock.sql);

  await assert.rejects(
    repository.submitRequest(input, { userId: USER_ID }),
    { code: "SUPPORT_RATE_LIMIT" },
  );
  assert.equal(
    mock.calls.some(call => call.queryText.includes("INSERT INTO developer_requests")),
    false,
    "rate-limited requests must not be inserted",
  );
});

test("support attachments reject non-HTTPS and non-approved hosts before database access", async () => {
  for (const attachment_url of [
    "http://disk.yandex.ru/d/example",
    "https://example.com/file",
    "https://disk.yandex.ru.example.com/d/example",
  ]) {
    const mock = createMockSql();
    const repository = createYdbSupportRepository(mock.sql);
    await assert.rejects(
      repository.submitRequest({ ...input, attachment_url }, { userId: USER_ID }),
      { code: "INVALID_ATTACHMENT" },
    );
    assert.equal(mock.calls.length, 0, "invalid attachment URLs must be rejected before DB access");
  }
});

test("creator without the active admin role cannot list, update or reply to support requests", async () => {
  const mock = createMockSql({ staff: { role: "creator", is_active: true } });
  const repository = createYdbSupportRepository(mock.sql);
  const principal = { userId: USER_ID };
  const requestId = "00000000-0000-4000-8000-000000000002";

  await assert.rejects(repository.listAdminRequests({}, principal), { code: "FORBIDDEN" });
  await assert.rejects(
    repository.updateRequest({
      request_id: requestId,
      status: "in_progress",
      admin_note: "must not be applied",
    }, principal),
    { code: "FORBIDDEN" },
  );
  await assert.rejects(
    repository.replyToRequest({
      request_id: requestId,
      message: "must not be sent",
    }, principal),
    { code: "FORBIDDEN" },
  );
  assert.equal(
    mock.calls.some(call => /INSERT INTO developer_request_replies|UPDATE developer_requests/.test(call.queryText)),
    false,
    "a creator must not change request state or write replies",
  );
});

test("an inactive admin cannot administer support requests", async () => {
  const mock = createMockSql({ staff: { role: "admin", is_active: false } });
  const repository = createYdbSupportRepository(mock.sql);

  await assert.rejects(
    repository.listAdminRequests({}, { userId: USER_ID }),
    { code: "FORBIDDEN" },
  );
});


test("bug report persists before admin notification and push outbox in separate transactions", async () => {
  const events = [];
  const execute = async (strings, values) => {
    const queryText = strings.join(" $ ");
    if (queryText.includes("SELECT status FROM participants")) {
      events.push("participant_read");
      return [[{ status: "active" }]];
    }
    if (queryText.includes("SELECT id FROM developer_requests")) {
      events.push("rate_limit_read");
      return [[]];
    }
    if (queryText.includes("INSERT INTO developer_requests")) {
      events.push("request_insert");
      return [[]];
    }
    if (queryText.includes("SELECT user_id FROM staff_profiles")) {
      events.push("admins_read_after_request_commit");
      return [[{ user_id: new Uuid(USER_ID) }]];
    }
    if (queryText.includes("SELECT friend_requests, friend_accepted")) {
      events.push("admin_preferences_read");
      return [[{
        friend_requests: true, friend_accepted: true, messages: true,
        developer_replies: true, admin_bug_reports: true, push_enabled: true,
      }]];
    }
    if (queryText.includes("INSERT INTO notifications")) {
      events.push("admin_notification_insert");
      return [[]];
    }
    if (queryText.includes("INSERT INTO push_delivery_outbox")) {
      events.push("admin_push_outbox_insert");
      return [[]];
    }
    throw new Error("Unexpected query: " + queryText);
  };
  const sql = (strings, ...values) => execute(strings, values);
  sql.begin = async (_options, callback) => {
    events.push("transaction_begin");
    const result = await callback(sql);
    events.push("transaction_commit");
    return result;
  };

  const repository = createYdbSupportRepository(sql);
  const result = await repository.submitRequest({
    category: "bug", topic: "Ошибка на странице входа",
    description: "Кнопка входа не отвечает после отправки формы.",
  }, { userId: USER_ID });

  assert.equal(result.success, true);
  assert.equal(result.request.status, "new");
  assert.equal(result.admin_notifications_queued, 1);
  const requestInsert = events.indexOf("request_insert");
  const firstCommit = events.indexOf("transaction_commit");
  const adminsRead = events.indexOf("admins_read_after_request_commit");
  const notificationInsert = events.indexOf("admin_notification_insert");
  const outboxInsert = events.indexOf("admin_push_outbox_insert");
  assert.ok(requestInsert >= 0);
  assert.ok(firstCommit > requestInsert, "support request transaction must commit before admin notification work");
  assert.ok(adminsRead > firstCommit, "admin lookup must start after support request commit");
  assert.ok(notificationInsert > adminsRead);
  assert.ok(outboxInsert > notificationInsert);
  assert.equal(events.filter(item => item === "transaction_begin").length, 2);
  assert.equal(events.filter(item => item === "transaction_commit").length, 2);
});


test("admin support list uses indexed request reads and bounded participant profile batches", async () => {
  const requestIds = [
    "00000000-0000-4000-8000-000000000011",
    "00000000-0000-4000-8000-000000000012",
  ];
  const participantIds = [
    "00000000-0000-4000-8000-000000000021",
    "00000000-0000-4000-8000-000000000022",
  ];
  const calls = [];
  const execute = async (strings, values) => {
    const queryText = strings.join(" $ ");
    calls.push({ queryText, values });
    if (queryText.includes("SELECT role, is_active FROM staff_profiles")) {
      return [[{ role: "admin", is_active: true }]];
    }
    if (queryText.includes("FROM developer_requests VIEW idx_developer_requests_created")) {
      return [[
        { id: new Uuid(requestIds[0]), participant_id: new Uuid(participantIds[0]), category: "bug", topic: "Bug one", description: "Description one", attachment_url: null, status: "new", admin_note: null, created_at: new Date(), updated_at: new Date() },
        { id: new Uuid(requestIds[1]), participant_id: new Uuid(participantIds[1]), category: "question", topic: "Question two", description: "Description two", attachment_url: null, status: "new", admin_note: null, created_at: new Date(), updated_at: new Date() },
      ]];
    }
    if (queryText.includes("FROM participants") && queryText.includes("WHERE id =")) {
      const id = String(values[0]);
      return id === participantIds[0]
        ? [[{ id: new Uuid(participantIds[0]), full_name: "Test One", nickname: "one", username: "test-one" }]]
        : [[{ id: new Uuid(participantIds[1]), full_name: "Test Two", nickname: "two", username: "test-two" }]];
    }
    if (queryText.includes("FROM developer_request_replies") && queryText.includes("WHERE request_id =")) {
      const id = String(values[0]);
      return id === requestIds[0] ? [[
        { id: new Uuid("00000000-0000-4000-8000-000000000031"), request_id: new Uuid(requestIds[0]), author_id: new Uuid(USER_ID), author_role: "admin", message: "Reply", created_at: new Date() },
      ]] : [[]];
    }
    throw new Error("Unexpected query: " + queryText);
  };
  const sql = (strings, ...values) => execute(strings, values);
  sql.begin = async (_options, callback) => callback(sql);
  const repository = createYdbSupportRepository(sql);
  const result = await repository.listAdminRequests({}, { userId: USER_ID });

  assert.equal(result.requests.length, 2);
  assert.equal(result.participants.length, 2);
  assert.equal(result.participants[0].nickname, "one");
  assert.equal(result.participants[1].nickname, "two");
  assert.equal(result.replies.length, 1);
  assert.equal(calls.filter(call => call.queryText.includes("FROM developer_requests VIEW idx_developer_requests_created")).length, 1);
  assert.equal(calls.filter(call => call.queryText.includes("FROM participants") && call.queryText.includes("WHERE id =")).length, 2);
  assert.equal(calls.filter(call => call.queryText.includes("FROM developer_request_replies")).length, 2);
  assert.ok(calls.every(call => !call.queryText.includes(" IN ")));
});
test("daily support-count index read runs outside the serializable write transaction", async () => {
  const events = [];
  let insideTransaction = false;
  const execute = async (strings, values) => {
    const queryText = strings.join(" $ ");
    if (queryText.includes("SELECT id FROM developer_requests")) {
      events.push({ queryText, insideTransaction });
      return [[]];
    }
    if (queryText.includes("SELECT status FROM participants")) {
      events.push({ queryText, insideTransaction });
      return [[{ status: "active" }]];
    }
    if (queryText.includes("INSERT INTO developer_requests")) {
      events.push({ queryText, insideTransaction });
      return [[]];
    }
    throw new Error("Unexpected query: " + queryText);
  };
  const sql = (strings, ...values) => execute(strings, values);
  sql.begin = async (_options, callback) => {
    insideTransaction = true;
    try { return await callback(sql); }
    finally { insideTransaction = false; }
  };

  const repository = createYdbSupportRepository(sql);
  const result = await repository.submitRequest(input, { userId: USER_ID });
  assert.equal(result.success, true);

  const dailyCount = events.find(item => item.queryText.includes("SELECT id FROM developer_requests"));
  const participantRead = events.find(item => item.queryText.includes("SELECT status FROM participants"));
  const insert = events.find(item => item.queryText.includes("INSERT INTO developer_requests"));
  assert.equal(dailyCount.insideTransaction, false, "secondary-index count must not hold the write transaction open");
  assert.equal(participantRead.insideTransaction, true);
  assert.equal(insert.insideTransaction, true);
});
