import { randomUUID } from "node:crypto";
import { Uuid, Text, TextType } from "@ydbjs/value/primitive";
import { Optional } from "@ydbjs/value/optional";

function firstRow(result) { return result?.[0]?.[0] ?? null; }
function rows(result) { return result?.[0] ?? []; }
function asId(value) { return value == null ? null : String(value); }
function asText(value) { return value == null ? null : value instanceof Uint8Array ? new TextDecoder().decode(value) : String(value); }
function isUuid(value) {
  return typeof value === "string" &&
    /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i.test(value);
}
function fail(message, statusCode) { throw Object.assign(new Error(message), { statusCode }); }

async function runTransaction(sql, callback) {
  try {
    return await sql.begin({ isolation: "serializableReadWrite", idempotent: true }, callback);
  } catch (error) {
    const cause = error?.cause;
    if (cause && (cause.statusCode || typeof cause.code === "string")) throw cause;
    throw error;
  }
}
function userIdOf(principal) {
  if (!principal || !isUuid(principal.userId)) fail("Требуется войти в аккаунт.", 401);
  return new Uuid(principal.userId);
}
async function requireActiveAdmin(tx, userId) {
  const staff = firstRow(await tx`
    SELECT role, is_active FROM staff_profiles WHERE user_id = ${userId} LIMIT 1
  `);
  if (!staff || staff.is_active !== true || staff.role !== "admin") fail("Недостаточно прав.", 403);
}

const DEFAULTS = Object.freeze({
  friend_requests: true,
  friend_accepted: true,
  messages: true,
  developer_replies: true,
  admin_bug_reports: false,
  password_reset_requests: false,
  push_enabled: false,
});
const PREFERENCE_KEYS = Object.keys(DEFAULTS);
const PUSH_HOSTS = new Set([
  "fcm.googleapis.com", "android.googleapis.com",
  "push.services.mozilla.com", "updates.push.services.mozilla.com",
  "autopush.prod.mozaws.net", "web.push.apple.com", "push.yandex.ru",
]);

function mapPreferences(row) {
  const result = {};
  for (const key of PREFERENCE_KEYS) result[key] = row[key] === true;
  result.updated_at = row.updated_at ?? null;
  return result;
}

async function ensurePreferences(tx, userId) {
  let prefs = firstRow(await tx`
    SELECT friend_requests, friend_accepted, messages, developer_replies,
           admin_bug_reports, password_reset_requests, push_enabled, updated_at
    FROM notification_preferences WHERE user_id = ${userId} LIMIT 1
  `);
  if (prefs) return prefs;
  const now = new Date();
  await tx`
    INSERT INTO notification_preferences (
      user_id, friend_requests, friend_accepted, messages, developer_replies,
      admin_bug_reports, password_reset_requests, push_enabled, updated_at
    ) VALUES (
      ${userId}, ${DEFAULTS.friend_requests}, ${DEFAULTS.friend_accepted},
      ${DEFAULTS.messages}, ${DEFAULTS.developer_replies},
      ${DEFAULTS.admin_bug_reports}, ${DEFAULTS.password_reset_requests}, ${DEFAULTS.push_enabled}, ${now}
    )
  `;
  return firstRow(await tx`
    SELECT friend_requests, friend_accepted, messages, developer_replies,
           admin_bug_reports, password_reset_requests, push_enabled, updated_at
    FROM notification_preferences WHERE user_id = ${userId} LIMIT 1
  `);
}

function validateEndpoint(value) {
  const endpoint = typeof value === "string" ? value.trim() : "";
  let url;
  try { url = new URL(endpoint); } catch { fail("Не удалось проверить push-подписку браузера.", 400); }
  const host = url.hostname.toLowerCase();
  const allowed = PUSH_HOSTS.has(host) ||
    host.endsWith(".notify.windows.com") ||
    host.endsWith(".wns.windows.com") ||
    host.endsWith(".push.services.mozilla.com");
  if (endpoint.length > 2048 || url.protocol !== "https:" || !allowed ||
      url.username || url.password || (url.port && url.port !== "443")) {
    fail("Адрес push-сервера браузера не поддерживается.", 400);
  }
  return endpoint;
}

