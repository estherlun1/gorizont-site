import { Driver } from "@ydbjs/core";
import { AccessTokenCredentialsProvider } from "@ydbjs/auth/access-token";
import { query } from "@ydbjs/query";
import { Uuid } from "@ydbjs/value/primitive";
import { sendNotification } from "web-push";

const LEGACY_VAPID_PUBLIC_KEY = "BGByls8l4ilAjdfwrQ0csU-E_eZL6v_q0FOQQ7XDnZ1WShaP4xsELjra9yFx7AHu7AFMZ2kSKMB1XEQeL1vrJO0";
const VAPID_SUBJECT = "https://github.com/estherlun1/gorizont-site";
const MAX_ATTEMPTS = 8;
const BATCH_SIZE = 10;
const LEASE_MS = 10 * 60 * 1000;

function firstRow(result) { return result?.[0]?.[0] ?? null; }
function rows(result) { return result?.[0] ?? []; }
function asId(value) { return value == null ? null : String(value); }
function asText(value) {
  return value == null ? null
    : value instanceof Uint8Array ? new TextDecoder().decode(value)
    : String(value);
}
function toDate(value) {
  if (value == null) return null;
  const result = value instanceof Date ? value : new Date(value);
  return Number.isNaN(result.getTime()) ? null : result;
}

export function notificationPreferenceKey(type) {
  return ({
    friend_request: "friend_requests",
    friend_accepted: "friend_accepted",
    message: "messages",
    developer_reply: "developer_replies",
    admin_bug_report: "admin_bug_reports",
  })[type] ?? null;
}

export function retryDelayMs(attempts) {
  const count = Math.max(1, Math.floor(Number(attempts) || 1));
  return Math.min(60_000 * (2 ** (count - 1)), 60 * 60 * 1000);
}

export function isExpiredPushError(error) {
  const status = Number(error?.statusCode ?? error?.status);
  return status === 404 || status === 410;
}

function isPermanentPushError(error) {
  const status = Number(error?.statusCode ?? error?.status);
  return status >= 400 && status < 500 && status !== 404 &&
    status !== 408 && status !== 410 && status !== 425 && status !== 429;
}

async function runTransaction(sql, callback) {
  try {
    return await sql.begin(
      { isolation: "serializableReadWrite", idempotent: true },
      callback,
    );
  } catch (error) {
    const cause = error?.cause;
    if (cause && (cause.statusCode || typeof cause.code === "string")) throw cause;
    throw error;
  }
}

async function claimOutboxEntry(sql, notificationId, now) {
  const leaseUntil = new Date(now.getTime() + LEASE_MS);
  return runTransaction(sql, async tx => {
    const row = firstRow(await tx`
      SELECT status, attempts, next_attempt_at, lease_until
      FROM push_delivery_outbox
      WHERE notification_id = ${notificationId}
      LIMIT 1
    `);
    if (!row) return null;

    const status = asText(row.status);
    const nextAttempt = toDate(row.next_attempt_at);
    const lease = toDate(row.lease_until);
    if (["delivered", "skipped", "failed"].includes(status)) return null;
    if (status === "pending" && nextAttempt && nextAttempt > now) return null;
    if (status === "processing" && lease && lease > now) return null;

    const attempts = Number(row.attempts ?? 0) + 1;
    await tx`
      UPDATE push_delivery_outbox
      SET status = ${"processing"}, attempts = ${attempts},
          lease_until = ${leaseUntil}, updated_at = ${now}
      WHERE notification_id = ${notificationId}
    `;
    return { attempts };
  });
}

async function finishOutboxEntry(sql, notificationId, status, now) {
  await sql`
    UPDATE push_delivery_outbox
    SET status = ${status}, lease_until = NULL, last_error = NULL, updated_at = ${now}
    WHERE notification_id = ${notificationId}
  `;
}

