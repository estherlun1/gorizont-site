import assert from "node:assert/strict";
import { randomUUID, randomBytes } from "node:crypto";
import { Driver } from "@ydbjs/core";
import { EnvironCredentialsProvider } from "@ydbjs/auth/environ";
import { query } from "@ydbjs/query";
import { Uuid } from "@ydbjs/value/primitive";
import { createYdbSupportRepository } from "./ydb-support-repository.js";
import { createYdbNotificationsRepository } from "./ydb-notifications-repository.js";
import { createYdbSocialRepository } from "./ydb-social-repository.js";

function queryLabel(strings) {
  const text = strings.join(" ").replace(/\s+/g, " ").trim();
  const match = text.match(/^(SELECT|INSERT INTO|UPDATE|UPSERT INTO|DELETE FROM)\s+([A-Za-z_][A-Za-z0-9_]*)/i);
  return match ? match[1].toUpperCase() + " " + match[2] : "YDB statement";
}

function traceSql(base, scope = "YDB") {
  const timeoutMs = Math.max(20_000, Number(process.env.YDB_QUERY_TIMEOUT_MS) || 20_000);
  const traceQuery = (statement, label) => {
    if (!statement || typeof statement.timeout !== "function") return statement;
    // @ydbjs/query also emits an "error" event on timeout. Attach a listener so
    // the handled promise rejection does not become an unhandled EventEmitter error.
    statement.on?.("error", () => {});
    return statement.timeout(timeoutMs).then(
      result => {
        console.log("progress: completed " + scope + " " + label);
        return result;
      },
      error => {
        console.error("YDB query failed or timed out:", scope, label, {
          code: error?.code, statusCode: error?.statusCode,
          causeCode: error?.cause?.code, message: error?.message,
        });
        throw error;
      },
    );
  };
  const execute = (makeStatement, label, attempt = 0, allowRetry = true) =>
    traceQuery(makeStatement(), label).catch(async error => {
      const retryable = /^(SELECT|DELETE FROM)\\b/i.test(label) && /timeout/i.test(String(error?.message || error));
      if (!allowRetry || !retryable || attempt >= 2) throw error;
      console.warn("retrying idempotent YDB query:", scope, label, "attempt", attempt + 1);
      await new Promise(resolve => setTimeout(resolve, 500 * (attempt + 1)));
      return execute(makeStatement, label, attempt + 1, allowRetry);
    });
  const traced = (strings, ...values) => {
    const label = queryLabel(strings);
    console.log("progress: " + scope + " " + label);
    return execute(() => base(strings, ...values), label);
  };
  traced.begin = (options, callback) => {
    console.log("progress: " + scope + " transaction begin");
    return base.begin(options, async tx => {
      const tracedTransaction = (strings, ...values) => {
        const label = "transaction " + queryLabel(strings);
        console.log("progress: " + scope + " " + label);
        return traceQuery(tx(strings, ...values), label);
      };
      return callback(tracedTransaction);
    });
  };
  return traced;
}

const connectionString = process.env.YDB_CONNECTION_STRING;
if (!connectionString) throw new Error("YDB_CONNECTION_STRING is required");
if (!process.env.YDB_ACCESS_TOKEN_CREDENTIALS) throw new Error("YDB_ACCESS_TOKEN_CREDENTIALS is required");

const provider = new EnvironCredentialsProvider(connectionString);
const driver = new Driver(connectionString, {
  credentialsProvider: provider,
  secureOptions: provider.secureOptions,
});
const sql = traceSql(query(driver), "YDB");
const participants = [
  { id: randomUUID(), username: "ci_social_" + randomBytes(6).toString("hex"), nickname: "CI Social A " + randomBytes(4).toString("hex"), name: "CI Social Participant A" },
  { id: randomUUID(), username: "ci_social_" + randomBytes(6).toString("hex"), nickname: "CI Social B " + randomBytes(4).toString("hex"), name: "CI Social Participant B" },
  { id: randomUUID(), username: "ci_social_admin_" + randomBytes(6).toString("hex"), nickname: "CI Social Admin " + randomBytes(4).toString("hex"), name: "CI Social Admin" },
].map(item => ({ ...item, uuid: new Uuid(item.id), normalized: item.nickname.toLocaleLowerCase("ru-RU").replace(/[^a-zа-яё0-9]/g, "") }));
const requestIds = [];
let driverReady = false;
let concurrencyDriver = null;
const pushEndpoint = "https://fcm.googleapis.com/fcm/send/ci-" + randomBytes(12).toString("hex");

