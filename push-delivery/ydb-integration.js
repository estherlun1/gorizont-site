import assert from "node:assert/strict";
import { randomUUID, randomBytes } from "node:crypto";
import { Driver } from "@ydbjs/core";
import { EnvironCredentialsProvider } from "@ydbjs/auth/environ";
import { query } from "@ydbjs/query";
import { Uuid } from "@ydbjs/value/primitive";
import { processPushOutbox } from "./index.js";

const connectionString = process.env.YDB_CONNECTION_STRING;
if (!connectionString) throw new Error("YDB_CONNECTION_STRING is required");
if (!process.env.YDB_ACCESS_TOKEN_CREDENTIALS) throw new Error("YDB_ACCESS_TOKEN_CREDENTIALS is required");

const provider = new EnvironCredentialsProvider(connectionString);
const driver = new Driver(connectionString, {
  credentialsProvider: provider,
  secureOptions: provider.secureOptions,
});
const sql = query(driver);
const userId = new Uuid(randomUUID());
const notificationId = new Uuid(randomUUID());
const subscriptionId = new Uuid(randomUUID());
const endpoint = "https://fcm.googleapis.com/fcm/send/ci-" + randomBytes(12).toString("hex");
const now = new Date();
let driverReady = false;

try {
  await driver.ready();
  driverReady = true;
  console.log("progress: connected to isolated YDB");

  const pending = await sql`
    SELECT notification_id
    FROM push_delivery_outbox
    WHERE status = ${"pending"} OR status = ${"processing"}
    LIMIT 1
  `;
  assert.equal(pending?.[0]?.length ?? 0, 0,
    "The isolated push outbox must be empty before this focused test.");

  await sql`
    INSERT INTO notification_preferences
      (user_id, friend_requests, friend_accepted, messages, developer_replies,
       admin_bug_reports, push_enabled, updated_at)
    VALUES
      (${userId}, ${true}, ${true}, ${true}, ${true}, ${false}, ${true}, ${now})
  `;
  await sql`
    INSERT INTO notifications
      (id, user_id, actor_id, type, title, body, link, read_at, created_at)
    VALUES
      (${notificationId}, ${userId}, NULL, ${"friend_request"},
       ${"CI push delivery test"}, ${"A synthetic notification."},
       ${"./index.html?auth=login"}, NULL, ${now})
  `;
  await sql`
    INSERT INTO push_subscriptions
      (id, user_id, endpoint, p256dh, auth, user_agent, created_at, updated_at)
    VALUES
      (${subscriptionId}, ${userId}, ${endpoint}, ${"ci-p256dh-key"},
       ${"ci-auth-key"}, ${"YDB push integration test"}, ${now}, ${now})
  `;
  await sql`
    INSERT INTO push_delivery_outbox
      (notification_id, status, attempts, next_attempt_at, lease_until,
       last_error, created_at, updated_at)
    VALUES
      (${notificationId}, ${"pending"}, ${0}, ${new Date(now.getTime() - 1000)},
       NULL, NULL, ${now}, ${now})
  `;
  console.log("progress: synthetic notification, subscription and outbox row inserted");

  const sent = [];
  const summary = await processPushOutbox({
    sql,
    vapidPrivateKey: "synthetic-only-private-key",
    clock: () => new Date(now.getTime() + 1000),
    batchSize: 1,
    sendPush: async (subscription, payload, options) => {
      sent.push({
        endpoint: subscription.endpoint,
        payload: JSON.parse(payload),
        publicKey: options.vapidDetails.publicKey,
        privateKey: options.vapidDetails.privateKey,
      });
      return { statusCode: 201 };
    },
  });

  assert.equal(summary.scanned, 1);
  assert.equal(summary.claimed, 1);
  assert.equal(summary.delivered, 1);
  assert.equal(summary.sent, 1);
  assert.equal(sent.length, 1);
  assert.equal(sent[0].endpoint, endpoint);
  assert.equal(sent[0].payload.title, "CI push delivery test");
  assert.equal(sent[0].payload.tag, String(notificationId));

  const outboxRows = await sql`
    SELECT status, attempts, lease_until
    FROM push_delivery_outbox
    WHERE notification_id = ${notificationId}
    LIMIT 1
  `;
  assert.equal(outboxRows?.[0]?.[0]?.status, "delivered");
  assert.equal(Number(outboxRows[0][0].attempts), 1);
  const attemptRows = await sql`
    SELECT status, attempts
    FROM push_delivery_attempts
    WHERE notification_id = ${notificationId}
      AND subscription_id = ${subscriptionId}
    LIMIT 1
  `;
  assert.equal(attemptRows?.[0]?.[0]?.status, "delivered");
  assert.equal(Number(attemptRows[0][0].attempts), 1);
  console.log("progress: worker delivered the synthetic queue item and its device attempt");

  console.log(JSON.stringify({
    integration: "passed",
    synthetic_notification: true,
    real_ydb_outbox_claim: "passed",
    fake_push_sender_invoked: true,
    outbox_status_delivered: "passed",
    production_data_touched: false,
  }));
} finally {
  if (driverReady) {
    await sql`DELETE FROM push_delivery_attempts WHERE notification_id = ${notificationId}`;
    await sql`DELETE FROM push_delivery_outbox WHERE notification_id = ${notificationId}`;
    await sql`DELETE FROM push_subscriptions WHERE id = ${subscriptionId}`;
    await sql`DELETE FROM notifications WHERE id = ${notificationId}`;
    await sql`DELETE FROM notification_preferences WHERE user_id = ${userId}`;
    console.log("progress: synthetic push delivery fixtures cleaned");
  }
  await driver.close();
}