async function retryOutboxEntry(sql, notificationId, attempts, now, label, permanent = false) {
  if (permanent || attempts >= MAX_ATTEMPTS) {
    await sql`
      UPDATE push_delivery_outbox
      SET status = ${"failed"}, lease_until = NULL,
          last_error = ${label.slice(0, 300)}, updated_at = ${now}
      WHERE notification_id = ${notificationId}
    `;
    return "failed";
  }
  const nextAttempt = new Date(now.getTime() + retryDelayMs(attempts));
  await sql`
    UPDATE push_delivery_outbox
    SET status = ${"pending"}, next_attempt_at = ${nextAttempt},
        lease_until = NULL, last_error = ${label.slice(0, 300)}, updated_at = ${now}
    WHERE notification_id = ${notificationId}
  `;
  return "retried";
}

async function setPushDisabled(sql, userId, now) {
  await sql`
    UPDATE notification_preferences
    SET push_enabled = ${false}, updated_at = ${now}
    WHERE user_id = ${userId}
  `;
}

async function deliverOne(sql, notificationId, {
  sendPush, vapidPublicKey, vapidPrivateKey, now,
}) {
  const notice = firstRow(await sql`
    SELECT id, user_id, type, title, body, link
    FROM notifications WHERE id = ${notificationId} LIMIT 1
  `);
  if (!notice) {
    await finishOutboxEntry(sql, notificationId, "skipped", now);
    return { status: "skipped", sent: 0, expired: 0 };
  }

  const userId = new Uuid(asId(notice.user_id));
  const preferenceKey = notificationPreferenceKey(asText(notice.type));
  if (!preferenceKey) {
    await finishOutboxEntry(sql, notificationId, "skipped", now);
    return { status: "skipped", sent: 0, expired: 0 };
  }

  const preferences = firstRow(await sql`
    SELECT friend_requests, friend_accepted, messages, developer_replies,
           admin_bug_reports, push_enabled
    FROM notification_preferences WHERE user_id = ${userId} LIMIT 1
  `);
  if (!preferences || preferences.push_enabled !== true ||
      preferences[preferenceKey] !== true) {
    await finishOutboxEntry(sql, notificationId, "skipped", now);
    return { status: "skipped", sent: 0, expired: 0 };
  }

  const subscriptions = rows(await sql`
    SELECT id, endpoint, p256dh, auth
    FROM push_subscriptions WHERE user_id = ${userId}
  `);
  if (!subscriptions.length) {
    await setPushDisabled(sql, userId, now);
    await finishOutboxEntry(sql, notificationId, "skipped", now);
    return { status: "skipped", sent: 0, expired: 0 };
  }

  const payload = JSON.stringify({
    title: asText(notice.title) || "Горизонт",
    body: asText(notice.body) || "У тебя новое уведомление",
    url: asText(notice.link) || "./index.html",
    tag: asId(notice.id),
  });
  const vapidDetails = {
    subject: VAPID_SUBJECT,
    publicKey: vapidPublicKey,
    privateKey: vapidPrivateKey,
  };

  let sent = 0;
  let expired = 0;
  let permanentError = null;
  let transientError = null;
  for (const subscription of subscriptions) {
    const target = {
      endpoint: asText(subscription.endpoint),
      keys: {
        p256dh: asText(subscription.p256dh),
        auth: asText(subscription.auth),
      },
    };
    try {
      await sendPush(target, payload, {
        vapidDetails,
        TTL: 24 * 60 * 60,
        urgency: "normal",
      });
      sent += 1;
    } catch (error) {
      if (isExpiredPushError(error)) {
        await sql`
          DELETE FROM push_subscriptions WHERE id = ${new Uuid(asId(subscription.id))}
        `;
        expired += 1;
      } else if (isPermanentPushError(error)) {
        permanentError ??= error;
      } else {
        transientError ??= error;
      }
    }
  }

  if (transientError) {
    const status = Number(transientError?.statusCode ?? transientError?.status) || 0;
    return {
      status: "retry", sent, expired,
      error: status ? "push_delivery_http_" + status : "push_delivery_network_error",
    };
  }
  if (permanentError) {
    const status = Number(permanentError?.statusCode ?? permanentError?.status) || 0;
    return {
      status: "permanent_error", sent, expired,
      error: status ? "push_delivery_http_" + status : "push_delivery_failed",
    };
  }
  if (sent === 0 && expired > 0) {
    const remaining = rows(await sql`
      SELECT id FROM push_subscriptions WHERE user_id = ${userId}
    `);
    if (remaining.length === 0) await setPushDisabled(sql, userId, now);
  }
  await finishOutboxEntry(sql, notificationId, "delivered", now);
  return { status: "delivered", sent, expired };
}

