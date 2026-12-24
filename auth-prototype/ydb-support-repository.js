import { randomUUID } from "node:crypto";
import { Uuid, Text, TextType } from "@ydbjs/value/primitive";
import { Optional } from "@ydbjs/value/optional";

function firstRow(result) { return result?.[0]?.[0] ?? null; }
function rows(result) { return result?.[0] ?? []; }
function asId(value) { return value == null ? null : String(value); }
function asText(value) { return value == null ? null : value instanceof Uint8Array ? new TextDecoder().decode(value) : String(value); }
function asUuid(value) {
  const id = asId(value);
  return id == null ? null : new Uuid(id);
}
function httpDomainError(message, code) {
  const error = new Error(message);
  error.code = code;
  return error;
}

async function runTransaction(sql, callback) {
  for (let attempt = 0; ; attempt += 1) {
    try {
      return await sql.begin({ isolation: "serializableReadWrite", idempotent: true }, callback);
    } catch (error) {
      const cause = error?.cause;
      const candidate = cause && (cause.statusCode || typeof cause.code === "string") ? cause : error;
      const message = [candidate?.message, candidate?.code, error?.message, error?.code]
        .filter(Boolean).join(" ").toLowerCase();
      const retryable = /throughput limit exceeded|resource_exhausted|throttlingexception|overloaded|temporarily unavailable|locks invalidated|aborted/.test(message) &&
        !/scheme_error|type annotation|required global index not found|validation error/.test(message);
      if (!retryable || attempt >= 4) throw candidate;
      await new Promise(resolve => setTimeout(resolve, 150 * (2 ** attempt)));
    }
  }
}
function requireUser(principal) {
  if (!principal || typeof principal.userId !== "string" || principal.userId.length < 36) {
    throw httpDomainError("Authenticated user is required", "UNAUTHENTICATED");
  }
  return new Uuid(principal.userId);
}
function isUuid(value) { return typeof value === "string" && /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i.test(value); }
function requireText(value, min, max) {
  return typeof value === "string" && value.trim().length >= min && value.trim().length <= max;
}
const ATTACHMENT_HOSTS = new Set([
  "disk.yandex.ru", "yadi.sk", "cloud.mail.ru", "rutube.ru", "www.rutube.ru",
]);
function validateAttachment(value) {
  if (value == null || String(value).trim() === "") return null;
  const raw = String(value).trim();
  if (raw.length > 1000) throw httpDomainError("Ссылка слишком длинная.", "INVALID_ATTACHMENT");
  let url;
  try { url = new URL(raw); } catch { throw httpDomainError("Проверь ссылку на фото или видео.", "INVALID_ATTACHMENT"); }
  if (url.protocol !== "https:" || !ATTACHMENT_HOSTS.has(url.hostname.toLowerCase())) {
    throw httpDomainError("Принимаются ссылки только на Яндекс Диск, Облако Mail и RUTUBE.", "INVALID_ATTACHMENT");
  }
  return url.toString();
}
function requestRow(row) {
  return {
    id: asId(row.id), participant_id: asId(row.participant_id),
    category: asText(row.category), topic: asText(row.topic), description: asText(row.description),
    attachment_url: asText(row.attachment_url), status: asText(row.status),
    admin_note: asText(row.admin_note), created_at: row.created_at,
    updated_at: row.updated_at,
  };
}
function replyRow(row) {
  return {
    id: asId(row.id), request_id: asId(row.request_id), author_id: asId(row.author_id),
    author_role: asText(row.author_role), message: asText(row.message), created_at: row.created_at,
  };
}
async function createNotification(tx, { userId, actorId, type, title, body, link, defaultEnabled = false }) {
  // Values read back from YDB are not guaranteed to be accepted as query
  // parameters unchanged. Re-wrap UUIDs before using them in another query.
  const notificationUserId = asUuid(userId);
  const notificationActorId = asUuid(actorId);
  const prefs = firstRow(await tx`
    SELECT friend_requests, friend_accepted, messages, developer_replies,
           admin_bug_reports, push_enabled
    FROM notification_preferences WHERE user_id = ${notificationUserId} LIMIT 1
  `);
  const preferenceColumn = ({
    friend_request: "friend_requests",
    friend_accepted: "friend_accepted",
    message: "messages",
    developer_reply: "developer_replies",
    admin_bug_report: "admin_bug_reports",
  })[type];
  const enabled = prefs ? prefs[preferenceColumn] === true : defaultEnabled;
  if (!enabled) return false;
  const notificationId = new Uuid(randomUUID());
  const now = new Date();
  await tx`
    INSERT INTO notifications (id, user_id, actor_id, type, title, body, link, read_at, created_at)
    VALUES (${notificationId}, ${notificationUserId}, ${notificationActorId}, ${type},
      ${title.slice(0, 120)}, ${body.slice(0, 500)}, ${link}, NULL, ${now})
  `;
  if (prefs?.push_enabled === true) {
    await tx`
      INSERT INTO push_delivery_outbox
        (notification_id, status, attempts, next_attempt_at, lease_until, last_error, created_at, updated_at)
      VALUES
        (${notificationId}, ${"pending"}, ${0}, ${now}, NULL, NULL, ${now}, ${now})
    `;
  }
  return true;
}
async function requireActiveAdmin(tx, adminId) {
  const staff = firstRow(await tx`
    SELECT role, is_active FROM staff_profiles WHERE user_id = ${adminId} LIMIT 1
  `);
  if (!staff || staff.is_active !== true || staff.role !== "admin") {
    throw httpDomainError("Недостаточно прав.", "FORBIDDEN");
  }
}
async function fetchReplies(sql, requestIds) {
  if (!requestIds.length) return [];
  // Do not interpolate a JavaScript array of UUID wrappers into an IN clause.
  // The YDB JS driver can infer an out-of-range int64 for this shape. Fetch
  // each request's replies with a scalar UUID parameter instead.
  const found = [];
  // Avoid a large Promise.all against serverless YDB. Twenty concurrent
  // scalar-UUID reads per batch keep the admin queue responsive without an
  // unsupported UUID-array IN binding or an unbounded connection burst.
  for (let offset = 0; offset < requestIds.length; offset += 20) {
    const batch = requestIds.slice(offset, offset + 20);
    const replyRows = await Promise.all(batch.map(async id => rows(await sql`
      SELECT id, request_id, author_id, author_role, message, created_at
      FROM developer_request_replies VIEW idx_developer_request_replies_request_created
      WHERE request_id = ${new Uuid(id)}
      ORDER BY created_at ASC
    `)));
    for (const result of replyRows) found.push(...result);
  }
  return found.map(replyRow).sort((a, b) =>
    new Date(a.created_at).getTime() - new Date(b.created_at).getTime()
  );
}