function safeSubscription(input) {
  const endpoint = validateEndpoint(input?.endpoint);
  const keys = input?.keys ?? {};
  const p256dh = typeof keys.p256dh === "string" ? keys.p256dh : input?.p256dh;
  const auth = typeof keys.auth === "string" ? keys.auth : input?.auth;
  const validKey = value => typeof value === "string" &&
    value.length >= 16 && value.length <= 256 &&
    /^[A-Za-z0-9_-]+={0,2}$/.test(value);
  if (!validKey(p256dh) || !validKey(auth)) fail("Браузер прислал неполные данные push-подписки.", 400);
  const userAgent = input?.user_agent == null ? null : String(input.user_agent);
  if (userAgent != null && userAgent.length > 500) fail("Сведения о браузере слишком длинные.", 400);
  return { endpoint, p256dh, auth, userAgent };
}

export function createYdbNotificationsRepository(sql) {
  if (typeof sql !== "function" || typeof sql.begin !== "function") {
    throw new TypeError("A YDB SQL client is required");
  }

  return {
    async unreadCount(_input = {}, principal) {
      const userId = userIdOf(principal);
      const result = await sql`
        SELECT COUNT(*) AS unread_count
        FROM notifications VIEW idx_notifications_user_created WHERE user_id = ${userId} AND read_at IS NULL
      `;
      return {
        success: true,
        unread_count: Number(firstRow(result)?.unread_count ?? 0),
      };
    },

    async listOwnNotifications(_input = {}, principal) {
      const userId = userIdOf(principal);
      const [listResult, countResult] = await Promise.all([
        sql`
          SELECT id, type, title, body, link, read_at, created_at
          FROM notifications VIEW idx_notifications_user_created WHERE user_id = ${userId}
          ORDER BY created_at DESC LIMIT 30
        `,
        sql`
          SELECT COUNT(*) AS unread_count FROM notifications VIEW idx_notifications_user_created
          WHERE user_id = ${userId} AND read_at IS NULL
        `,
      ]);
      return {
        success: true,
        notifications: rows(listResult).map(row => ({
          id: asId(row.id), type: asText(row.type), title: asText(row.title),
          body: asText(row.body) ?? "", link: asText(row.link),
          read_at: row.read_at ?? null, created_at: row.created_at,
        })),
        unread_count: Number(firstRow(countResult)?.unread_count ?? 0),
      };
    },

    async markNotificationRead(input, principal) {
      const userId = userIdOf(principal);
      if (!isUuid(input?.notification_id)) fail("Не удалось определить уведомление.", 400);
      const notificationId = new Uuid(input.notification_id);
      return runTransaction(sql, async tx => {
        const existing = firstRow(await tx`
          SELECT read_at FROM notifications
          WHERE id = ${notificationId} AND user_id = ${userId} LIMIT 1
        `);
        if (!existing || existing.read_at != null) return { success: true, updated: false };
        await tx`
          UPDATE notifications SET read_at = ${new Date()}
          WHERE id = ${notificationId} AND user_id = ${userId}
        `;
        return { success: true, updated: true };
      });
    },

    async markAllNotificationsRead(_input = {}, principal) {
      const userId = userIdOf(principal);
      return runTransaction(sql, async tx => {
        const unreadCount = Number(firstRow(await tx`
          SELECT COUNT(*) AS unread_count
          FROM notifications VIEW idx_notifications_user_created
          WHERE user_id = ${userId} AND read_at IS NULL
        `)?.unread_count ?? 0);
        if (unreadCount > 0) {
          const readAt = new Date();
          await tx`
            $to_update = (
              SELECT id, ${readAt} AS read_at
              FROM notifications VIEW idx_notifications_user_created
              WHERE user_id = ${userId} AND read_at IS NULL
            );
            UPDATE notifications ON SELECT * FROM $to_update;
          `;
        }
        return { success: true, updated_count: unreadCount };
      });
    },

    async getPreferences(_input = {}, principal) {
      const userId = userIdOf(principal);
      return runTransaction(sql, async tx => ({
        success: true,
        preferences: mapPreferences(await ensurePreferences(tx, userId)),
      }));
    },

    async updatePreference(input, principal) {
      const userId = userIdOf(principal);
      const { key, value } = input ?? {};
      if (!["friend_requests", "friend_accepted", "admin_bug_reports", "password_reset_requests", "push_enabled"].includes(key) ||
          typeof value !== "boolean") {
        fail("Не удалось сохранить эту настройку уведомлений.", 400);
      }
      return runTransaction(sql, async tx => {
        if (["admin_bug_reports", "password_reset_requests"].includes(key)) await requireActiveAdmin(tx, userId);
        await ensurePreferences(tx, userId);
        const now = new Date();
        if (key === "friend_requests") {
          await tx`
            UPDATE notification_preferences SET friend_requests = ${value}, updated_at = ${now}
            WHERE user_id = ${userId}
          `;
        } else if (key === "friend_accepted") {
          await tx`
            UPDATE notification_preferences SET friend_accepted = ${value}, updated_at = ${now}
            WHERE user_id = ${userId}
          `;
        } else if (key === "admin_bug_reports") {
          await tx`
            UPDATE notification_preferences SET admin_bug_reports = ${value}, updated_at = ${now}
            WHERE user_id = ${userId}
          `;
        } else if (key === "password_reset_requests") {
          await tx`
            UPDATE notification_preferences SET password_reset_requests = ${value}, updated_at = ${now}
            WHERE user_id = ${userId}
          `;
        } else {
          await tx`
            UPDATE notification_preferences SET push_enabled = ${value}, updated_at = ${now}
            WHERE user_id = ${userId}
          `;
        }
        // The legacy settings screen also enabled administrator reply notices
        // when a participant enabled either friend-notification checkbox.
        if (value && ["friend_requests", "friend_accepted"].includes(key)) {
          await tx`
            UPDATE notification_preferences SET developer_replies = ${true}, updated_at = ${now}
            WHERE user_id = ${userId}
          `;
        }
        return { success: true, preferences: mapPreferences(await ensurePreferences(tx, userId)) };
      });
    },

    async savePushSubscription(input, principal) {
      const userId = userIdOf(principal);
      const subscription = safeSubscription(input);
      return runTransaction(sql, async tx => {
        const existing = firstRow(await tx`
          SELECT id, user_id FROM push_subscriptions
          WHERE endpoint = ${subscription.endpoint} LIMIT 1
        `);
        if (existing && asId(existing.user_id) !== asId(userId)) {
          fail("Эта push-подписка уже привязана к другому аккаунту.", 409);
        }
        const now = new Date();
        if (existing) {
          await tx`
            UPDATE push_subscriptions
            SET p256dh = ${subscription.p256dh}, auth = ${subscription.auth},
                user_agent = ${new Optional(subscription.userAgent ? new Text(subscription.userAgent) : null, new TextType())}, updated_at = ${now}
            WHERE endpoint = ${subscription.endpoint} AND user_id = ${userId}
          `;
        } else {
          await tx`
            INSERT INTO push_subscriptions (
              id, user_id, endpoint, p256dh, auth, user_agent, created_at, updated_at
            ) VALUES (
              ${new Uuid(randomUUID())}, ${userId}, ${subscription.endpoint},
              ${subscription.p256dh}, ${subscription.auth}, ${new Optional(subscription.userAgent ? new Text(subscription.userAgent) : null, new TextType())},
              ${now}, ${now}
            )
          `;
        }
        await ensurePreferences(tx, userId);
        await tx`
          UPDATE notification_preferences SET push_enabled = true, updated_at = ${now}
          WHERE user_id = ${userId}
        `;
        return { success: true, push_enabled: true };
      });
    },

    async removePushSubscription(input, principal) {
      const userId = userIdOf(principal);
      const endpoint = validateEndpoint(input?.endpoint);
      return runTransaction(sql, async tx => {
        await tx`
          DELETE FROM push_subscriptions
          WHERE user_id = ${userId} AND endpoint = ${endpoint}
        `;
        await ensurePreferences(tx, userId);
        await tx`
          UPDATE notification_preferences SET push_enabled = false, updated_at = ${new Date()}
          WHERE user_id = ${userId}
        `;
        return { success: true, push_enabled: false };
      });
    },
  };
}

export const notificationPreferenceDefaults = DEFAULTS;
