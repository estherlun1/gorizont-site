import { Uuid } from "@ydbjs/value/primitive";

function firstRow(resultSets) { return resultSets?.[0]?.[0] ?? null; }
function textValue(value) {
  if (value == null) return value;
  return value instanceof Uint8Array ? new TextDecoder().decode(value) : String(value);
}
function uuidValue(value) { return value == null ? null : String(value); }

export function createYdbAuthRepository(sql) {
  if (typeof sql !== "function" || typeof sql.begin !== "function") {
    throw new TypeError("A configured @ydbjs/query client is required");
  }
  return {
    async findAccountByUsername(username) {
      const row = firstRow(await sql`
        SELECT user_id, username, password_hash, password_hash_scheme,
               auth_state, must_reset_password
        FROM accounts WHERE username = ${username} LIMIT 1
      `);
      if (!row) return null;
      return {
        user_id: uuidValue(row.user_id), username: row.username,
        password_hash: textValue(row.password_hash),
        password_hash_scheme: row.password_hash_scheme,
        auth_state: row.auth_state, must_reset_password: row.must_reset_password,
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
      await sql.begin(async (tx) => {
        await tx`
          INSERT INTO auth_sessions
            (token_hash, session_id, user_id, token_type, created_at, expires_at)
          VALUES (${pair.access.token_hash}, ${pair.session_id}, ${userId},
                  ${"access"}, ${new Date(pair.created_at)}, ${new Date(pair.access.expires_at)})
        `;
        await tx`
          INSERT INTO auth_sessions
            (token_hash, session_id, user_id, token_type, created_at, expires_at)
          VALUES (${pair.refresh.token_hash}, ${pair.session_id}, ${userId},
                  ${"refresh"}, ${new Date(pair.created_at)}, ${new Date(pair.refresh.expires_at)})
        `;
      });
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
    async revokeSessionFamily(sessionId, revokedAt) {
      await sql`
        UPDATE auth_sessions SET revoked_at = ${new Date(revokedAt)}
        WHERE session_id = ${sessionId} AND revoked_at IS NULL
      `;
    },
  };
}