export function createYdbSupportRepository(sql) {
  if (typeof sql !== "function" || typeof sql.begin !== "function") {
    throw new TypeError("A configured @ydbjs/query client is required");
  }
  return {
    async submitRequest(input, principal) {
      const participantId = requireUser(principal);
      const category = input.category;
      const topic = typeof input.topic === "string" ? input.topic.trim() : "";
      const description = typeof input.description === "string" ? input.description.trim() : "";
      if (!["bug", "idea", "question", "other"].includes(category) ||
          !requireText(topic, 3, 120) || !requireText(description, 10, 3000)) {
        throw httpDomainError("Проверь тип, тему и описание обращения.", "INVALID_SUPPORT_REQUEST");
      }
      const attachmentUrl = validateAttachment(input.attachment_url);

      // Read the daily count outside the write transaction. Reading a global
      // secondary index and then inserting into the same indexed table in one
      // serializable transaction can stall YDB serverless under contention.
      // The independent user-scoped rate limiter remains an additional guard.
      const since = new Date(Date.now() - 24 * 60 * 60 * 1000);
      const count = rows(await sql`
        SELECT id FROM developer_requests VIEW idx_developer_requests_participant_created
        WHERE participant_id = ${participantId} AND created_at >= ${since}
      `).length;
      if (count >= 5) throw httpDomainError("За сутки можно отправить не больше пяти обращений. Попробуй позже.", "SUPPORT_RATE_LIMIT");

      // Commit the support request first. Admin notifications are delivered in
      // separate short transactions so a slow notification/outbox write cannot
      // hold the participant's request transaction open.
      const request = await runTransaction(sql, async tx => {
        const participant = firstRow(await tx`
          SELECT status FROM participants WHERE id = ${participantId} LIMIT 1
        `);
        if (!participant || participant.status !== "active") {
          throw httpDomainError("Активный аккаунт участника не найден.", "PARTICIPANT_NOT_ACTIVE");
        }
        const id = new Uuid(randomUUID());
        const now = new Date();
        await tx`
          INSERT INTO developer_requests
            (id, participant_id, category, topic, description, attachment_url, status, admin_note, created_at, updated_at)
          VALUES (${id}, ${participantId}, ${category}, ${topic}, ${description},
            ${new Optional(attachmentUrl ? new Text(attachmentUrl) : null, new TextType())}, ${"new"}, NULL, ${now}, ${now})
        `;
        return {
          id: String(id), participant_id: String(participantId), category, topic,
          description, attachment_url: attachmentUrl, status: "new",
          admin_note: null, created_at: now, updated_at: now,
        };
      });

      let adminNotificationsQueued = 0;
      if (category === "bug") {
        const admins = rows(await sql`
          SELECT user_id FROM staff_profiles
          WHERE role = ${"admin"} AND is_active = ${true}
        `);
        for (const admin of admins) {
          await runTransaction(sql, tx => createNotification(tx, {
            userId: admin.user_id,
            actorId: participantId,
            type: "admin_bug_report",
            title: "Новое сообщение об ошибке",
            body: topic,
            link: "./admin-yandex.html",
          }));
          adminNotificationsQueued += 1;
        }
      }

      return {
        success: true,
        request,
        admin_notifications_queued: adminNotificationsQueued,
      };
    },

    async listOwnRequests(_input, principal) {
      const participantId = requireUser(principal);
      const requestRows = rows(await sql`
        SELECT id, participant_id, category, topic, description, attachment_url,
               status, admin_note, created_at, updated_at
        FROM developer_requests VIEW idx_developer_requests_participant_created WHERE participant_id = ${participantId}
        ORDER BY created_at DESC LIMIT 30
      `);
      const requests = requestRows.map(requestRow);
      const replies = await fetchReplies(sql, requests.map(item => item.id));
      return { success: true, requests, replies };
    },

    async listAdminRequests(_input, principal) {
      const adminId = requireUser(principal);
      await requireActiveAdmin(sql, adminId);
      // Keep the proven indexed request read. YDB returned incomplete rows for
      // the JOIN variant, which could feed null IDs into the replies lookup.
      const requestRows = rows(await sql`
        SELECT id, participant_id, category, topic, description, attachment_url,
               status, admin_note, created_at, updated_at
        FROM developer_requests VIEW idx_developer_requests_created
        ORDER BY created_at DESC LIMIT 200
      `);
      const requests = requestRows.map(requestRow);
      const participantIds = [...new Set(requests
        .map(item => item.participant_id)
        .filter(Boolean))];
      const participants = [];
      for (let offset = 0; offset < participantIds.length; offset += 20) {
        const batch = participantIds.slice(offset, offset + 20);
        const profiles = await Promise.all(batch.map(async id => firstRow(await sql`
          SELECT id, full_name, nickname, username
          FROM participants WHERE id = ${new Uuid(id)} LIMIT 1
        `)));
        for (const profile of profiles) {
          if (!profile) continue;
          participants.push({
            id: asId(profile.id), full_name: asText(profile.full_name),
            nickname: asText(profile.nickname), username: asText(profile.username),
          });
        }
      }
      const replies = await fetchReplies(sql, requests.map(item => item.id));
      return { success: true, requests, participants, replies };
    },

    async updateRequest(input, principal) {
      const adminId = requireUser(principal);
      const id = typeof input.request_id === "string" ? input.request_id : "";
      const status = input.status;
      const note = typeof input.admin_note === "string" ? input.admin_note.trim() : "";
      if (!isUuid(id) || !["new", "in_progress", "fixed", "rejected"].includes(status) || note.length > 2000) {
        throw httpDomainError("Проверь статус или внутреннюю заметку.", "INVALID_SUPPORT_UPDATE");
      }
      return runTransaction(sql, async tx => {
        await requireActiveAdmin(tx, adminId);
        const request = firstRow(await tx`
          SELECT id FROM developer_requests WHERE id = ${new Uuid(id)} LIMIT 1
        `);
        if (!request) throw httpDomainError("Обращение не найдено.", "SUPPORT_REQUEST_NOT_FOUND");
        const now = new Date();
        await tx`
          UPDATE developer_requests SET status = ${status}, admin_note = ${new Optional(note ? new Text(note) : null, new TextType())}, updated_at = ${now}
          WHERE id = ${new Uuid(id)}
        `;
        return { success: true, request: { id, status, admin_note: note || null, updated_at: now } };
      });
    },

    async replyToRequest(input, principal) {
      const adminId = requireUser(principal);
      const id = typeof input.request_id === "string" ? input.request_id : "";
      const message = typeof input.message === "string" ? input.message.trim() : "";
      if (!isUuid(id) || !requireText(message, 1, 2000)) {
        throw httpDomainError("Ответ должен содержать от 1 до 2000 символов.", "INVALID_SUPPORT_REPLY");
      }
      return runTransaction(sql, async tx => {
        await requireActiveAdmin(tx, adminId);
        const request = firstRow(await tx`
          SELECT id, participant_id, topic FROM developer_requests
          WHERE id = ${new Uuid(id)} LIMIT 1
        `);
        if (!request) throw httpDomainError("Обращение не найдено.", "SUPPORT_REQUEST_NOT_FOUND");
        const replyId = new Uuid(randomUUID());
        const now = new Date();
        await tx`
          INSERT INTO developer_request_replies (id, request_id, author_id, author_role, message, created_at)
          VALUES (${replyId}, ${new Uuid(id)}, ${adminId}, ${"admin"}, ${message}, ${now})
        `;
        await tx`
          UPDATE developer_requests SET updated_at = ${now} WHERE id = ${new Uuid(id)}
        `;
        await createNotification(tx, {
          userId: request.participant_id, actorId: adminId, type: "developer_reply",
          title: "Ответ на обращение", body: asText(request.topic) || "Твоё обращение",
          link: "./index.html?auth=login", defaultEnabled: true,
        });
        return { success: true, reply: {
          id: String(replyId), request_id: id, author_id: String(adminId),
          author_role: "admin", message, created_at: now,
        } };
      });
    },
  };
}
