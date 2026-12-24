import { Uuid } from "@ydbjs/value/primitive";

function firstRow(result) { return result?.[0]?.[0] ?? null; }
function asId(value) { return value == null ? null : String(value); }
function asText(value) {
  return value == null ? null
    : value instanceof Uint8Array ? new TextDecoder().decode(value)
    : String(value);
}

function decodeAvatarConfig(value) {
  const decoded = asText(value);
  if (!decoded) return {};
  try { return typeof decoded === "string" ? JSON.parse(decoded) : decoded; }
  catch { return {}; }
}

/**
 * Restricted repository for the general App API.
 *
 * Intentionally has no methods for accounts, password hashes, identity keys,
 * session creation/rotation/revocation, or temporary password operations.
 */
export function createYdbAppSessionRepository(sql) {
  if (typeof sql !== "function" || typeof sql.begin !== "function") {
    throw new TypeError("A configured @ydbjs/query client is required");
  }

  return {
    async findSessionByTokenHash(tokenHash) {
      const row = firstRow(await sql`
        SELECT token_hash, session_id, user_id, token_type,
               created_at, expires_at, revoked_at, replaced_by_hash
        FROM auth_sessions
        WHERE token_hash = ${tokenHash}
        LIMIT 1
      `);
      if (!row) return null;
      return {
        token_hash: row.token_hash,
        session_id: row.session_id,
        user_id: asId(row.user_id),
        token_type: row.token_type,
        created_at: row.created_at,
        expires_at: row.expires_at,
        revoked_at: row.revoked_at,
        replaced_by_hash: row.replaced_by_hash,
      };
    },

    async findParticipantById(userId) {
      const row = firstRow(await sql`
        SELECT id, status
        FROM participants
        WHERE id = ${new Uuid(userId)}
        LIMIT 1
      `);
      return row ? { id: asId(row.id), status: row.status } : null;
    },

    async findStaffProfileById(userId) {
      const row = firstRow(await sql`
        SELECT user_id, display_name, role, is_active
        FROM staff_profiles
        WHERE user_id = ${new Uuid(userId)}
        LIMIT 1
      `);
      return row ? {
        user_id: asId(row.user_id),
        display_name: asText(row.display_name),
        role: row.role,
        is_active: row.is_active,
      } : null;
    },

    async consumeRateLimit({ bucket_hash, window_start }) {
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
        id: asId(participantRow.id),
        full_name: asText(participantRow.full_name),
        nickname: asText(participantRow.nickname),
        username: asText(participantRow.username),
        status: participantRow.status,
        avatar_url: asText(participantRow.avatar_url),
        avatar_config: decodeAvatarConfig(participantRow.avatar_config),
        access_role: participantRow.access_role,
        must_change_password: participantRow.must_change_password,
      } : null;
      const staff = staffRow ? {
        user_id: asId(staffRow.user_id),
        display_name: asText(staffRow.display_name),
        role: staffRow.role,
        is_active: staffRow.is_active,
      } : null;
      const activeParticipant = participant?.status === "active" ? participant : null;
      const activeStaff = staff?.is_active === true ? staff : null;
      if (!activeParticipant && !activeStaff) return null;
      return { participant: activeParticipant, staff: activeStaff };
    },

    async getOwnProfile(userId) {
      const row = firstRow(await sql`
        SELECT id, full_name, nickname, username, status, avatar_url,
               avatar_config, access_role, must_change_password
        FROM participants
        WHERE id = ${new Uuid(userId)}
        LIMIT 1
      `);
      if (!row || row.status !== "active") return null;
      return {
        id: asId(row.id),
        full_name: asText(row.full_name),
        nickname: asText(row.nickname),
        username: asText(row.username),
        status: row.status,
        avatar_url: asText(row.avatar_url),
        avatar_config: decodeAvatarConfig(row.avatar_config),
        access_role: row.access_role,
        must_change_password: row.must_change_password,
      };
    },

    async updateOwnAvatarUrl(userId, avatarUrl) {
      if (typeof avatarUrl !== "string" || !/^https:\/\/storage\.yandexcloud\.net\/gorizont-avatars\/(?:gorizont-test\/)?participant-avatars\/[0-9a-f-]{36}\/avatar\.webp$/i.test(avatarUrl)) {
        throw Object.assign(new Error("Некорректный адрес аватара."), { statusCode: 400 });
      }
      const id = new Uuid(userId);
      await sql`
        UPDATE participants
        SET avatar_url = ${avatarUrl}
        WHERE id = ${id} AND status = ${"active"}
      `;
      return this.getOwnProfile(userId);
    },

    async updateOwnAvatarConfig(userId, avatarConfig) {
      await sql`
        UPDATE participants
        SET avatar_config = ${JSON.stringify(avatarConfig)}
        WHERE id = ${new Uuid(userId)} AND status = ${"active"}
      `;
      return this.getOwnProfile(userId);
    },
  };
}
