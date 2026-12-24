import { randomUUID } from "node:crypto";
import { Uuid, Text, TextType } from "@ydbjs/value/primitive";
import { Optional } from "@ydbjs/value/optional";

function firstRow(resultSets) { return resultSets?.[0]?.[0] ?? null; }
function textValue(value) {
  if (value == null) return value;
  return value instanceof Uint8Array ? new TextDecoder().decode(value) : String(value);
}
function uuidValue(value) { return value == null ? null : String(value); }
function passwordHashBytes(value) {
  return value == null ? null : Buffer.from(String(value), "utf8");
}

export function createYdbAuthRepository(sql) {
  if (typeof sql !== "function" || typeof sql.begin !== "function") {
    throw new TypeError("A configured @ydbjs/query client is required");
  }
  return {
    async updateOwnNickname(input, userId) {
      const nickname = typeof input?.nickname === "string"
        ? input.nickname.trim().replace(/\s+/g, " ") : "";
      if (nickname.length < 2 || nickname.length > 30 || /[<>\x00-\x1f]/.test(nickname)) {
        throw Object.assign(new Error("Ник должен содержать 2–30 символов без разметки."), { statusCode: 400 });
      }
      const normalized = nickname.toLocaleLowerCase("ru-RU").replace(/[^a-zа-яё0-9]/g, "");
      if (!normalized || normalized.length < 2) {
        throw Object.assign(new Error("Ник должен содержать буквы или цифры."), { statusCode: 400 });
      }
      const participantId = new Uuid(userId);
      const now = new Date();
      return sql.begin(
        { isolation: "serializableReadWrite", idempotent: true },
        async (tx) => {
          const participant = firstRow(await tx`
            SELECT id, nickname, status FROM participants
            WHERE id = ${participantId} LIMIT 1
          `);
          if (!participant || textValue(participant.status) !== "active") {
            throw Object.assign(new Error("Профиль не найден или недоступен."), { statusCode: 404 });
          }

          const blockedRows = await tx`SELECT term FROM nickname_blocklist`;
          const blocked = (blockedRows?.[0] ?? []).some(row => {
            const term = textValue(row.term).toLocaleLowerCase("ru-RU")
              .replace(/[^a-zа-яё0-9]/g, "");
            return term.length > 0 && normalized.includes(term);
          });
          if (blocked) {
            throw Object.assign(new Error("Этот ник не подходит. Выбери корректное имя без грубых слов."), { statusCode: 400 });
          }

          const duplicate = firstRow(await tx`
            SELECT id FROM participants
            WHERE id != ${participantId}
              AND Unicode::ToLower(nickname) = Unicode::ToLower(${nickname})
            LIMIT 1
          `);
          if (duplicate) {
            throw Object.assign(new Error("Такой игровой ник уже занят."), { statusCode: 409 });
          }

          const oldNickname = textValue(participant.nickname) ?? "";
          const oldNormalized = oldNickname.toLocaleLowerCase("ru-RU")
            .replace(/[^a-zа-яё0-9]/g, "");
          const key = firstRow(await tx`
            SELECT user_id FROM auth_identity_keys
            WHERE identity_type = ${"nickname"} AND normalized_value = ${normalized}
            LIMIT 1
          `);
          if (key && uuidValue(key.user_id) !== userId) {
            throw Object.assign(new Error("Такой игровой ник уже занят."), { statusCode: 409 });
          }
          if (!key) {
            await tx`
              INSERT INTO auth_identity_keys (identity_type, normalized_value, user_id, created_at)
              VALUES (${"nickname"}, ${normalized}, ${participantId}, ${now})
            `;
          }
          await tx`
            UPDATE participants SET nickname = ${nickname} WHERE id = ${participantId}
          `;
          if (oldNormalized && oldNormalized !== normalized) {
            await tx`
              DELETE FROM auth_identity_keys
              WHERE identity_type = ${"nickname"}
                AND normalized_value = ${oldNormalized}
                AND user_id = ${participantId}
            `;
          }
          await tx`
            INSERT INTO nickname_moderation_log (
              id, participant_id, old_nickname, new_nickname, action,
              penalty_amount, reason, actor_id, created_at
            )
            VALUES (
              ${new Uuid(randomUUID())}, ${participantId}, ${oldNickname}, ${nickname},
              ${"self_change"}, ${0}, ${new Optional(null, new TextType())},
              ${participantId}, ${now}
            )
          `;
          return { success: true, nickname };
        },
      );
    },

    async adminUpdateParticipantNickname(input, actorUserId) {
      const nickname = typeof input?.nickname === "string"
        ? input.nickname.trim().replace(/\s+/g, " ") : "";
      const reason = typeof input?.reason === "string"
        ? input.reason.trim().replace(/\s+/g, " ").slice(0, 180) : "";
      if (nickname.length < 2 || nickname.length > 30 || /[<>\x00-\x1f]/.test(nickname)) {
        throw Object.assign(new Error("Ник должен содержать 2–30 символов без разметки."), { statusCode: 400 });
      }
      if (reason.length < 3) {
        throw Object.assign(new Error("Укажи причину исправления ника."), { statusCode: 400 });
      }
      const normalized = nickname.toLocaleLowerCase("ru-RU").replace(/[^a-zа-яё0-9]/g, "");
      if (!normalized || normalized.length < 2) {
        throw Object.assign(new Error("Ник должен содержать буквы или цифры."), { statusCode: 400 });
      }
      const participantId = new Uuid(input.participant_id ?? input.participantId);
      const actorId = new Uuid(actorUserId);
      const now = new Date();

      return sql.begin(
        { isolation: "serializableReadWrite", idempotent: true },
        async (tx) => {
          const admin = firstRow(await tx`
            SELECT role, is_active FROM staff_profiles WHERE user_id = ${actorId} LIMIT 1
          `);
          if (!admin || admin.is_active !== true || !["admin", "creator"].includes(admin.role)) {
            throw Object.assign(new Error("Недостаточно прав."), { statusCode: 403 });
          }

          const participant = firstRow(await tx`
            SELECT id, nickname, status FROM participants
            WHERE id = ${participantId} LIMIT 1
          `);
          if (!participant || textValue(participant.status) !== "active") {
            throw Object.assign(new Error("Активный участник не найден."), { statusCode: 404 });
          }

          const blockedRows = await tx`SELECT term FROM nickname_blocklist`;
          const blocked = (blockedRows?.[0] ?? []).some(row => {
            const term = textValue(row.term).toLocaleLowerCase("ru-RU")
              .replace(/[^a-zа-яё0-9]/g, "");
            return term.length > 0 && normalized.includes(term);
          });
          if (blocked) {
            throw Object.assign(new Error("Этот ник не подходит. Выбери корректное имя без грубых слов."), { statusCode: 400 });
          }

          const duplicate = firstRow(await tx`
            SELECT id FROM participants
            WHERE id != ${participantId}
              AND Unicode::ToLower(nickname) = Unicode::ToLower(${nickname})
            LIMIT 1
          `);
          if (duplicate) {
            throw Object.assign(new Error("Такой игровой ник уже занят."), { statusCode: 409 });
          }

          const oldNickname = textValue(participant.nickname) ?? "";
          const oldNormalized = oldNickname.toLocaleLowerCase("ru-RU")
            .replace(/[^a-zа-яё0-9]/g, "");
          const key = firstRow(await tx`
            SELECT user_id FROM auth_identity_keys
            WHERE identity_type = ${"nickname"} AND normalized_value = ${normalized}
            LIMIT 1
          `);
          if (key && uuidValue(key.user_id) !== String(participantId)) {
            throw Object.assign(new Error("Такой игровой ник уже занят."), { statusCode: 409 });
          }
          if (!key) {
            await tx`
              INSERT INTO auth_identity_keys (identity_type, normalized_value, user_id, created_at)
              VALUES (${"nickname"}, ${normalized}, ${participantId}, ${now})
            `;
          }
          await tx`
            UPDATE participants SET nickname = ${nickname} WHERE id = ${participantId}
          `;
          if (oldNormalized && oldNormalized !== normalized) {
            await tx`
              DELETE FROM auth_identity_keys
              WHERE identity_type = ${"nickname"}
                AND normalized_value = ${oldNormalized}
                AND user_id = ${participantId}
            `;
          }
          await tx`
            INSERT INTO nickname_moderation_log (
              id, participant_id, old_nickname, new_nickname, action,
              penalty_amount, reason, actor_id, created_at
            )
            VALUES (
              ${new Uuid(randomUUID())}, ${participantId}, ${oldNickname}, ${nickname},
              ${"admin_correction"}, ${0}, ${new Optional(reason, new TextType())},
              ${actorId}, ${now}
            )
          `;
          return {
            success: true, participant_id: uuidValue(participantId),
            old_nickname: oldNickname, nickname,
          };
        },
      );
    },

    async findRegistrationConflicts(username, normalizedNickname, email = "") {
      // Login, nickname and email reservations are resolved together.
      const [loginResult, nicknameResult, emailResult] = await Promise.all([
        sql`
          SELECT user_id FROM auth_identity_keys
          WHERE identity_type = ${"username"} AND normalized_value = ${username}
          LIMIT 1
        `,
        sql`
          SELECT user_id FROM auth_identity_keys
          WHERE identity_type = ${"nickname"} AND normalized_value = ${normalizedNickname}
          LIMIT 1
        `,
        sql`
          SELECT user_id FROM auth_identity_keys
          WHERE identity_type = ${"email"} AND normalized_value = ${email}
          LIMIT 1
        `,
      ]);
      return {
        login: firstRow(loginResult),
        nickname: firstRow(nicknameResult),
        email: firstRow(emailResult),
      };
    },
    async findAccountByUsername(username) {
      // Resolve identity and account in one YDB round trip.
      const row = firstRow(await sql`
        SELECT a.user_id AS user_id, a.username AS username,
               a.password_hash AS password_hash,
               a.password_hash_scheme AS password_hash_scheme,
               a.auth_state AS auth_state,
               a.must_reset_password AS must_reset_password
        FROM auth_identity_keys AS k
        INNER JOIN accounts AS a ON a.user_id = k.user_id
        WHERE k.identity_type = ${"username"}
          AND k.normalized_value = ${username}
        LIMIT 1
      `);
      if (!row) return null;
      return {
        user_id: uuidValue(row.user_id), username: textValue(row.username),
        password_hash: textValue(row.password_hash),
        password_hash_scheme: textValue(row.password_hash_scheme),
        auth_state: textValue(row.auth_state),
        must_reset_password: row.must_reset_password,
      };
    },
    async findLoginContextByUsername(username) {
      // Avoid a multi-table JOIN in the hot login path. Resolve the indexed
      // identity key first, then fetch the account/profile rows by primary key.
      const identity = firstRow(await sql`
        SELECT user_id FROM auth_identity_keys
        WHERE identity_type = ${"username"}
          AND normalized_value = ${username}
        LIMIT 1
      `);
      if (!identity) return null;
      const userId = uuidValue(identity.user_id);
      const id = new Uuid(userId);
      const [accountResult, participantResult, staffResult] = await Promise.all([
        sql`
          SELECT user_id, username, password_hash, password_hash_scheme,
                 auth_state, must_reset_password
          FROM accounts WHERE user_id = ${id} LIMIT 1
        `,
        sql`
          SELECT id, full_name, nickname, username, status,
                 must_change_password, temporary_password_expires_at,
                 avatar_url, avatar_config
          FROM participants WHERE id = ${id} LIMIT 1
        `,
        sql`
          SELECT user_id, display_name, role, is_active
          FROM staff_profiles WHERE user_id = ${id} LIMIT 1
        `,
      ]);
      const accountRow = firstRow(accountResult);
      if (!accountRow) return null;
      const participantRow = firstRow(participantResult);
      const staffRow = firstRow(staffResult);
      return {
        account: {
          user_id: uuidValue(accountRow.user_id),
          username: textValue(accountRow.username),
          password_hash: textValue(accountRow.password_hash),
          password_hash_scheme: textValue(accountRow.password_hash_scheme),
          auth_state: textValue(accountRow.auth_state),
          must_reset_password: accountRow.must_reset_password,
        },
        participant: participantRow ? {
          id: uuidValue(participantRow.id),
          full_name: textValue(participantRow.full_name),
          nickname: textValue(participantRow.nickname),
          username: textValue(participantRow.username),
          status: textValue(participantRow.status),
          must_change_password: participantRow.must_change_password,
          temporary_password_expires_at: participantRow.temporary_password_expires_at,
          avatar_url: textValue(participantRow.avatar_url),
          avatar_config: textValue(participantRow.avatar_config),
        } : null,
        staff: staffRow ? {
          user_id: uuidValue(staffRow.user_id),
          display_name: textValue(staffRow.display_name),
          role: textValue(staffRow.role),
          is_active: staffRow.is_active,
        } : null,
      };
    },
    async findParticipantById(userId) {
      const row = firstRow(await sql`
        SELECT id, full_name, nickname, username, status,
               must_change_password, temporary_password_expires_at,
               avatar_url, avatar_config
        FROM participants WHERE id = ${new Uuid(userId)} LIMIT 1
      `);
      if (!row) return null;
      return {
        id: uuidValue(row.id), full_name: row.full_name, nickname: row.nickname,
        username: row.username, status: row.status,
        must_change_password: row.must_change_password,
        temporary_password_expires_at: row.temporary_password_expires_at,
        avatar_url: row.avatar_url, avatar_config: row.avatar_config,
      };
    },
    async findStaffProfileById(userId) {
      const row = firstRow(await sql`
        SELECT user_id, display_name, role, is_active
        FROM staff_profiles WHERE user_id = ${new Uuid(userId)} LIMIT 1
      `);
      if (!row) return null;
      return {
        user_id: uuidValue(row.user_id), display_name: row.display_name,
        role: row.role, is_active: row.is_active,
      };
    },
    async findAccountById(userId) {
      const row = firstRow(await sql`
        SELECT user_id, username, password_hash, password_hash_scheme,
               auth_state, must_reset_password
        FROM accounts WHERE user_id = ${new Uuid(userId)} LIMIT 1
      `);
      if (!row) return null;
      return {
        user_id: uuidValue(row.user_id), username: row.username,
        password_hash: textValue(row.password_hash),
        password_hash_scheme: row.password_hash_scheme,
        auth_state: row.auth_state, must_reset_password: row.must_reset_password,
      };
    },
    async findParticipantByUsername(username) {
      const row = firstRow(await sql`
        SELECT id, full_name, nickname, username, status, must_change_password,
               temporary_password_expires_at, temporary_password_claimed_at
        FROM participants WHERE username = ${username} LIMIT 1
      `);
      if (!row) return null;
      return { id: uuidValue(row.id), full_name: row.full_name, nickname: row.nickname,
        username: row.username, status: row.status,
        must_change_password: row.must_change_password,
        temporary_password_expires_at: row.temporary_password_expires_at,
        temporary_password_claimed_at: row.temporary_password_claimed_at };
    },
    async findParticipantByNormalizedNickname(normalizedNickname) {
      const identity = firstRow(await sql`
        SELECT user_id FROM auth_identity_keys
        WHERE identity_type = ${"nickname"} AND normalized_value = ${normalizedNickname}
        LIMIT 1
      `);
      if (!identity) return null;
      const row = firstRow(await sql`
        SELECT id, nickname FROM participants
        WHERE id = ${new Uuid(uuidValue(identity.user_id))} LIMIT 1
      `);
      return row ? { id: uuidValue(row.id), nickname: row.nickname } : null;
    },
    async findBlockedNicknameTerms() {
      const result = await sql`SELECT term FROM nickname_blocklist`;
      return (result?.[0] ?? []).map(row => textValue(row.term));
    },
    async createParticipantAccount(data) {
      const userId = new Uuid(data.user_id);
      const now = new Date(data.created_at);
      const normalizedNickname = data.nickname.toLocaleLowerCase("ru-RU").replace(/[^a-zа-яё0-9]/g, "");
      await sql.begin(async (tx) => {
        await tx`
          INSERT INTO auth_identity_keys (identity_type, normalized_value, user_id, created_at)
          VALUES (${"username"}, ${data.username}, ${userId}, ${now})
        `;
        await tx`
          INSERT INTO auth_identity_keys (identity_type, normalized_value, user_id, created_at)
          VALUES (${"nickname"}, ${normalizedNickname}, ${userId}, ${now})
        `;
        await tx`
          INSERT INTO auth_identity_keys (identity_type, normalized_value, user_id, created_at)
          VALUES (${"email"}, ${data.email}, ${userId}, ${now})
        `;
        await tx`
          INSERT INTO accounts
            (user_id, username, password_hash, password_hash_scheme, auth_state,
             must_reset_password, created_at, password_changed_at)
          VALUES
            (${userId}, ${data.username}, ${passwordHashBytes(data.password_hash)}, ${data.password_hash_scheme},
             ${data.auth_state}, ${data.must_reset_password}, ${now}, ${now})
        `;
        await tx`
          INSERT INTO participants
            (id, full_name, nickname, username, email, status, created_at,
             must_change_password, temporary_password_expires_at,
             temporary_password_claimed_at, avatar_url, avatar_config, access_role)
          VALUES
            (${userId}, ${data.full_name}, ${data.nickname}, ${data.username}, ${data.email}, ${data.status},
             ${now}, ${data.must_change_password}, NULL, NULL, NULL,
             ${data.avatar_config}, ${data.access_role})
        `;
      });
    },
    async updatePassword(userId, passwordHash, changedAt, options = {}) {
      const id = new Uuid(userId);
      await sql.begin(async (tx) => {
        await tx`
          UPDATE accounts SET password_hash = ${passwordHashBytes(passwordHash)},
            password_hash_scheme = ${"bcrypt"}, must_reset_password = ${false},
            password_changed_at = ${new Date(changedAt)}
          WHERE user_id = ${id}
        `;
        if (options.clearTemporary) {
          await tx`
            UPDATE participants SET must_change_password = ${false},
              temporary_password_expires_at = NULL, temporary_password_claimed_at = NULL
            WHERE id = ${id}
          `;
        }
        await tx`UPDATE auth_sessions SET revoked_at = ${new Date(changedAt)}
          WHERE user_id = ${id} AND revoked_at IS NULL`;
      });
    },
    async consumeTemporaryPasswordAndUpdatePassword(userId, passwordHash, claimedAt) {
      const id = new Uuid(userId);
      return sql.begin(async (tx) => {
        const participant = firstRow(await tx`
          SELECT must_change_password, temporary_password_claimed_at, temporary_password_expires_at
          FROM participants WHERE id = ${id} LIMIT 1
        `);
        if (!participant || participant.must_change_password !== true ||
            participant.temporary_password_claimed_at ||
            !participant.temporary_password_expires_at ||
            new Date(participant.temporary_password_expires_at).getTime() <= new Date(claimedAt).getTime()) return false;
        await tx`UPDATE participants SET must_change_password = ${false},
          temporary_password_claimed_at = ${new Date(claimedAt)},
          temporary_password_expires_at = NULL WHERE id = ${id}`;
        await tx`UPDATE accounts SET password_hash = ${passwordHashBytes(passwordHash)},
          password_hash_scheme = ${"bcrypt"}, must_reset_password = ${false},
          password_changed_at = ${new Date(claimedAt)} WHERE user_id = ${id}`;
        await tx`UPDATE auth_sessions SET revoked_at = ${new Date(claimedAt)}
          WHERE user_id = ${id} AND revoked_at IS NULL`;
        return true;
      });
    },
    async setTemporaryPassword(userId, passwordHash, expiresAt, changedAt) {
      const id = new Uuid(userId);
      await sql.begin(async (tx) => {
        await tx`UPDATE accounts SET password_hash = ${passwordHashBytes(passwordHash)},
          password_hash_scheme = ${"bcrypt"}, must_reset_password = ${true}
          WHERE user_id = ${id}`;
        await tx`UPDATE participants SET must_change_password = ${true},
          temporary_password_expires_at = ${new Date(expiresAt)},
          temporary_password_claimed_at = NULL WHERE id = ${id}`;
        await tx`UPDATE auth_sessions SET revoked_at = ${new Date(changedAt)}
          WHERE user_id = ${id} AND revoked_at IS NULL`;
      });
    },
    async createPasswordResetRequest(input) {
      const now = new Date(input.requested_at);
      const username = String(input.username ?? "");
      return sql.begin(
        { isolation: "serializableReadWrite", idempotent: true },
        async (tx) => {
          const participant = firstRow(await tx`
            SELECT id, full_name, nickname, status
            FROM participants WHERE username = ${username} LIMIT 1
          `);
          const normalizeName = value => String(value ?? "").trim()
            .replace(/\s+/g, " ").toLocaleLowerCase("ru-RU");
          const normalizeNick = value => String(value ?? "").toLocaleLowerCase("ru-RU")
            .replace(/[^a-zа-яё0-9]/g, "");
          const matches = participant &&
            participant.status === "active" &&
            normalizeName(textValue(participant.full_name)) === input.normalized_full_name &&
            normalizeNick(textValue(participant.nickname)) === input.normalized_nickname;
          if (!matches) return { created: false };

          const duplicateSince = new Date(now.getTime() - 15 * 60 * 1000);
          const activeRequest = firstRow(await tx`
            SELECT id FROM password_reset_requests
            WHERE username = ${username} AND created_at >= ${duplicateSince}
              AND (status = ${"new"} OR status = ${"in_progress"})
            ORDER BY created_at DESC LIMIT 1
          `);
          if (activeRequest) return { created: false, duplicate: true };

          const requestId = new Uuid(randomUUID());
          await tx`
            INSERT INTO password_reset_requests
              (id, username, full_name, nickname, participant_id, status, created_at, updated_at)
            VALUES
              (${requestId}, ${username}, ${textValue(participant.full_name)},
               ${textValue(participant.nickname)}, ${new Uuid(uuidValue(participant.id))},
               ${"new"}, ${now}, ${now})
          `;
          const admins = await tx`
            SELECT user_id FROM staff_profiles
            WHERE role = ${"admin"} AND is_active = ${true}
          `;
          for (const admin of (admins?.[0] ?? [])) {
            const adminId = new Uuid(uuidValue(admin.user_id));
            const notificationId = new Uuid(randomUUID());
            await tx`
              INSERT INTO notifications
                (id, user_id, actor_id, type, title, body, link, created_at)
              VALUES
                (${notificationId}, ${adminId}, ${new Uuid(uuidValue(participant.id))},
                 ${"password_reset_request"}, ${"Запрос на восстановление пароля"},
                 ${"Новый запрос от " + textValue(participant.full_name) + " · " + username},
                 ${"./admin-yandex.html"}, ${now})
            `;
            const preferences = firstRow(await tx`
              SELECT push_enabled, password_reset_requests FROM notification_preferences
              WHERE user_id = ${adminId} LIMIT 1
            `);
            if (preferences?.push_enabled === true && preferences?.password_reset_requests === true) {
              await tx`
                INSERT INTO push_delivery_outbox
                  (notification_id, status, attempts, next_attempt_at, lease_until,
                   last_error, created_at, updated_at)
                VALUES
                  (${notificationId}, ${"pending"}, ${0}, ${now}, NULL, NULL, ${now}, ${now})
              `;
            }
          }
          return { created: true };
        },
      );
    },

    async listPasswordResetRequests(adminId) {
      const adminUuid = new Uuid(adminId);
      return sql.begin(async (tx) => {
        const staff = firstRow(await tx`
          SELECT role, is_active FROM staff_profiles
          WHERE user_id = ${adminUuid} LIMIT 1
        `);
        if (!staff || staff.is_active !== true || staff.role !== "admin") {
          throw Object.assign(new Error("Недостаточно прав."), { statusCode: 403 });
        }
        const result = await tx`
          SELECT id, username, full_name, nickname, participant_id, status,
                 admin_note, created_at, updated_at, resolved_at, handled_by
          FROM password_reset_requests
          ORDER BY created_at DESC LIMIT 50
        `;
        return {
          success: true,
          requests: (result?.[0] ?? []).map(row => ({
            id: uuidValue(row.id),
            username: textValue(row.username),
            full_name: textValue(row.full_name),
            nickname: textValue(row.nickname),
            participant_id: uuidValue(row.participant_id),
            status: textValue(row.status),
            admin_note: textValue(row.admin_note),
            created_at: row.created_at,
            updated_at: row.updated_at,
            resolved_at: row.resolved_at,
            handled_by: uuidValue(row.handled_by),
          })),
        };
      });
    },

    async markPasswordResetRequestInProgress(input) {
      const adminId = new Uuid(input.admin_id);
      const requestId = new Uuid(input.request_id);
      const now = new Date(input.now);
      const note = typeof input.admin_note === "string" ? input.admin_note.trim() : "";
      return sql.begin(
        { isolation: "serializableReadWrite", idempotent: true },
        async (tx) => {
          const staff = firstRow(await tx`
            SELECT role, is_active FROM staff_profiles
            WHERE user_id = ${adminId} LIMIT 1
          `);
          if (!staff || staff.is_active !== true || staff.role !== "admin") {
            throw Object.assign(new Error("Недостаточно прав."), { statusCode: 403 });
          }
          const request = firstRow(await tx`
            SELECT id, status FROM password_reset_requests
            WHERE id = ${requestId} LIMIT 1
          `);
          if (!request) throw Object.assign(new Error("Запрос не найден."), { statusCode: 404 });
          if (!["new", "in_progress"].includes(textValue(request.status))) {
            throw Object.assign(new Error("Этот запрос уже обработан."), { statusCode: 409 });
          }
          await tx`
            UPDATE password_reset_requests
            SET status = ${"in_progress"},
                admin_note = ${new Optional(note ? new Text(note) : null, new TextType())},
                updated_at = ${now}, handled_by = ${adminId}
            WHERE id = ${requestId}
          `;
          return { success: true };
        },
      );
    },

    async rejectPasswordResetRequest(input) {
      const adminId = new Uuid(input.admin_id);
      const requestId = new Uuid(input.request_id);
      const now = new Date(input.now);
      const note = typeof input.admin_note === "string" ? input.admin_note.trim() : "";
      return sql.begin(
        { isolation: "serializableReadWrite", idempotent: true },
        async (tx) => {
          const staff = firstRow(await tx`
            SELECT role, is_active FROM staff_profiles
            WHERE user_id = ${adminId} LIMIT 1
          `);
          if (!staff || staff.is_active !== true || staff.role !== "admin") {
            throw Object.assign(new Error("Недостаточно прав."), { statusCode: 403 });
          }
          const request = firstRow(await tx`
            SELECT id, status FROM password_reset_requests
            WHERE id = ${requestId} LIMIT 1
          `);
          if (!request) throw Object.assign(new Error("Запрос не найден."), { statusCode: 404 });
          if (!["new", "in_progress"].includes(textValue(request.status))) {
            throw Object.assign(new Error("Этот запрос уже обработан."), { statusCode: 409 });
          }
          await tx`
            UPDATE password_reset_requests
            SET status = ${"rejected"},
                admin_note = ${new Optional(note ? new Text(note) : null, new TextType())},
                updated_at = ${now}, resolved_at = ${now}, handled_by = ${adminId}
            WHERE id = ${requestId}
          `;
          return { success: true };
        },
      );
    },

    async issuePasswordResetRequest(input) {
      const adminId = new Uuid(input.admin_id);
      const requestId = new Uuid(input.request_id);
      const now = new Date(input.now);
      const expiresAt = new Date(input.expires_at);
      const passwordHash = passwordHashBytes(input.password_hash);
      const note = typeof input.admin_note === "string" && input.admin_note.trim()
        ? input.admin_note.trim()
        : "Временный пароль выдан участнику.";
      return sql.begin(
        { isolation: "serializableReadWrite", idempotent: true },
        async (tx) => {
          const staff = firstRow(await tx`
            SELECT role, is_active FROM staff_profiles
            WHERE user_id = ${adminId} LIMIT 1
          `);
          if (!staff || staff.is_active !== true || staff.role !== "admin") {
            throw Object.assign(new Error("Недостаточно прав."), { statusCode: 403 });
          }
          const request = firstRow(await tx`
            SELECT id, username, participant_id, status
            FROM password_reset_requests WHERE id = ${requestId} LIMIT 1
          `);
          if (!request) throw Object.assign(new Error("Запрос не найден."), { statusCode: 404 });
          if (!["new", "in_progress"].includes(textValue(request.status))) {
            throw Object.assign(new Error("Этот запрос уже обработан."), { statusCode: 409 });
          }
          const participantId = uuidValue(request.participant_id);
          if (!participantId) {
            throw Object.assign(new Error("У запроса нет связанного активного аккаунта."), { statusCode: 409 });
          }
          const id = new Uuid(participantId);
          const participant = firstRow(await tx`
            SELECT status FROM participants WHERE id = ${id} LIMIT 1
          `);
          const account = firstRow(await tx`
            SELECT user_id FROM accounts WHERE user_id = ${id} LIMIT 1
          `);
          if (!participant || participant.status !== "active" || !account) {
            throw Object.assign(new Error("Активный аккаунт участника больше недоступен."), { statusCode: 409 });
          }

          await tx`
            UPDATE accounts
            SET password_hash = ${passwordHash}, password_hash_scheme = ${"bcrypt"},
                must_reset_password = ${true}, password_changed_at = ${now}
            WHERE user_id = ${id}
          `;
          await tx`
            UPDATE participants
            SET must_change_password = ${true},
                temporary_password_expires_at = ${expiresAt},
                temporary_password_claimed_at = NULL
            WHERE id = ${id}
          `;
          await tx`
            UPDATE auth_sessions SET revoked_at = ${now}
            WHERE user_id = ${id} AND revoked_at IS NULL
          `;
          await tx`
            UPDATE password_reset_requests
            SET status = ${"completed"},
                admin_note = ${new Optional(new Text(note.slice(0, 2000)), new TextType())},
                updated_at = ${now}, resolved_at = ${now}, handled_by = ${adminId}
            WHERE id = ${requestId}
          `;
          return { username: textValue(request.username) };
        },
      );
    },

    async updateParticipantEmail(input) {
      const adminId = new Uuid(input.admin_id);
      const participantId = new Uuid(input.participant_id);
      const email = String(input.email ?? "").trim().toLowerCase();
      const now = new Date();
      return sql.begin(
        { isolation: "serializableReadWrite", idempotent: true },
        async (tx) => {
          const staff = firstRow(await tx`
            SELECT role, is_active FROM staff_profiles WHERE user_id = ${adminId} LIMIT 1
          `);
          if (!staff || staff.is_active !== true || !["admin", "creator"].includes(textValue(staff.role))) {
            throw Object.assign(new Error("Недостаточно прав."), { statusCode: 403 });
          }
          const participant = firstRow(await tx`
            SELECT id, email FROM participants WHERE id = ${participantId} LIMIT 1
          `);
          if (!participant) throw Object.assign(new Error("Участник не найден."), { statusCode: 404 });
          const duplicate = firstRow(await tx`
            SELECT user_id FROM auth_identity_keys
            WHERE identity_type = ${"email"} AND normalized_value = ${email} LIMIT 1
          `);
          if (duplicate && uuidValue(duplicate.user_id) !== String(participantId)) {
            throw Object.assign(new Error("Этот адрес электронной почты уже привязан к другому аккаунту."), { statusCode: 409 });
          }
          const oldEmail = textValue(participant.email) ?? "";
          if (oldEmail && oldEmail !== email) {
            await tx`DELETE FROM auth_identity_keys
              WHERE identity_type = ${"email"} AND normalized_value = ${oldEmail} AND user_id = ${participantId}`;
          }
          if (!duplicate) {
            await tx`
              INSERT INTO auth_identity_keys (identity_type, normalized_value, user_id, created_at)
              VALUES (${"email"}, ${email}, ${participantId}, ${now})
            `;
          }
          await tx`UPDATE participants SET email = ${email} WHERE id = ${participantId}`;
          return { success: true, participant_id: String(participantId), email };
        },
      );
    },

    async createParticipantPasswordResetToken(input) {
      const adminId = new Uuid(input.admin_id);
      const participantId = new Uuid(input.participant_id);
      const now = new Date(input.created_at);
      return sql.begin(
        { isolation: "serializableReadWrite", idempotent: true },
        async (tx) => {
          const staff = firstRow(await tx`
            SELECT role, is_active FROM staff_profiles WHERE user_id = ${adminId} LIMIT 1
          `);
          if (!staff || staff.is_active !== true || !["admin", "creator"].includes(textValue(staff.role))) {
            throw Object.assign(new Error("Недостаточно прав."), { statusCode: 403 });
          }
          const participant = firstRow(await tx`
            SELECT id, username, email, status FROM participants WHERE id = ${participantId} LIMIT 1
          `);
          const email = textValue(participant?.email) ?? "";
          if (!participant || textValue(participant.status) !== "active" || !email) {
            throw Object.assign(new Error("У участника не указан адрес электронной почты."), { statusCode: 409 });
          }
          await tx`DELETE FROM participant_password_reset_tokens WHERE participant_id = ${participantId}`;
          await tx`
            INSERT INTO participant_password_reset_tokens (participant_id, token_hash, created_at)
            VALUES (${participantId}, ${input.token_hash}, ${now})
          `;
          return { username: textValue(participant.username), email };
        },
      );
    },

    async consumeParticipantPasswordResetToken(input) {
      const now = new Date(input.changed_at);
      const passwordHash = passwordHashBytes(input.password_hash);
      return sql.begin(
        { isolation: "serializableReadWrite", idempotent: true },
        async (tx) => {
          const token = firstRow(await tx`
            SELECT participant_id FROM participant_password_reset_tokens
            WHERE token_hash = ${input.token_hash} LIMIT 1
          `);
          if (!token) return false;
          const participantId = new Uuid(uuidValue(token.participant_id));
          const participant = firstRow(await tx`
            SELECT status FROM participants WHERE id = ${participantId} LIMIT 1
          `);
          const account = firstRow(await tx`
            SELECT user_id FROM accounts WHERE user_id = ${participantId} LIMIT 1
          `);
          if (!participant || textValue(participant.status) !== "active" || !account) return false;
          await tx`
            UPDATE accounts SET password_hash = ${passwordHash},
              password_hash_scheme = ${"bcrypt"}, must_reset_password = ${false},
              password_changed_at = ${now}
            WHERE user_id = ${participantId}
          `;
          await tx`
            UPDATE participants SET must_change_password = ${false},
              temporary_password_expires_at = NULL, temporary_password_claimed_at = NULL
            WHERE id = ${participantId}
          `;
          await tx`
            UPDATE auth_sessions SET revoked_at = ${now}
            WHERE user_id = ${participantId} AND revoked_at IS NULL
          `;
          await tx`DELETE FROM participant_password_reset_tokens WHERE participant_id = ${participantId}`;
          return true;
        },
      );
    },

    async getOwnProfile(userId) {
      const row = firstRow(await sql`
        SELECT id, full_name, nickname, username, status, avatar_url,
               avatar_config, access_role, must_change_password
        FROM participants WHERE id = ${new Uuid(userId)} LIMIT 1
      `);
      if (!row || row.status !== "active") return null;
      let avatarConfig = textValue(row.avatar_config);
      if (typeof avatarConfig === "string") {
        try { avatarConfig = JSON.parse(avatarConfig); } catch { avatarConfig = {}; }
      }
      return {
        id: uuidValue(row.id), full_name: row.full_name, nickname: row.nickname,
        username: row.username, status: row.status, avatar_url: row.avatar_url ?? null,
        avatar_config: avatarConfig ?? {}, access_role: row.access_role,
        must_change_password: row.must_change_password,
      };
    },
    async updateOwnAvatarUrl(userId, avatarUrl) {
      const id = new Uuid(userId);
      await sql`
        UPDATE participants SET avatar_url = ${avatarUrl}
        WHERE id = ${id} AND status = ${"active"}
      `;
      return this.getOwnProfile(userId);
    },
    async updateOwnAvatarConfig(userId, avatarConfig) {
      const id = new Uuid(userId);
      await sql`
        UPDATE participants SET avatar_config = ${JSON.stringify(avatarConfig)}
        WHERE id = ${id} AND status = ${"active"}
      `;
      return this.getOwnProfile(userId);
    },
    async getAuthenticatedProfile(userId) {
      const id = new Uuid(userId);
      const [participantResult, staffResult] = await Promise.all([
        sql`
          SELECT id, full_name, nickname, username, status, avatar_url,
                 avatar_config, access_role, must_change_password
          FROM participants WHERE id = ${id} LIMIT 1
        `,
        sql`
          SELECT user_id, display_name, role, is_active
          FROM staff_profiles WHERE user_id = ${id} LIMIT 1
        `,
      ]);
      const participantRow = firstRow(participantResult);
      const staffRow = firstRow(staffResult);
      const participant = participantRow ? {
        id: uuidValue(participantRow.id),
        full_name: participantRow.full_name,
        nickname: participantRow.nickname,
        username: participantRow.username,
        status: participantRow.status,
        avatar_url: participantRow.avatar_url ?? null,
        avatar_config: textValue(participantRow.avatar_config),
        access_role: participantRow.access_role,
        must_change_password: participantRow.must_change_password,
      } : null;
      const staff = staffRow ? {
        user_id: uuidValue(staffRow.user_id),
        display_name: staffRow.display_name,
        role: staffRow.role,
        is_active: staffRow.is_active,
      } : null;
      const activeParticipant = participant?.status === "active" ? participant : null;
      const activeStaff = staff?.is_active === true ? staff : null;
      if (!activeParticipant && !activeStaff) return null;
      return { participant: activeParticipant, staff: activeStaff };
    },
    async createSessionPair(pair) {
      const userId = new Uuid(pair.user_id);
      // Both token rows are inserted by one atomic YQL statement. This avoids
      // a transaction setup plus two separate database round trips on login.
      await sql`
        INSERT INTO auth_sessions
          (token_hash, session_id, user_id, token_type, created_at, expires_at)
        VALUES
          (${pair.access.token_hash}, ${pair.session_id}, ${userId},
           ${"access"}, ${new Date(pair.created_at)}, ${new Date(pair.access.expires_at)}),
          (${pair.refresh.token_hash}, ${pair.session_id}, ${userId},
           ${"refresh"}, ${new Date(pair.created_at)}, ${new Date(pair.refresh.expires_at)})
      `;
    },
    async findSessionByTokenHash(tokenHash) {
      const row = firstRow(await sql`
        SELECT token_hash, session_id, user_id, token_type,
               created_at, expires_at, revoked_at, replaced_by_hash
        FROM auth_sessions WHERE token_hash = ${tokenHash} LIMIT 1
      `);
      if (!row) return null;
      return {
        token_hash: row.token_hash, session_id: row.session_id,
        user_id: uuidValue(row.user_id), token_type: row.token_type,
        created_at: row.created_at, expires_at: row.expires_at,
        revoked_at: row.revoked_at, replaced_by_hash: row.replaced_by_hash,
      };
    },
    async rotateRefreshSession(args) {
      return sql.begin(async (tx) => {
        const old = firstRow(await tx`
          SELECT token_hash, session_id, user_id, token_type, expires_at, revoked_at
          FROM auth_sessions WHERE token_hash = ${args.old_refresh_hash} LIMIT 1
        `);
        if (!old || old.token_type !== "refresh" || old.revoked_at ||
            String(old.session_id) !== args.session_id ||
            uuidValue(old.user_id) !== args.user_id ||
            new Date(old.expires_at).getTime() <= new Date(args.revoked_at).getTime()) return false;
        await tx`
          UPDATE auth_sessions SET revoked_at = ${new Date(args.revoked_at)},
            replaced_by_hash = ${args.refresh.token_hash}
          WHERE token_hash = ${args.old_refresh_hash}
        `;
        await tx`
          INSERT INTO auth_sessions
            (token_hash, session_id, user_id, token_type, created_at, expires_at)
          VALUES (${args.access.token_hash}, ${args.session_id}, ${new Uuid(args.user_id)},
                  ${"access"}, ${new Date(args.revoked_at)}, ${new Date(args.access.expires_at)})
        `;
        await tx`
          INSERT INTO auth_sessions
            (token_hash, session_id, user_id, token_type, created_at, expires_at)
          VALUES (${args.refresh.token_hash}, ${args.session_id}, ${new Uuid(args.user_id)},
                  ${"refresh"}, ${new Date(args.revoked_at)}, ${new Date(args.refresh.expires_at)})
        `;
        return true;
      });
    },
    async consumeRateLimit({ bucket_hash, window_start }) {
      // One serializable YQL statement reads and increments the same primary-key
      // row. The SDK retries transient transaction conflicts for single queries.
      const row = firstRow(await sql`
        UPSERT INTO auth_rate_limits (bucket_hash, window_start, request_count)
        SELECT
          ${bucket_hash} AS bucket_hash,
          ${new Date(window_start)} AS window_start,
          COALESCE(MAX(request_count), 0u) + 1u AS request_count
        FROM auth_rate_limits
        WHERE bucket_hash = ${bucket_hash}
          AND window_start = ${new Date(window_start)}
        RETURNING request_count
      `);
      return Number(row?.request_count ?? 0);
    },
    async revokeSessionFamily(sessionId, revokedAt) {
      await sql`
        UPDATE auth_sessions SET revoked_at = ${new Date(revokedAt)}
        WHERE session_id = ${sessionId} AND revoked_at IS NULL
      `;
    },
  };
}