async function createParticipant(item, staff = false) {
  const createdAt = new Date();
  await sql`
    INSERT INTO accounts
      (user_id, username, password_hash, password_hash_scheme, auth_state,
       must_reset_password, created_at, password_changed_at)
    VALUES (
      ${item.uuid}, ${item.username}, ${Buffer.from("synthetic-test-only", "utf8")},
      ${"bcrypt"}, ${"active"}, ${false}, ${createdAt}, ${createdAt}
    )
  `;
  await sql`
    INSERT INTO participants
      (id, full_name, nickname, username, status, created_at,
       must_change_password, temporary_password_expires_at,
       temporary_password_claimed_at, avatar_url, avatar_config, access_role)
    VALUES (
      ${item.uuid}, ${item.name}, ${item.nickname}, ${item.username}, ${"active"},
      ${createdAt}, ${false}, NULL, NULL, NULL, ${"{}"}, ${"participant"}
    )
  `;
  await sql`
    INSERT INTO auth_identity_keys (identity_type, normalized_value, user_id, created_at)
    VALUES (${"username"}, ${item.username}, ${item.uuid}, ${createdAt})
  `;
  await sql`
    INSERT INTO auth_identity_keys (identity_type, normalized_value, user_id, created_at)
    VALUES (${"nickname"}, ${item.normalized}, ${item.uuid}, ${createdAt})
  `;
  await sql`
    INSERT INTO notification_preferences
      (user_id, friend_requests, friend_accepted, messages, developer_replies,
       admin_bug_reports, push_enabled, updated_at)
    VALUES
      (${item.uuid}, ${true}, ${true}, ${true}, ${true}, ${staff}, ${true}, ${createdAt})
  `;
  if (staff) {
    await sql`
      INSERT INTO staff_profiles (user_id, display_name, role, is_active, created_at)
      VALUES (${item.uuid}, ${"CI Social Admin"}, ${"admin"}, ${true}, ${createdAt})
    `;
  }
}

function textValue(value) {
  return value == null ? null : value instanceof Uint8Array ? new TextDecoder().decode(value) : String(value);
}

async function deleteRepliesForRequest(requestId) {
  // Use the request-leading index for discovery, then delete each reply by its
  // primary key. A direct DELETE ... WHERE request_id scans the whole replies
  // table and can time out as synthetic fixtures accumulate.
  const replyRows = (await sql`
    SELECT id FROM developer_request_replies VIEW idx_developer_request_replies_request_created
    WHERE request_id = ${requestId}
  `)?.[0] ?? [];
  for (const reply of replyRows) {
    await sql`DELETE FROM developer_request_replies WHERE id = ${new Uuid(textValue(reply.id))}`;
  }
}

async function cleanupParticipant(userId) {
  const requestRows = (await sql`SELECT id FROM developer_requests VIEW idx_developer_requests_participant_created WHERE participant_id = ${userId}`)?.[0] ?? [];
  for (const request of requestRows) {
    const requestId = new Uuid(textValue(request.id));
    await deleteRepliesForRequest(requestId);
    await sql`DELETE FROM developer_requests WHERE id = ${requestId}`;
  }
  await sql`DELETE FROM friend_requests WHERE sender_id = ${userId} OR recipient_id = ${userId}`;
  await sql`DELETE FROM participant_friends WHERE user_low = ${userId} OR user_high = ${userId}`;
  await sql`DELETE FROM nickname_moderation_log WHERE participant_id = ${userId} OR actor_id = ${userId}`;
  const notificationRows = (await sql`
    SELECT id FROM notifications WHERE user_id = ${userId} OR actor_id = ${userId}
  `)?.[0] ?? [];
  for (const notification of notificationRows) {
    await sql`DELETE FROM push_delivery_outbox WHERE notification_id = ${new Uuid(String(notification.id))}`;
  }
  await sql`DELETE FROM notifications WHERE user_id = ${userId} OR actor_id = ${userId}`;
  await sql`DELETE FROM push_subscriptions WHERE user_id = ${userId}`;
  await sql`DELETE FROM notification_preferences WHERE user_id = ${userId}`;
  await sql`DELETE FROM auth_sessions WHERE user_id = ${userId}`;
  await sql`DELETE FROM auth_identity_keys WHERE user_id = ${userId}`;
  await sql`DELETE FROM staff_profiles WHERE user_id = ${userId}`;
  await sql`DELETE FROM participants WHERE id = ${userId}`;
  await sql`DELETE FROM accounts WHERE user_id = ${userId}`;
}

async function cleanupStaleSocialFixtures() {
  const accountRows = (await sql`SELECT user_id, username FROM accounts`)?.[0] ?? [];
  const allowedNames = new Set([
    "CI Social Participant A", "CI Social Participant B", "CI Social Admin",
  ]);
  let removed = 0;
  for (const account of accountRows) {
    const username = textValue(account.username) ?? "";
    if (!username.startsWith("ci_social_")) continue;
    const id = new Uuid(String(account.user_id));
    const person = (await sql`SELECT full_name FROM participants WHERE id = ${id} LIMIT 1`)?.[0]?.[0];
    if (!allowedNames.has(textValue(person?.full_name))) continue;
    await cleanupParticipant(id);
    removed += 1;
  }
  if (removed) console.log("progress: removed " + removed + " stale CI social fixtures");
}