export async function processPushOutbox({
  sql, sendPush = sendNotification,
  vapidPublicKey = LEGACY_VAPID_PUBLIC_KEY,
  vapidPrivateKey, clock = () => new Date(),
  batchSize = BATCH_SIZE,
} = {}) {
  if (typeof sql !== "function" || typeof sql.begin !== "function") {
    throw new TypeError("A configured YDB SQL client is required");
  }
  if (typeof vapidPrivateKey !== "string" || !vapidPrivateKey.trim()) {
    throw new Error("VAPID private key is not configured");
  }
  const now = clock();
  const due = rows(await sql`
    SELECT notification_id
    FROM push_delivery_outbox
    WHERE (status = ${"pending"} AND next_attempt_at <= ${now})
       OR (status = ${"processing"} AND lease_until <= ${now})
    ORDER BY created_at
    LIMIT ${batchSize}
  `);
  const summary = {
    scanned: due.length, claimed: 0, delivered: 0, skipped: 0,
    retried: 0, failed: 0, sent: 0, expired: 0,
  };

  for (const candidate of due) {
    const notificationId = new Uuid(asId(candidate.notification_id));
    const claim = await claimOutboxEntry(sql, notificationId, now);
    if (!claim) continue;
    summary.claimed += 1;

    try {
      const result = await deliverOne(sql, notificationId, {
        sendPush, vapidPublicKey, vapidPrivateKey, now,
      });
      summary.sent += result.sent;
      summary.expired += result.expired;
      if (result.status === "retry" || result.status === "permanent_error") {
        const outcome = await retryOutboxEntry(
          sql, notificationId, claim.attempts, now, result.error,
          result.status === "permanent_error",
        );
        summary[outcome] += 1;
      } else {
        summary[result.status] += 1;
      }
    } catch {
      const outcome = await retryOutboxEntry(
        sql, notificationId, claim.attempts, now, "push_delivery_internal_error",
      );
      summary[outcome] += 1;
    }
  }
  return summary;
}

export function createPushDeliveryHandler({
  DriverClass = Driver,
  queryFactory = query,
  CredentialsProviderClass = AccessTokenCredentialsProvider,
  sendPush = sendNotification,
  env = process.env,
  clock = () => new Date(),
} = {}) {
  return async function pushDeliveryHandler(_event, context) {
    const connectionString = env.YDB_CONNECTION_STRING;
    const privateKey = env.VAPID_PRIVATE_KEY;
    const iamToken = context?.token?.access_token;
    if (!connectionString || !iamToken || !privateKey) {
      throw new Error("Push delivery configuration is incomplete");
    }

    let driver;
    try {
      const credentialsProvider = new CredentialsProviderClass({ token: iamToken });
      driver = new DriverClass(connectionString, { credentialsProvider });
      await driver.ready();
      const sql = queryFactory(driver);
      return await processPushOutbox({
        sql, sendPush,
        vapidPublicKey: env.VAPID_PUBLIC_KEY || LEGACY_VAPID_PUBLIC_KEY,
        vapidPrivateKey: privateKey,
        clock,
      });
    } finally {
      try { await driver?.close(); } catch { /* Do not expose connection details. */ }
    }
  };
}

export const handler = createPushDeliveryHandler();
