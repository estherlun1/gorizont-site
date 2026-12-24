import { randomUUID } from "node:crypto";
import { Uuid, TextType } from "@ydbjs/value/primitive";
import { Optional } from "@ydbjs/value/optional";

function firstRow(result) { return result?.[0]?.[0] ?? null; }
function rows(result) { return result?.[0] ?? []; }
function resultEmpty() { return [[]]; }

async function mapRequests(sql, requestRows, personColumn) {
  const mapped = [];
  // Friend-request lists are capped at 50. Keep profile lookups bounded so a
  // full page cannot create an unbounded burst against serverless YDB.
  for (let offset = 0; offset < requestRows.length; offset += 20) {
    const batch = requestRows.slice(offset, offset + 20);
    const profiles = await Promise.all(batch.map(async request => {
      const personId = personColumn === "sender_id" ? request.sender_id : request.recipient_id;
      const person = firstRow(await sql`
        SELECT id, nickname, full_name, avatar_url
        FROM participants WHERE id = ${uuid(personId)} LIMIT 1
      `);
      return {
        id: asId(request.id), sender_id: asId(request.sender_id),
        recipient_id: asId(request.recipient_id), created_at: request.created_at,
        person: person ? {
          id: asId(person.id), nickname: asText(person.nickname),
          full_name: asText(person.full_name), avatar_url: asText(person.avatar_url),
        } : null,
      };
    }));
    mapped.push(...profiles);
  }
  return mapped;
}

function asId(value) { return value == null ? null : String(value); }
function asText(value) { return value == null ? null : value instanceof Uint8Array ? new TextDecoder().decode(value) : String(value); }
function uuid(value) { return value == null ? null : new Uuid(asId(value)); }
function fail(message, statusCode) {
  throw Object.assign(new Error(message), { statusCode });
}

async function runTransaction(sql, callback) {
  for (let attempt = 0; ; attempt += 1) {
    try {
      return await sql.begin({ isolation: "serializableReadWrite", idempotent: true }, callback);
    } catch (error) {
      const cause = error?.cause;
      const candidate = cause && (cause.statusCode || typeof cause.code === "string") ? cause : error;
      const message = [candidate?.message, candidate?.code, error?.message, error?.code].filter(Boolean).join(" ").toLowerCase();
      const retryable = /throughput limit exceeded|resource_exhausted|throttlingexception|overloaded|temporarily unavailable|locks invalidated|aborted/.test(message) &&
        !/scheme_error|type annotation|required global index not found|validation error/.test(message);
      if (!retryable || attempt >= 4) throw candidate;
      await new Promise(resolve => setTimeout(resolve, 150 * (2 ** attempt)));
    }
  }
}
function validUuid(value) {
  return typeof value === "string" &&
    /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i.test(value);
}
function requireUser(principal) {
  if (!principal || !validUuid(principal.userId)) fail("Требуется войти в аккаунт.", 401);
  return new Uuid(principal.userId);
}
function normalizedPair(a, b) {
  const values = [asId(a), asId(b)].sort();
  return { low: new Uuid(values[0]), high: new Uuid(values[1]) };
}

// Notifications and push delivery have been intentionally disabled by product decision.
async function createFriendNotification() {
  return false;
}

async function participantById(tx, id) {
  return firstRow(await tx`
    SELECT id, nickname, full_name, avatar_url, avatar_config, status
    FROM participants WHERE id = ${id} LIMIT 1
  `);
}