async function assertPushOutboxEntry(userId, type) {
  const noticeRows = (await sql`
    SELECT id FROM notifications WHERE user_id = ${userId} AND type = ${type}
    ORDER BY created_at DESC LIMIT 1
  `)?.[0] ?? [];
  assert.ok(noticeRows.length, "expected notification " + type + " for " + userId);
  const outboxRows = (await sql`
    SELECT notification_id, status FROM push_delivery_outbox
    WHERE notification_id = ${new Uuid(String(noticeRows[0].id))} LIMIT 1
  `)?.[0] ?? [];
  assert.equal(outboxRows.length, 1, "push outbox entry should be created for " + type);
  assert.equal(outboxRows[0].status, "pending");
}

async function cleanup() {
  for (const item of participants) await cleanupParticipant(item.uuid);
  // Keep an explicit fallback for requests captured during the test; indexed
  // reply lookup is idempotent if cleanupParticipant already removed them.
  for (const id of requestIds) {
    await deleteRepliesForRequest(id);
    await sql`DELETE FROM developer_requests WHERE id = ${id}`;
  }
}

try {
  await driver.ready();
  driverReady = true;
  console.log("progress: connected to isolated YDB");
  await cleanupStaleSocialFixtures();
  await createParticipant(participants[0]);
  await createParticipant(participants[1]);
  await createParticipant(participants[2], true);
  console.log("progress: synthetic participant and admin fixtures created");

  const support = createYdbSupportRepository(sql);
  const notifications = createYdbNotificationsRepository(sql);
  const social = createYdbSocialRepository(sql);

  const search = await social.searchFriends(
    { query: participants[0].nickname.slice(0, 10) }, { userId: participants[1].id },
  );
  assert.ok(search.results.some(item => item.id === participants[0].id));

  const concurrentProvider = new EnvironCredentialsProvider(connectionString);
  concurrencyDriver = new Driver(connectionString, {
    credentialsProvider: concurrentProvider,
    secureOptions: concurrentProvider.secureOptions,
  });
  await concurrencyDriver.ready();
  const concurrentSocial = createYdbSocialRepository(query(concurrencyDriver));
  const sends = await Promise.allSettled([
    social.sendFriendRequest({ participant_id: participants[1].id }, { userId: participants[0].id }),
    concurrentSocial.sendFriendRequest({ participant_id: participants[1].id }, { userId: participants[0].id }),
  ]);
  const winners = sends.filter(item => item.status === "fulfilled");
  assert.equal(winners.length, 1, "one pair can only have one pending friend request");
  const friendRequestId = winners[0].value.request_id;
  requestIds.push(new Uuid(friendRequestId));

  await assert.rejects(
    social.sendFriendRequest({ participant_id: participants[0].id }, { userId: participants[1].id }),
    { statusCode: 409 },
  );
  const incoming = await social.listFriendRequests({ direction: "incoming" }, { userId: participants[1].id });
  assert.ok(incoming.results.some(item => item.id === friendRequestId));
  const outgoing = await social.listFriendRequests({ direction: "outgoing" }, { userId: participants[0].id });
  assert.ok(outgoing.results.some(item => item.id === friendRequestId));

  await assert.rejects(
    social.respondFriendRequest({ request_id: friendRequestId, accept: true }, { userId: participants[0].id }),
    { statusCode: 404 },
  );
  const accepted = await social.respondFriendRequest(
    { request_id: friendRequestId, accept: true }, { userId: participants[1].id },
  );
  assert.equal(accepted.status, "accepted");

  const friendsA = await social.listFriends({}, { userId: participants[0].id });
  const friendsB = await social.listFriends({}, { userId: participants[1].id });
  assert.ok(friendsA.results.some(item => item.id === participants[1].id));
  assert.ok(friendsB.results.some(item => item.id === participants[0].id));

  const profile = await social.getFriendProgress(
    { participant_id: participants[1].id }, { userId: participants[0].id },
  );
  assert.equal(profile.person.id, participants[1].id);
  await assert.rejects(
    social.getFriendProgress({ participant_id: participants[1].id }, { userId: participants[2].id }),
    { statusCode: 403 },
  );

  const received = await notifications.listOwnNotifications({}, { userId: participants[1].id });
  assert.ok(received.notifications.some(item => item.type === "friend_request"));
  const senderNotice = await notifications.listOwnNotifications({}, { userId: participants[0].id });
  assert.ok(senderNotice.notifications.some(item => item.type === "friend_accepted"));
  await assertPushOutboxEntry(participants[1].uuid, "friend_request");
  await assertPushOutboxEntry(participants[0].uuid, "friend_accepted");
  console.log("progress: friend request, acceptance, reciprocal lists, protected profile and notices passed");

  console.log("progress: submitting bug report");
  const submitted = await support.submitRequest({
    category: "bug", topic: "CI synthetic support request",
    description: "An isolated integration test checks the support workflow.",
    attachment_url: "https://disk.yandex.ru/d/ci-fixture",
  }, { userId: participants[0].id });
  requestIds.push(new Uuid(submitted.request.id));
  console.log("progress: bug report persisted; admin notifications queued=" + submitted.admin_notifications_queued);
  console.log("progress: submitting question without attachment");
  const noAttachment = await support.submitRequest({
    category: "question", topic: "CI request without attachment",
    description: "An isolated test confirms that an attachment is optional.",
  }, { userId: participants[0].id });
  requestIds.push(new Uuid(noAttachment.request.id));
  assert.equal(noAttachment.request.attachment_url, null);
  console.log("progress: listing participant support requests");
  const own = await support.listOwnRequests({}, { userId: participants[0].id });
  assert.ok(own.requests.some(item => item.id === submitted.request.id));
  console.log("progress: listing admin support requests");
  const adminList = await support.listAdminRequests({}, { userId: participants[2].id });
  assert.ok(adminList.requests.some(item => item.id === submitted.request.id));
  assert.ok(adminList.requests.every(item =>
    typeof item.id === "string" && /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i.test(item.id),
  ), "admin support list must return complete request UUIDs from the indexed YDB read");
  const adminRequestIds = new Set(adminList.requests.map(item => item.id));
  assert.ok(adminList.replies.every(item => adminRequestIds.has(item.request_id)),
    "admin reply batches must only contain replies for listed requests");
  await assertPushOutboxEntry(participants[2].uuid, "admin_bug_report");
  await assert.rejects(
    support.listAdminRequests({}, { userId: participants[0].id }),
    { code: "FORBIDDEN" },
  );

  console.log("progress: updating support request as admin");
  const updated = await support.updateRequest({
    request_id: submitted.request.id, status: "in_progress",
    admin_note: "Тестовая заметка администрации.",
  }, { userId: participants[2].id });
  assert.equal(updated.request.status, "in_progress");
  assert.equal(updated.request.admin_note, "Тестовая заметка администрации.");

  console.log("progress: replying to support request as admin");
  const reply = await support.replyToRequest({
    request_id: submitted.request.id, message: "Тестовый ответ администратора.",
  }, { userId: participants[2].id });
  assert.equal(reply.reply.author_role, "admin");
  const afterReply = await support.listOwnRequests({}, { userId: participants[0].id });
  assert.ok(afterReply.replies.some(item => item.message === "Тестовый ответ администратора."));
  await assertPushOutboxEntry(participants[0].uuid, "developer_reply");
  const participantUnread = await notifications.unreadCount({}, { userId: participants[0].id });
  assert.equal(participantUnread.success, true);
  assert.ok(participantUnread.unread_count >= 2,
    "participant unread count should include the accepted-friend and admin-reply notices");
  const adminUnread = await notifications.unreadCount({}, { userId: participants[2].id });
  assert.ok(adminUnread.unread_count >= 1,
    "admin unread count should include the bug-report notice");
  console.log("progress: support request, admin note, reply, push outbox and unread counts passed");

  const keys = { p256dh: "p256dh-example-key-1234567890", auth: "auth-example-key-1234567890" };
  console.log("progress: saving push subscription");
  const saved = await notifications.savePushSubscription({
    endpoint: pushEndpoint, keys, user_agent: "YDB social integration test",
  }, { userId: participants[0].id });
  assert.equal(saved.push_enabled, true);
  await assert.rejects(
    notifications.savePushSubscription({ endpoint: pushEndpoint, keys }, { userId: participants[1].id }),
    { statusCode: 409 },
  );
  console.log("progress: removing push subscription");
  const removed = await notifications.removePushSubscription(
    { endpoint: pushEndpoint }, { userId: participants[0].id },
  );
  assert.equal(removed.push_enabled, false);
  console.log("progress: push subscription save, ownership and remove passed");

  console.log(JSON.stringify({
    integration: "passed",
    synthetic_participants: 3,
    friend_requests_and_acceptance: "passed",
    protected_friend_profile: "passed",
    support_update_and_reply: "passed",
    bug_report_push_outbox: "passed",
    developer_reply_push_outbox: "passed",
    participant_unread_count: "passed",
    admin_unread_count: "passed",
    push_subscription_save_remove: "passed",
    production_data_touched: false,
  }));
} finally {
  try {
    if (driverReady) {
      await cleanup();
      console.log("progress: synthetic fixtures cleaned");
    }
  } finally {
    try {
      await concurrencyDriver?.close();
    } finally {
      await driver.close();
    }
  }
}