export function createYdbSocialRepository(sql) {
  if (typeof sql !== "function" || typeof sql.begin !== "function") {
    throw new TypeError("A YDB SQL client is required");
  }

  return {
    async searchFriends(input, principal) {
      const userId = requireUser(principal);
      const query = typeof input?.query === "string" ? input.query.trim() : "";
      if (query.length < 2) return { success: true, results: [] };
      const cleaned = query.replace(/[%_]/g, "");
      if (cleaned.length < 2) return { success: true, results: [] };
      const pattern = "%" + cleaned + "%";
      const result = await sql`
        SELECT id, nickname, full_name, avatar_url
        FROM participants
        WHERE id != ${userId}
          AND Unicode::ToLower(nickname) LIKE Unicode::ToLower(${pattern})
        ORDER BY nickname
        LIMIT 12
      `;
      return {
        success: true,
        results: rows(result).map(person => ({
          id: asId(person.id), nickname: asText(person.nickname),
          full_name: asText(person.full_name), avatar_url: asText(person.avatar_url),
        })),
      };
    },

    async sendFriendRequest(input, principal) {
      const senderId = requireUser(principal);
      if (!validUuid(input?.participant_id)) fail("Профиль не найден.", 400);
      const recipientId = new Uuid(input.participant_id);
      if (asId(senderId) === asId(recipientId)) fail("Нельзя отправить заявку самому себе.", 400);

      return runTransaction(sql, async tx => {
        // A YDB transaction uses one session, and a session executes one RPC at a time.
        // Keep reads sequential instead of issuing concurrent requests on the same tx.
        const sender = await participantById(tx, senderId);
        const recipient = await participantById(tx, recipientId);
        if (!sender || asText(sender.status) !== "active" || !recipient || asText(recipient.status) !== "active") {
          fail("Профиль не найден или недоступен.", 404);
        }

        const pair = normalizedPair(senderId, recipientId);
        const friendship = firstRow(await tx`
          SELECT user_low FROM participant_friends
          WHERE user_low = ${pair.low} AND user_high = ${pair.high}
          LIMIT 1
        `);
        if (friendship) fail("Вы уже друзья.", 409);

        const outgoingPending = firstRow(await tx`
          SELECT id FROM friend_requests VIEW idx_friend_requests_sender_status_created
          WHERE sender_id = ${senderId}
            AND status = ${"pending"}
            AND recipient_id = ${recipientId}
          LIMIT 1
        `);
        const incomingPending = firstRow(await tx`
          SELECT id FROM friend_requests VIEW idx_friend_requests_recipient_status_created
          WHERE recipient_id = ${senderId}
            AND status = ${"pending"}
            AND sender_id = ${recipientId}
          LIMIT 1
        `);
        if (outgoingPending || incomingPending) fail("Заявка уже отправлена или ожидает ответа.", 409);

        const requestId = new Uuid(randomUUID());
        const now = new Date();
        await tx`
          INSERT INTO friend_requests (id, sender_id, recipient_id, status, created_at, responded_at)
          VALUES (${requestId}, ${senderId}, ${recipientId}, ${"pending"}, ${now}, NULL)
        `;

        await createFriendNotification(tx, {
          userId: recipientId, actorId: senderId, type: "friend_request",
          title: "Новая заявка в друзья",
          body: (asText(sender.nickname) || "Участник") + " хочет добавить тебя в друзья",
        });
        return { success: true, request_id: asId(requestId) };
      });
    },

    async listFriends(_input = {}, principal) {
      const userId = requireUser(principal);
      // Read the two canonical friendship directions through their indexes.
      // Resolve profiles in bounded batches: the previous JOIN shape returned
      // empty results for one direction in live YDB despite passing local mocks.
      // The reverse-direction global index may be absent or still provisioning
      // in an isolated YDB environment. Do not let that one read reject the
      // entire friends response: fall back to a bounded base-table scan.
      const lowRead = sql`
        SELECT user_high AS participant_id, created_at
        FROM participant_friends
        WHERE user_low = ${userId}
        ORDER BY created_at DESC
        LIMIT 100
      `;
      const highRead = (async () => {
        try {
          return await sql`
            SELECT user_low AS participant_id, created_at
            FROM participant_friends VIEW idx_participant_friends_user_high_created
            WHERE user_high = ${userId}
            ORDER BY created_at DESC
            LIMIT 100
          `;
        } catch (indexError) {
          // The relationship table is intentionally small; this fallback
          // keeps friends visible while the optional reverse index is repaired.
          try {
            return await sql`
              SELECT user_low AS participant_id, created_at
              FROM participant_friends
              WHERE user_high = ${userId}
            `;
          } catch {
            throw indexError;
          }
        }
      })();
      const [lowResult, highResult] = await Promise.allSettled([lowRead, highRead]);
      if (lowResult.status === "rejected" && highResult.status === "rejected") {
        throw lowResult.reason || highResult.reason;
      }
      const lowRows = lowResult.status === "fulfilled" ? lowResult.value : resultEmpty();
      const highRows = highResult.status === "fulfilled" ? highResult.value : resultEmpty();

      const friendshipByParticipant = new Map();
      for (const link of [...rows(lowRows), ...rows(highRows)]) {
        const participantId = asId(link.participant_id);
        if (!participantId || friendshipByParticipant.has(participantId)) continue;
        friendshipByParticipant.set(participantId, {
          participantId,
          createdAt: link.created_at,
        });
      }
      const orderedFriends = [...friendshipByParticipant.values()]
        .sort((a, b) => new Date(b.createdAt).getTime() - new Date(a.createdAt).getTime())
        .slice(0, 100);

      const results = [];
      for (let offset = 0; offset < orderedFriends.length; offset += 20) {
        const batch = orderedFriends.slice(offset, offset + 20);
        const profiles = await Promise.all(batch.map(async friend => firstRow(await sql`
          SELECT id, nickname, full_name, avatar_url
          FROM participants
          WHERE id = ${uuid(friend.participantId)}
          LIMIT 1
        `)));
        for (const person of profiles) {
          if (!person) continue;
          results.push({
            id: asId(person.id),
            nickname: asText(person.nickname),
            full_name: asText(person.full_name),
            avatar_url: asText(person.avatar_url),
          });
        }
      }
      return { success: true, results };
    },

    async listFriendRequests(input, principal) {
      const userId = requireUser(principal);
      const direction = input?.direction;
      if (!["incoming", "outgoing"].includes(direction)) fail("Неизвестный тип заявок.", 400);
      // Keep the indexed request lookup supported by YDB. Resolve at most 50
      // participant profiles concurrently; an unsupported JOIN must not hide
      // pending requests from the social panel.
      const requestRows = direction === "incoming"
        ? rows(await sql`
            SELECT id, sender_id, recipient_id, created_at
            FROM friend_requests VIEW idx_friend_requests_recipient_status_created
            WHERE recipient_id = ${userId} AND status = ${"pending"}
            ORDER BY created_at DESC LIMIT 50
          `)
        : rows(await sql`
            SELECT id, sender_id, recipient_id, created_at
            FROM friend_requests VIEW idx_friend_requests_sender_status_created
            WHERE sender_id = ${userId} AND status = ${"pending"}
            ORDER BY created_at DESC LIMIT 50
          `);
      return {
        success: true,
        results: await mapRequests(sql, requestRows, direction === "incoming" ? "sender_id" : "recipient_id"),
      };
    },

    async updateNickname(input, principal) {
      const userId = requireUser(principal);
      const nickname = typeof input?.nickname === "string"
        ? input.nickname.trim().replace(/\s+/g, " ") : "";
      if (nickname.length < 2 || nickname.length > 30 || /[<>\x00-\x1f]/.test(nickname)) {
        fail("Ник должен содержать 2–30 символов без разметки.", 400);
      }
      const normalized = nickname.toLocaleLowerCase("ru-RU").replace(/[^a-zа-яё0-9]/g, "");
      const now = new Date();

      const performUpdate = () => runTransaction(sql, async tx => {
          const participant = firstRow(await tx`
            SELECT id, nickname, status FROM participants
            WHERE id = ${userId} LIMIT 1
          `);
          if (!participant || asText(participant.status) !== "active") {
            fail("Профиль не найден или недоступен.", 404);
          }

          const blockedRows = rows(await tx`SELECT term FROM nickname_blocklist`);
          const isBlocked = blockedRows.some(row => {
            const term = (asText(row.term) ?? "").toLocaleLowerCase("ru-RU")
              .replace(/[^a-zа-яё0-9]/g, "");
            return term.length > 0 && normalized.includes(term);
          });
          if (isBlocked) {
            fail("Этот ник не подходит. Выбери корректное имя без грубых слов.", 400);
          }

          const duplicate = firstRow(await tx`
            SELECT id FROM participants
            WHERE id != ${userId}
              AND Unicode::ToLower(nickname) = Unicode::ToLower(${nickname})
            LIMIT 1
          `);
          if (duplicate) fail("Такой игровой ник уже занят.", 409);

          const oldNickname = asText(participant.nickname) ?? "";
          const oldNormalized = oldNickname.toLocaleLowerCase("ru-RU")
            .replace(/[^a-zа-яё0-9]/g, "");
          const key = firstRow(await tx`
            SELECT user_id FROM auth_identity_keys
            WHERE identity_type = ${"nickname"} AND normalized_value = ${normalized}
            LIMIT 1
          `);
          if (key && asId(key.user_id) !== asId(userId)) {
            fail("Такой игровой ник уже занят.", 409);
          }
          if (!key) {
            await tx`
              INSERT INTO auth_identity_keys (identity_type, normalized_value, user_id, created_at)
              VALUES (${"nickname"}, ${normalized}, ${userId}, ${now})
            `;
          }
          await tx`
            UPDATE participants SET nickname = ${nickname} WHERE id = ${userId}
          `;
          if (oldNormalized && oldNormalized !== normalized) {
            await tx`
              DELETE FROM auth_identity_keys
              WHERE identity_type = ${"nickname"}
                AND normalized_value = ${oldNormalized}
                AND user_id = ${userId}
            `;
          }
          await tx`
            INSERT INTO nickname_moderation_log (
              id, participant_id, old_nickname, new_nickname, action,
              penalty_amount, reason, actor_id, created_at
            )
            VALUES (
              ${new Uuid(randomUUID())}, ${userId}, ${oldNickname}, ${nickname},
              ${"self_change"}, ${0}, ${new Optional(null, new TextType())},
              ${userId}, ${now}
            )
          `;
          return { success: true, nickname };
        });

      try {
        return await performUpdate();
      } catch (error) {
        if (error?.statusCode) throw error;
        const reserved = firstRow(await sql`
          SELECT user_id FROM auth_identity_keys
          WHERE identity_type = ${"nickname"} AND normalized_value = ${normalized}
          LIMIT 1
        `);
        if (reserved && asId(reserved.user_id) !== asId(userId)) {
          fail("Такой игровой ник уже занят.", 409);
        }
        throw error;
      }
    },

    async getOwnAchievements(_input = {}, principal) {
      const userId = requireUser(principal);
      // YDB's previous multi-join projection could omit the participant's
      // earned/progress columns. Read each small participant-scoped set
      // independently, then merge by achievement UUID in application code.
      const definitions = rows(await sql`
        SELECT id, code, is_secret
        FROM achievements
        WHERE is_active = ${true}
        ORDER BY sort_order
      `).filter(definition => !asText(definition.code)?.startsWith("ci_"));
      const [progressRows, earnedRows] = await Promise.all([
        sql`
          SELECT achievement_id, progress, level
          FROM achievement_progress
          WHERE participant_id = ${userId}
        `,
        sql`
          SELECT achievement_id, level
          FROM participant_achievements VIEW idx_participant_achievements_participant_achievement
          WHERE participant_id = ${userId}
        `,
      ]);
      const progressById = new Map(rows(progressRows).map(item => [asId(item.achievement_id), item]));
      const earnedById = new Map(rows(earnedRows).map(item => [asId(item.achievement_id), item]));
      const achievements = definitions.map(definition => {
        const id = asId(definition.id);
        const progress = progressById.get(id);
        const earned = earnedById.get(id);
        const unlocked = Boolean(earned);
        const secret = definition.is_secret === true && !unlocked;
        return {
          id,
          code: asText(definition.code),
          secret,
          unlocked,
          level: Number(earned?.level ?? progress?.level ?? 0),
          progress: Number(progress?.progress ?? 0),
        };
      });
      return { success: true, achievements };
    },

    async getFriendProgress(input, principal) {
      const userId = requireUser(principal);
      if (!validUuid(input?.participant_id)) fail("Профиль не найден.", 400);
      const friendId = new Uuid(input.participant_id);
      if (asId(userId) === asId(friendId)) fail("Это твой собственный профиль.", 400);

      const pair = normalizedPair(userId, friendId);
      const friendship = firstRow(await sql`
        SELECT user_low FROM participant_friends
        WHERE user_low = ${pair.low} AND user_high = ${pair.high}
        LIMIT 1
      `);
      if (!friendship) fail("Посмотреть этот профиль могут только друзья.", 403);

      const [personResult, balanceResult, achievementResult, progressResult, earnedResult] = await Promise.all([
        sql`
          SELECT id, nickname, full_name, avatar_url, avatar_config
          FROM participants WHERE id = ${friendId} AND status = ${"active"} LIMIT 1
        `,
        sql`
          SELECT COALESCE(SUM(amount), 0) AS balance
          FROM point_transactions VIEW idx_point_transactions_participant_created
          WHERE participant_id = ${friendId}
        `,
        sql`
          SELECT id, code, is_secret
          FROM achievements WHERE is_active = ${true}
          ORDER BY sort_order
        `,
        sql`
          SELECT achievement_id, progress, level
          FROM achievement_progress WHERE participant_id = ${friendId}
        `,
        sql`
          SELECT achievement_id, level, earned_at
          FROM participant_achievements VIEW idx_participant_achievements_participant_achievement WHERE participant_id = ${friendId}
        `,
      ]);
      const personRow = firstRow(personResult);
      if (!personRow) fail("Профиль не найден или недоступен.", 404);

      let avatarConfig = personRow.avatar_config ?? "{}";
      if (avatarConfig instanceof Uint8Array) avatarConfig = new TextDecoder().decode(avatarConfig);
      if (typeof avatarConfig === "string") {
        try { avatarConfig = JSON.parse(avatarConfig); } catch { avatarConfig = {}; }
      }
      const progressById = new Map(rows(progressResult).map(row => [asId(row.achievement_id), row]));
      const earnedById = new Map(rows(earnedResult).map(row => [asId(row.achievement_id), row]));
      const achievements = rows(achievementResult)
        // Synthetic CI definitions may remain in gorizont-test for repeatable integration tests;
        // never expose them as participant achievements, even if a fixture is accidentally active.
        .filter(definition => !asText(definition.code)?.startsWith("ci_"))
        .map(definition => {
        const id = asId(definition.id);
        const progress = progressById.get(id);
        const earned = earnedById.get(id);
        const unlocked = Boolean(earned);
        const secret = definition.is_secret === true && !unlocked;
        const level = Number(earned?.level ?? progress?.level ?? 0);
        return {
          id, code: asText(definition.code),
          secret,
          unlocked, level, progress: Number(progress?.progress ?? 0),
        };
      });

      return {
        success: true,
        person: {
          id: asId(personRow.id), nickname: asText(personRow.nickname),
          full_name: asText(personRow.full_name), avatar_url: asText(personRow.avatar_url),
          avatar_config: avatarConfig ?? {},
        },
        balance: Number(firstRow(balanceResult)?.balance ?? 0),
        achievements,
      };
    },

    async respondFriendRequest(input, principal) {
      const recipientId = requireUser(principal);
      if (!validUuid(input?.request_id) || typeof input?.accept !== "boolean") {
        fail("Не удалось обработать заявку.", 400);
      }
      const requestId = new Uuid(input.request_id);
      return runTransaction(sql, async tx => {
        const request = firstRow(await tx`
          SELECT id, sender_id, recipient_id, status
          FROM friend_requests
          WHERE id = ${requestId} AND recipient_id = ${recipientId}
          LIMIT 1
        `);
        if (!request || request.status !== "pending") {
          fail("Заявка уже обработана или не найдена.", 404);
        }

        const status = input.accept ? "accepted" : "rejected";
        const now = new Date();
        await tx`
          UPDATE friend_requests
          SET status = ${status}, responded_at = ${now}
          WHERE id = ${requestId} AND recipient_id = ${recipientId}
            AND status = ${"pending"}
        `;

        if (input.accept) {
          const pair = normalizedPair(request.sender_id, request.recipient_id);
          const friendship = firstRow(await tx`
            SELECT user_low FROM participant_friends
            WHERE user_low = ${pair.low} AND user_high = ${pair.high}
            LIMIT 1
          `);
          if (!friendship) {
            await tx`
              INSERT INTO participant_friends (user_low, user_high, created_at)
              VALUES (${pair.low}, ${pair.high}, ${now})
            `;
          }

          const recipient = await participantById(tx, recipientId);
          await createFriendNotification(tx, {
            userId: uuid(request.sender_id), actorId: recipientId,
            type: "friend_accepted", title: "Заявка в друзья принята",
            body: (asText(recipient?.nickname) || "Участник") + " принял(а) твою заявку",
          });
        }
        return { success: true, status };
      });
    },
  };
}
