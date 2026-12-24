import { Date as YdbDate, Int16, Timestamp, Uuid } from "@ydbjs/value/primitive";
import { randomUUID } from "node:crypto";
import { setTimeout as sleep } from "node:timers/promises";
import { getDailyReward, getHintCost, getAchievementLevel, getMoscowCalendarDate, validateIdempotencyKey, validatePenalty, resolveWalletType, assertParticipantGameAccess, validateGameCompletionItems } from "./economy-core.js";

function firstRow(resultSets) {
  return resultSets?.[0]?.[0] ?? null;
}

function asText(value) {
  if (value == null) return null;
  if (value instanceof Uint8Array) return new TextDecoder().decode(value);
  return String(value);
}

function parsePayload(value) {
  if (!value) return null;
  try { return JSON.parse(value instanceof Uint8Array ? new TextDecoder().decode(value) : String(value)); }
  catch { return null; }
}

async function runSerializable(sql, callback) {
  for (let attempt = 0; ; attempt += 1) {
    try {
      return await sql.begin({ isolation: "serializableReadWrite", idempotent: true }, callback);
    } catch (error) {
      const message = [error?.message, error?.cause?.message, error?.code, error?.cause?.code]
        .filter(Boolean).join(" ");
      const retryable = /locks invalidated|aborted|overloaded|temporarily unavailable|throughput limit exceeded|resource_exhausted|throttlingexception/i.test(message) &&
        !/SCHEME_ERROR|type annotation|required global index not found|validation error/i.test(message);
      if (!retryable || attempt >= 4) {
        const cause = error?.cause;
        const details = {
          message: error?.message,
          causeMessage: cause?.message,
          causeCode: cause?.code,
          issues: cause?.issues,
        };
        process.stderr.write("YDB transaction failure details: " + JSON.stringify(details, (_key, value) =>
          typeof value === "bigint" ? value.toString() : value
        ) + "\\n");
        throw error;
      }
      await sleep(20 * (2 ** attempt));
    }
  }
}

async function getParticipantAccess(tx, participantId) {
  const participant = firstRow(await tx`
    SELECT status, access_role FROM participants WHERE id = ${participantId} LIMIT 1
  `);
  if (!participant || asText(participant.status) !== "active") {
    const error = new Error("Participant is not active");
    error.code = "PARTICIPANT_NOT_ACTIVE";
    throw error;
  }
  const access = firstRow(await tx`
    SELECT mode FROM site_access_settings WHERE id = ${"global"} LIMIT 1
  `);
  const storedMode = asText(access?.mode) ?? "open_all";
  const mode = storedMode === "winter_test" ? "open_all" : storedMode;
  const staff = firstRow(await tx`
    SELECT role, is_active FROM staff_profiles WHERE user_id = ${participantId} LIMIT 1
  `);
  const privileged = staff?.is_active === true && ["admin", "creator"].includes(asText(staff.role));
  assertParticipantGameAccess(mode, asText(participant.access_role), privileged);
  return { participant, mode, walletType: resolveWalletType(mode) };
}

function requirePrincipal(principal) {
  if (!principal || typeof principal.userId !== "string" || principal.userId.length < 36) {
    const error = new Error("Authenticated principal is required");
    error.code = "UNAUTHENTICATED";
    throw error;
  }
  return new Uuid(principal.userId);
}

function requireKey(key) {
  if (!validateIdempotencyKey(key)) {
    const error = new Error("A valid idempotency key is required");
    error.code = "INVALID_IDEMPOTENCY_KEY";
    throw error;
  }
}

export function createYdbEconomyRepository(sql) {
  if (typeof sql !== "function" || typeof sql.begin !== "function") {
    throw new TypeError("A configured @ydbjs/query client is required");
  }

  return {
    async awardDailyGame(input, principal) {
      requireKey(input.idempotencyKey);
      const reward = getDailyReward(input.gameSlug, input.score);
      validateGameCompletionItems(input.gameSlug, input.itemIds);
      const participantId = requirePrincipal(principal);
      const now = new Date();
      const rewardDate = getMoscowCalendarDate(now);
      const resultId = new Uuid(randomUUID());
      if (!/^\d{4}-\d{2}-\d{2}$/.test(rewardDate ?? "")) {
        throw new TypeError("rewardDate must be YYYY-MM-DD in Europe/Moscow");
      }

      const rewardDateValue = new YdbDate(new Date(`${rewardDate}T00:00:00.000Z`));

      return runSerializable(sql, async (tx) => {
        const previous = firstRow(await tx`
          SELECT participant_id, result_payload FROM operation_idempotency
          WHERE scope = ${"game_completion"} AND idempotency_key = ${input.idempotencyKey}
          LIMIT 1
        `);
        if (previous) {
          if (String(previous.participant_id) !== String(participantId)) {
            const error = new Error("Idempotency key already used");
            error.code = "IDEMPOTENCY_KEY_REUSED";
            throw error;
          }
          return { ...parsePayload(previous.result_payload), duplicate: true };
        }

        const accessContext = await getParticipantAccess(tx, participantId);

        const game = firstRow(await tx`
          SELECT id FROM games
          WHERE slug = ${input.gameSlug} AND is_active = true
          LIMIT 1
        `);
        if (!game) {
          const error = new Error("Game is not active");
          error.code = "GAME_NOT_ACTIVE";
          throw error;
        }

        const gameId = new Uuid(String(game.id));

        await tx`
          INSERT INTO game_results
            (id, participant_id, game_id, score, completed, idempotency_key, created_at)
          VALUES
            (${resultId}, ${participantId}, ${gameId}, ${input.score}, true,
             ${input.idempotencyKey}, ${now})
        `;

        const claim = firstRow(await tx`
          SELECT points_awarded FROM daily_reward_claims
          WHERE participant_id = ${participantId}
            AND game_id = ${gameId}
            AND reward_date = ${rewardDateValue}
          LIMIT 1
        `);

        let pointsAwarded = 0;
        if (!claim) {
          const walletType = accessContext.walletType;
          await tx`
            INSERT INTO daily_reward_claims
              (participant_id, game_id, reward_date, game_result_id,
               points_awarded, wallet_type, created_at)
            VALUES
              (${participantId}, ${gameId}, ${rewardDateValue},
               ${resultId}, ${reward}, ${walletType}, ${now})
          `;
          await tx`
            INSERT INTO game_daily_rewards
              (id, participant_id, game_id, reward_date, points_awarded,
               game_result_id, created_at)
            VALUES
              (${new Uuid(randomUUID())}, ${participantId}, ${gameId},
               ${rewardDateValue}, ${reward}, ${resultId}, ${now})
          `;
          await tx`
            INSERT INTO point_transactions
              (id, participant_id, amount, transaction_type, description,
               idempotency_key, created_by, created_at, wallet_type)
            VALUES
              (${new Uuid(randomUUID())}, ${participantId}, ${reward},
               ${"game_reward"}, ${"Награда за игру: " + input.gameSlug},
               ${"daily:" + input.idempotencyKey}, NULL, ${now}, ${walletType})
          `;
          pointsAwarded = reward;
        }

        const response = {
          resultId: String(resultId),
          pointsAwarded,
          alreadyClaimedToday: Boolean(claim),
          duplicate: false,
        };
        await tx`
          INSERT INTO operation_idempotency
            (scope, idempotency_key, participant_id, operation_type,
             result_payload, created_at)
          VALUES
            (${"game_completion"}, ${input.idempotencyKey}, ${participantId},
             ${"daily_game_reward"}, ${JSON.stringify(response)}, ${now})
        `;
        return response;
      });
    },


    async useGameHint(input, principal) {
      requireKey(input.idempotencyKey);
      if (!["find_difference", "find_difference_1", "find_difference_2", "find_difference_3", "find_difference_4"].includes(input.gameSlug) ||
          typeof input.attemptId !== "string" || input.attemptId.length < 8 || input.attemptId.length > 128 ||
          !Number.isInteger(input.hintNumber) || input.hintNumber < 1 || input.hintNumber > 100) {
        const error = new Error("Invalid hint request");
        error.code = "INVALID_HINT_REQUEST";
        throw error;
      }
      const participantId = requirePrincipal(principal);
      const now = new Date();
      return runSerializable(sql, async (tx) => {
        const previous = firstRow(await tx`
          SELECT participant_id, result_payload FROM operation_idempotency
          WHERE scope = ${"game_hint"} AND idempotency_key = ${input.idempotencyKey}
          LIMIT 1
        `);
        if (previous) {
          const result = parsePayload(previous.result_payload);
          if (String(previous.participant_id) !== String(participantId)) {
            const error = new Error("Idempotency key already used");
            error.code = "IDEMPOTENCY_KEY_REUSED";
            throw error;
          }
          return { ...result, duplicate: true };
        }

        const accessContext = await getParticipantAccess(tx, participantId);

        let state = firstRow(await tx`
          SELECT hints_used FROM hint_attempt_state
          WHERE participant_id = ${participantId}
            AND game_slug = ${input.gameSlug}
            AND attempt_id = ${input.attemptId}
          LIMIT 1
        `);
        if (!state) {
          const initial = Math.min(Math.max(input.hintNumber - 1, 0), 2);
          await tx`
            INSERT INTO hint_attempt_state
              (participant_id, game_slug, attempt_id, hints_used, updated_at)
            VALUES
              (${participantId}, ${input.gameSlug}, ${input.attemptId}, ${initial}, ${now})
          `;
          await tx`
            INSERT INTO game_hint_sessions
              (participant_id, game_slug, attempt_id, hints_used, created_at, updated_at)
            VALUES
              (${participantId}, ${input.gameSlug}, ${input.attemptId}, ${initial}, ${now}, ${now})
          `;
          state = { hints_used: initial };
        }
        const hintNumber = Number(state.hints_used) + 1;
        const cost = getHintCost(hintNumber);
        const balanceRow = firstRow(await tx`
          SELECT COALESCE(SUM(amount), 0) AS balance
          FROM point_transactions VIEW idx_point_transactions_participant_created
          WHERE participant_id = ${participantId}
        `);
        const balance = Number(balanceRow?.balance ?? 0);
        if (balance < cost) {
          return { status: "insufficient_funds", hintNumber, cost, balance, duplicate: false };
        }

        const balanceAfter = balance - cost;
        if (cost > 0) {
          await tx`
            INSERT INTO point_transactions
              (id, participant_id, amount, transaction_type, description,
               idempotency_key, created_by, created_at, wallet_type)
            VALUES
              (${new Uuid(randomUUID())}, ${participantId}, ${-cost},
               ${"hint"}, ${"Подсказка в игре «Найди отличия»"},
               ${input.idempotencyKey}, ${participantId}, ${now}, ${"regular"})
          `;
        }
        await tx`
          INSERT INTO game_hint_uses
            (id, participant_id, game_slug, attempt_id, hint_number,
             cost, idempotency_key, balance_after, created_at)
          VALUES
            (${new Uuid(input.hintUseId)}, ${participantId}, ${input.gameSlug},
             ${input.attemptId}, ${hintNumber}, ${cost},
             ${input.idempotencyKey}, ${balanceAfter}, ${now})
        `;
        await tx`
          UPSERT INTO hint_attempt_state
            (participant_id, game_slug, attempt_id, hints_used, updated_at)
          VALUES
            (${participantId}, ${input.gameSlug}, ${input.attemptId}, ${hintNumber}, ${now})
        `;
        await tx`
          UPSERT INTO game_hint_sessions
            (participant_id, game_slug, attempt_id, hints_used, created_at, updated_at)
          VALUES
            (${participantId}, ${input.gameSlug}, ${input.attemptId}, ${hintNumber}, ${now}, ${now})
        `;
        const response = { status: "used", hintNumber, cost, balance: balanceAfter, duplicate: false };
        await tx`
          INSERT INTO operation_idempotency
            (scope, idempotency_key, participant_id, operation_type, result_payload, created_at)
          VALUES
            (${"game_hint"}, ${input.idempotencyKey}, ${participantId},
             ${"hint"}, ${JSON.stringify(response)}, ${now})
        `;
        return response;
      });
    },

    async recordAchievementEvent(input, principal, { suppressReward = false } = {}) {
      requireKey(input.eventKey);
      const allowedEvents = new Set([
        "backpack_completed", "backpack_forbidden_attempt", "map_item_found", "map_run_completed",
        "difference_level_completed", "difference_all_completed", "memory_completed", "memory_perfect",
        "maze_won", "maze_all_stars", "maze_no_traps", "fires_button_clicked", "character_completed",
        "character_randomized", "avatar_saved", "letter_opened", "maze_star_collected", "maze_trap_triggered",
        "maze_potion_speed", "maze_potion_reveal", "maze_potion_teleport", "maze_potion_phase",
        "maze_all_potions", "maze_one_life", "maze_failed", "maze_recovery", "stereograms_all_completed"
      ]);
      if (!allowedEvents.has(input.event)) {
        const error = new Error("Invalid achievement event");
        error.code = "INVALID_ACHIEVEMENT_EVENT";
        throw error;
      }
      const participantId = requirePrincipal(principal);
      const now = new Date();
      return runSerializable(sql, async (tx) => {
        // Reuse the existing composite-key idempotency table. The participant
        // is part of the scope so identical browser keys cannot collide across users.
        const eventScope = "achievement_event:" + String(participantId);
        const priorResult = firstRow(await tx`
          SELECT participant_id, result_payload
          FROM operation_idempotency
          WHERE scope = ${eventScope} AND idempotency_key = ${input.eventKey}
          LIMIT 1
        `);
        if (priorResult) {
          if (String(priorResult.participant_id) !== String(participantId)) {
            const error = new Error("Idempotency key already used");
            error.code = "IDEMPOTENCY_KEY_REUSED";
            throw error;
          }
          return {
            ...(parsePayload(priorResult.result_payload) ?? { unlocked: [] }),
            duplicate: true,
          };
        }

        // Backward compatibility: events written before this replay payload
        // mechanism only have the legacy key marker and cannot replay a result.
        const priorEvent = firstRow(await tx`
          SELECT event_type
          FROM achievement_event_keys
          WHERE participant_id = ${participantId} AND event_key = ${input.eventKey}
          LIMIT 1
        `);
        if (priorEvent?.event_type) return { unlocked: [], duplicate: true };

        // Keep these lookups scalar and index-friendly. YDB's JOIN projection
        // previously returned an incomplete participant context for this path.
        const participant = firstRow(await tx`
          SELECT status, access_role
          FROM participants
          WHERE id = ${participantId}
          LIMIT 1
        `);
        if (!participant || asText(participant.status) !== "active") {
          const error = new Error("Participant is not active");
          error.code = "PARTICIPANT_NOT_ACTIVE";
          throw error;
        }
        const staff = firstRow(await tx`
          SELECT role, is_active
          FROM staff_profiles
          WHERE user_id = ${participantId}
          LIMIT 1
        `);
        const access = firstRow(await tx`
          SELECT mode FROM site_access_settings WHERE id = ${"global"} LIMIT 1
        `);
        const storedMode = asText(access?.mode) ?? "open_all";
        const mode = storedMode === "winter_test" ? "open_all" : storedMode;
        const privileged = staff?.is_active === true && ["admin", "creator"].includes(asText(staff.role));
        assertParticipantGameAccess(mode, asText(participant.access_role), privileged);
        const accessContext = { walletType: resolveWalletType(mode) };
        // Use two scalar reads instead of a LEFT JOIN. The live YDB result
        // for this join omitted matching active achievement definitions, which
        // silently recorded the event without advancing progress or unlocking it.
        // Keep this read shape covered by the real YDB recovery and unit suites.
        const defs = await tx`
          SELECT id, code, name, reward_points, criteria, icon_path
          FROM achievements
          WHERE is_active = true
        `;
        const progressRows = await tx`
          SELECT achievement_id, progress, level
          FROM achievement_progress
          WHERE participant_id = ${participantId}
        `;
        const progressById = new Map((progressRows?.[0] ?? [])
          .map(row => [String(row.achievement_id), row]));
        const matching = [];
        for (const achievement of defs?.[0] ?? []) {
          const criteriaValue = achievement.criteria instanceof Uint8Array
            ? new TextDecoder().decode(achievement.criteria) : achievement.criteria;
          const criteria = typeof criteriaValue === "string" ? JSON.parse(criteriaValue) : criteriaValue;
          if (criteria?.event === input.event) matching.push({ achievement, criteria });
        }
        if (!matching.length) {
          // Do not consume an idempotency key for an event that currently has
          // no active achievement definition. If the catalog is repaired or
          // deployed later, the same event can still be processed correctly.
          return { unlocked: [], duplicate: false, ignored: true };
        }

        await tx`
          INSERT INTO achievement_event_keys
            (participant_id, event_key, event_type, created_at)
          VALUES (${participantId}, ${input.eventKey}, ${input.event}, ${now})
        `;
        await tx`
          INSERT INTO achievement_events (id, participant_id, event_type, event_key, payload, created_at)
          VALUES (${new Uuid(randomUUID())}, ${participantId}, ${input.event},
                  ${input.eventKey}, ${"{}"}, ${now})
        `;

        // Read earned rows with the participant-leading index lookup.
        // Only earned rows need the participant-leading index lookup.
        const earnedResult = await tx`
          SELECT id, achievement_id
          FROM participant_achievements VIEW idx_participant_achievements_participant_achievement
          WHERE participant_id = ${participantId}
        `;
        const earnedById = new Map((earnedResult?.[0] ?? [])
          .map(row => [String(row.achievement_id), row]));

        const unlocked = [];
        for (const { achievement, criteria } of matching) {
          const achievementId = String(achievement.id);
          const achievementCode = asText(achievement.code);
          const achievementName = asText(achievement.name);
          const achievementRewardPoints = Number(achievement.reward_points ?? 0);
          const achievementIconPath = asText(achievement.icon_path);
          const thresholds = criteria.thresholds ?? [1];
          const rewards = criteria.rewards ?? [achievementRewardPoints];
          const current = progressById.get(achievementId) ?? null;
          const oldProgress = Number(current?.progress ?? 0);
          const oldLevel = Number(current?.level ?? 0);
          const nextProgress = oldProgress + 1;
          const nextLevel = getAchievementLevel(nextProgress, thresholds);
          await tx`
            UPSERT INTO achievement_progress
              (participant_id, achievement_id, progress, level, updated_at)
            VALUES
              (${participantId}, ${new Uuid(achievementId)}, ${nextProgress}, ${nextLevel}, ${now})
          `;
          if (nextLevel > oldLevel) {
            const existing = earnedById.get(achievementId) ?? null;
            const earnedId = new Uuid(String(existing?.id ?? randomUUID()));
            for (let level = oldLevel + 1; level <= nextLevel; level += 1) {
              const configuredAmount = Number(rewards[level - 1] ?? achievementRewardPoints);
              const amount = suppressReward ? 0 : configuredAmount;
              if (!Number.isInteger(amount) || amount < 0) throw new Error("Invalid achievement reward configuration");
              if (amount > 0) {
                // Persist the unlock and its pending reward in the same transaction.
                // The browser can celebrate the unlock immediately; wallet credit is
                // processed independently and safely retried from this durable outbox.
                await tx`
                  UPSERT INTO achievement_reward_outbox
                    (participant_id, achievement_code, level, amount, wallet_type,
                     description, idempotency_key, created_at, processed_at)
                  VALUES
                    (${participantId}, ${achievementCode}, ${level}, ${amount},
                     ${accessContext.walletType},
                     ${"Достижение: " + achievementName + (thresholds.length > 1 ? " · уровень " + level : "")},
                     ${"achievement:" + String(participantId) + ":" + achievementCode + ":" + level},
                     ${now}, NULL)
                `;
              }
              unlocked.push({
                code: achievementCode, name: achievementName,
                icon_path: achievementIconPath, reward_points: amount, level,
              });
            }
            await tx`
              UPSERT INTO participant_achievements
                (id, participant_id, achievement_id, earned_at, level)
              VALUES
                (${earnedId}, ${participantId}, ${new Uuid(achievementId)}, ${now}, ${nextLevel})
            `;
          }
        }
        // Persist the exact unlock result alongside the event. If the API
        // response is lost after commit, an idempotent retry can replay the
        // notification instead of silently returning an empty duplicate.
        await tx`
          INSERT INTO operation_idempotency
            (scope, idempotency_key, participant_id, operation_type, result_payload, created_at)
          VALUES
            (${eventScope}, ${input.eventKey}, ${participantId},
             ${"achievement_event"}, ${JSON.stringify({ unlocked })}, ${now})
        `;
        return { unlocked, duplicate: false };
      });
    },

    async processPendingAchievementRewards(input, principal) {
      const participantId = requirePrincipal(principal);
      const now = new Date();
      return runSerializable(sql, async (tx) => {
        const pending = await tx`
          SELECT achievement_code, level, amount, wallet_type, description, idempotency_key
          FROM achievement_reward_outbox
          WHERE participant_id = ${participantId} AND processed_at IS NULL
        `;
        let pointsAwarded = 0;
        let processed = 0;
        for (const item of pending?.[0] ?? []) {
          const amount = Number(item.amount ?? 0);
          if (!Number.isInteger(amount) || amount < 1) continue;
          const idempotencyKey = asText(item.idempotency_key);
          const prior = firstRow(await tx`
            SELECT id FROM point_transactions
            WHERE participant_id = ${participantId}
              AND idempotency_key = ${idempotencyKey}
            LIMIT 1
          `);
          if (!prior) {
            await tx`
              INSERT INTO point_transactions
                (id, participant_id, amount, transaction_type, description,
                 idempotency_key, created_by, created_at, wallet_type)
              VALUES
                (${new Uuid(randomUUID())}, ${participantId}, ${amount}, ${"achievement"},
                 ${asText(item.description) ?? "Награда за достижение"},
                 ${idempotencyKey}, NULL, ${now}, ${asText(item.wallet_type) ?? "regular"})
            `;
            pointsAwarded += amount;
          }
          await tx`
            UPDATE achievement_reward_outbox SET processed_at = ${now}
            WHERE participant_id = ${participantId}
              AND achievement_code = ${asText(item.achievement_code)}
              AND level = ${Number(item.level)}
              AND processed_at IS NULL
          `;
          processed += 1;
        }
        return { processed, points_awarded: pointsAwarded };
      });
    },

    async listAdminParticipants(input = {}, principal) {
      const adminId = requirePrincipal(principal);
      const admin = firstRow(await sql`
        SELECT role, is_active FROM staff_profiles WHERE user_id = ${adminId} LIMIT 1
      `);
      if (!admin || admin.is_active !== true || !["admin", "creator"].includes(asText(admin.role))) {
        const error = new Error("Insufficient permissions"); error.code = "FORBIDDEN"; throw error;
      }
      const [peopleResult, staffResult] = await Promise.all([
        sql`
        SELECT id, full_name, nickname, username, email, status, access_role,
               must_change_password, temporary_password_expires_at
        FROM participants ORDER BY full_name LIMIT 1000
      `,
        sql`
        SELECT user_id, role, is_active FROM staff_profiles
      `,
      ]);
      const staffRows = staffResult?.[0] ?? [];
      const privileged = new Map(staffRows
        .filter(row => row.is_active === true && ["admin", "creator"].includes(asText(row.role)))
        .map(row => [String(row.user_id), asText(row.role)]));
      const isCiFixture = username => /^(?:ci_(?:economy|e2e|social|social_admin|dup|reg|staff)_|ci_[0-9a-f]{16}$)/i
        .test(String(username ?? ""));
      const participants = (peopleResult?.[0] ?? []).filter(row => !isCiFixture(row.username)).map(row => {
        const id = String(row.id);
        const staffRole = privileged.get(id) ?? null;
        return {
          id, full_name: asText(row.full_name), nickname: asText(row.nickname), username: asText(row.username), email: asText(row.email) || "",
          status: asText(row.status), access_role: staffRole ?? (asText(row.access_role) === "winter_test" ? "participant" : asText(row.access_role)) ?? "participant",
          must_change_password: row.must_change_password,
          temporary_password_expires_at: row.temporary_password_expires_at,
          is_admin: Boolean(staffRole), staff_role: staffRole,
          // Wallet totals are fetched on demand in the participant history panel.
          // Avoid scanning and grouping the entire ledger on every admin refresh.
          balance: null,
        };
      });
      return { success: true, participants };
    },

    async updateParticipantAccessRole(input, principal) {
      const adminId = requirePrincipal(principal);
      const participantId = new Uuid(input.participantId);
      const role = input.accessRole;
      if (role !== "participant") {
        const error = new Error("Invalid participant access role"); error.code = "INVALID_ACCESS_ROLE"; throw error;
      }
      return runSerializable(sql, async tx => {
        const admin = firstRow(await tx`
          SELECT role, is_active FROM staff_profiles WHERE user_id = ${adminId} LIMIT 1
        `);
        if (!admin || admin.is_active !== true || !["admin", "creator"].includes(asText(admin.role))) {
          const error = new Error("Insufficient permissions"); error.code = "FORBIDDEN"; throw error;
        }
        const targetStaff = firstRow(await tx`
          SELECT role, is_active FROM staff_profiles WHERE user_id = ${participantId} LIMIT 1
        `);
        if (targetStaff?.is_active === true && ["admin", "creator"].includes(asText(targetStaff.role))) {
          const error = new Error("Administrative roles cannot be changed through participant access roles");
          error.code = "ADMIN_ROLE_PROTECTED"; throw error;
        }
        const participant = firstRow(await tx`
          SELECT id FROM participants WHERE id = ${participantId} LIMIT 1
        `);
        if (!participant) { const error = new Error("Participant not found"); error.code = "PARTICIPANT_NOT_FOUND"; throw error; }
        await tx`UPDATE participants SET access_role = ${role} WHERE id = ${participantId}`;
        return { success: true, participant_id: String(participantId), access_role: role };
      });
    },

    async getPublicSeasonalTheme() {
      const setting = firstRow(await sql`SELECT season, updated_at FROM site_appearance_settings WHERE id = ${"global"} LIMIT 1`);
      return { success: true, season: asText(setting?.season) ?? "normal", updated_at: setting?.updated_at ?? null };
    },

    async getSeasonalTheme(principal) {
      const adminId = requirePrincipal(principal);
      const admin = firstRow(await sql`SELECT role, is_active FROM staff_profiles WHERE user_id = ${adminId} LIMIT 1`);
      if (!admin || admin.is_active !== true || !["admin", "creator"].includes(asText(admin.role))) {
        const error = new Error("Insufficient permissions"); error.code = "FORBIDDEN"; throw error;
      }
      const setting = firstRow(await sql`SELECT season, updated_at, updated_by FROM site_appearance_settings WHERE id = ${"global"} LIMIT 1`);
      return { success: true, season: asText(setting?.season) ?? "normal",
        updated_at: setting?.updated_at ?? null, updated_by: setting?.updated_by == null ? null : String(setting.updated_by) };
    },

    async setSeasonalTheme(input, principal) {
      const adminId = requirePrincipal(principal);
      const season = input.season;
      if (!["normal", "winter", "summer"].includes(season)) {
        const error = new Error("Invalid seasonal appearance"); error.code = "INVALID_SEASON"; throw error;
      }
      return runSerializable(sql, async tx => {
        const admin = firstRow(await tx`SELECT role, is_active FROM staff_profiles WHERE user_id = ${adminId} LIMIT 1`);
        if (!admin || admin.is_active !== true || !["admin", "creator"].includes(asText(admin.role))) {
          const error = new Error("Insufficient permissions"); error.code = "FORBIDDEN"; throw error;
        }
        await tx`UPSERT INTO site_appearance_settings (id, season, updated_at, updated_by)
          VALUES (${"global"}, ${season}, ${new Date()}, ${adminId})`;
        return { success: true, season };
      });
    },

    async getSiteAccessMode(principal) {
      const adminId = requirePrincipal(principal);
      const admin = firstRow(await sql`
        SELECT role, is_active FROM staff_profiles WHERE user_id = ${adminId} LIMIT 1
      `);
      if (!admin || admin.is_active !== true || !["admin", "creator"].includes(asText(admin.role))) {
        const error = new Error("Insufficient permissions"); error.code = "FORBIDDEN"; throw error;
      }
      const setting = firstRow(await sql`
        SELECT mode, updated_at, updated_by FROM site_access_settings WHERE id = ${"global"} LIMIT 1
      `);
      return { success: true, mode: asText(setting?.mode) === "winter_test" ? "open_all" : asText(setting?.mode) ?? "open_all",
        updated_at: setting?.updated_at ?? null, updated_by: setting?.updated_by == null ? null : String(setting.updated_by) };
    },

    async getPublicSiteAccessMode() {
      const setting = firstRow(await sql`
        SELECT mode, updated_at FROM site_access_settings WHERE id = ${"global"} LIMIT 1
      `);
      return { success: true, mode: asText(setting?.mode) === "winter_test" ? "open_all" : asText(setting?.mode) ?? "open_all", updated_at: setting?.updated_at ?? null };
    },

    async setSiteAccessMode(input, principal) {
      const adminId = requirePrincipal(principal);
      const mode = input.mode;
      if (!["open_all", "closed_profile"].includes(mode)) {
        const error = new Error("Invalid access mode"); error.code = "INVALID_ACCESS_MODE"; throw error;
      }
      return runSerializable(sql, async tx => {
        const admin = firstRow(await tx`
          SELECT role, is_active FROM staff_profiles WHERE user_id = ${adminId} LIMIT 1
        `);
        if (!admin || admin.is_active !== true || !["admin", "creator"].includes(asText(admin.role))) {
          const error = new Error("Insufficient permissions"); error.code = "FORBIDDEN"; throw error;
        }
        await tx`
          UPSERT INTO site_access_settings (id, mode, updated_at, updated_by)
          VALUES (${"global"}, ${mode}, ${new Date()}, ${adminId})
        `;
        return { success: true, mode };
      });
    },

    async awardAdminPoints(input, principal) {
      requireKey(input.idempotencyKey);
      if (!Number.isInteger(input.amount) || input.amount < 1 || input.amount > 100) {
        const error = new Error("Award amount must be between 1 and 1000");
        error.code = "INVALID_AMOUNT";
        throw error;
      }
      const reason = typeof input.reason === "string"
        ? input.reason.trim().replace(/\s+/g, " ").slice(0, 180) : "";
      if (reason.length < 3) {
        const error = new Error("Award reason must contain at least 3 characters");
        error.code = "INVALID_REASON";
        throw error;
      }
      const adminId = requirePrincipal(principal);
      const participantId = new Uuid(input.participantId);
      const now = new Date();

      return runSerializable(sql, async (tx) => {
        const admin = firstRow(await tx`
          SELECT role, is_active FROM staff_profiles WHERE user_id = ${adminId} LIMIT 1
        `);
        if (!admin || admin.is_active !== true || !["admin", "creator"].includes(asText(admin.role))) {
          const error = new Error("Insufficient permissions");
          error.code = "FORBIDDEN";
          throw error;
        }
        const previous = firstRow(await tx`
          SELECT participant_id, result_payload FROM operation_idempotency
          WHERE scope = ${"admin_award"} AND idempotency_key = ${input.idempotencyKey}
          LIMIT 1
        `);
        if (previous) {
          if (String(previous.participant_id) !== String(participantId)) {
            const error = new Error("Idempotency key already used");
            error.code = "IDEMPOTENCY_KEY_REUSED";
            throw error;
          }
          return { ...parsePayload(previous.result_payload), duplicate: true };
        }
        const participant = firstRow(await tx`
          SELECT id FROM participants WHERE id = ${participantId} LIMIT 1
        `);
        if (!participant) {
          const error = new Error("Participant not found");
          error.code = "PARTICIPANT_NOT_FOUND";
          throw error;
        }
        const setting = firstRow(await tx`
          SELECT mode FROM site_access_settings WHERE id = ${"global"} LIMIT 1
        `);
        const walletType = resolveWalletType(asText(setting?.mode) ?? "open_all");
        const description = "Награда от администратора: " + reason;
        await tx`
          INSERT INTO point_transactions
            (id, participant_id, amount, transaction_type, description,
             idempotency_key, created_by, created_at, wallet_type)
          VALUES
            (${new Uuid(randomUUID())}, ${participantId}, ${input.amount},
             ${"adjustment"}, ${description},
             ${"admin-award:" + input.idempotencyKey}, ${adminId}, ${now}, ${walletType})
        `;
        const response = { success: true, amount: input.amount, wallet_type: walletType,
          description: reason, duplicate: false };
        await tx`
          INSERT INTO operation_idempotency
            (scope, idempotency_key, participant_id, operation_type,
             result_payload, created_at)
          VALUES
            (${"admin_award"}, ${input.idempotencyKey}, ${participantId},
             ${"manual_award"}, ${JSON.stringify(response)}, ${now})
        `;
        return response;
      });
    },

    async listParticipantTransactions(input, principal) {
      const adminId = requirePrincipal(principal);
      const participantId = new Uuid(input.participantId);
      const staff = firstRow(await sql`
        SELECT role, is_active FROM staff_profiles WHERE user_id = ${adminId} LIMIT 1
      `);
      if (!staff || staff.is_active !== true || !["admin", "creator"].includes(asText(staff.role))) {
        const error = new Error("Insufficient permissions");
        error.code = "FORBIDDEN";
        throw error;
      }

      // Calculate the complete balances with a participant-scoped index read;
      // the visible history remains a small, recent page.
      const [balanceResult, result] = await Promise.all([
        sql`
          SELECT wallet_type, SUM(amount) AS balance
          FROM point_transactions VIEW idx_point_transactions_participant_created
          WHERE participant_id = ${participantId}
          GROUP BY wallet_type
        `,
        sql`
          SELECT id, amount, wallet_type, transaction_type, description,
                 created_at, created_by
          FROM point_transactions VIEW idx_point_transactions_participant_created
          WHERE participant_id = ${participantId}
          ORDER BY created_at DESC
          LIMIT 200
        `,
      ]);
      let balance = 0;
      for (const row of balanceResult?.[0] ?? []) {
        balance += Number(row.balance ?? 0);
      }
      const transactions = (result?.[0] ?? []).map(row => ({
        id: String(row.id), amount: Number(row.amount), wallet_type: "regular",
        transaction_type: asText(row.transaction_type), description: asText(row.description),
        created_at: row.created_at, created_by: row.created_by == null ? null : String(row.created_by),
      }));
      return { success: true, balance, transactions };
    },

    async stereogramProgress(_input = {}, principal) {
      const participantId = requirePrincipal(principal);
      return runSerializable(sql, async tx => {
        await getParticipantAccess(tx, participantId);
        const result = await tx`
          SELECT image_number FROM stereogram_answer_keys
          WHERE participant_id = ${participantId}
          ORDER BY image_number
        `;
        const completedImages = (result?.[0] ?? []).map(row => Number(row.image_number));
        return {
          success: true,
          completed_images: completedImages,
          completed_count: completedImages.length,
          all_completed: completedImages.length === 4,
        };
      });
    },

    async submitStereogramAnswer(input, principal) {
      const participantId = requirePrincipal(principal);
      const imageNumber = Number(input?.image_number);
      const answer = typeof input?.answer === "string" ? input.answer.trim() : "";
      const correctAnswers = {
        1: "Логотип Горизонта",
        2: "Логотип Горизонта",
        3: "Медведь",
        4: "Волк",
      };
      const allowedAnswers = ["Логотип Горизонта", "Медведь", "Волк", "Костёр"];
      if (!Number.isInteger(imageNumber) || imageNumber < 1 || imageNumber > 4 ||
          !allowedAnswers.includes(answer)) {
        const error = new Error("Проверь номер картинки и выбранный ответ.");
        error.code = "INVALID_STEREOGRAM_ANSWER";
        throw error;
      }
      const expected = correctAnswers[imageNumber];
      const now = new Date();
      const outcome = await runSerializable(sql, async tx => {
        const access = await getParticipantAccess(tx, participantId);
        const previous = firstRow(await tx`
          SELECT answer_id FROM stereogram_answer_keys
          WHERE participant_id = ${participantId} AND image_number = ${imageNumber}
          LIMIT 1
        `);
        const currentRows = await tx`
          SELECT image_number FROM stereogram_answer_keys
          WHERE participant_id = ${participantId}
        `;
        const completedImages = (currentRows?.[0] ?? []).map(row => Number(row.image_number));
        if (previous) {
          return {
            status: "already_answered",
            correct_answer: expected,
            completed_count: completedImages.length,
            all_completed: completedImages.length === 4,
            completion_bonus_awarded: false,
          };
        }
        if (answer !== expected) {
          return {
            status: "incorrect",
            completed_count: completedImages.length,
            all_completed: completedImages.length === 4,
          };
        }

        const answerId = new Uuid(randomUUID());
        await tx`
          INSERT INTO stereogram_answers (id, participant_id, image_number, answer, created_at)
          VALUES (${answerId}, ${participantId}, ${new Int16(imageNumber)}, ${answer}, ${new Timestamp(now)})
        `;
        await tx`
          INSERT INTO stereogram_answer_keys (participant_id, image_number, answer_id, created_at)
          VALUES (${participantId}, ${new Int16(imageNumber)}, ${answerId}, ${new Timestamp(now)})
        `;
        await tx`
          INSERT INTO point_transactions
            (id, participant_id, amount, transaction_type, description, idempotency_key, created_by, created_at, wallet_type)
          VALUES
            (${new Uuid(randomUUID())}, ${participantId}, ${10}, ${"stereogram_reward"},
             ${"Награда за стереокартинку №" + imageNumber},
             ${"stereogram:" + String(participantId) + ":" + imageNumber}, NULL, ${now}, ${access.walletType})
        `;

        const afterRows = await tx`
          SELECT image_number FROM stereogram_answer_keys
          WHERE participant_id = ${participantId}
        `;
        const afterImages = (afterRows?.[0] ?? []).map(row => Number(row.image_number));
        const allCompleted = afterImages.length === 4;
        let completionBonusAwarded = false;
        if (allCompleted) {
          const completionKey = String(participantId);
          const previousBonus = firstRow(await tx`
            SELECT idempotency_key FROM operation_idempotency
            WHERE scope = ${"stereogram_completion"} AND idempotency_key = ${completionKey}
            LIMIT 1
          `);
          if (!previousBonus) {
            await tx`
              INSERT INTO point_transactions
                (id, participant_id, amount, transaction_type, description, idempotency_key, created_by, created_at, wallet_type)
              VALUES
                (${new Uuid(randomUUID())}, ${participantId}, ${10}, ${"stereogram_completion_bonus"},
                 ${"Бонус за все четыре разгаданные стереокартинки"},
                 ${"stereogram-completion:" + completionKey}, NULL, ${now}, ${access.walletType})
            `;
            await tx`
              INSERT INTO operation_idempotency
                (scope, idempotency_key, participant_id, operation_type, result_payload, created_at)
              VALUES
                (${"stereogram_completion"}, ${completionKey}, ${participantId},
                 ${"stereogram_completion_bonus"}, ${JSON.stringify({ points_awarded: 10 })}, ${now})
            `;
            completionBonusAwarded = true;
          }
        }
        return {
          status: "correct",
          correct_answer: expected,
          completed_count: afterImages.length,
          all_completed: allCompleted,
          points_awarded: 10,
          completion_bonus_awarded: completionBonusAwarded,
        };
      });

      if (outcome.all_completed) {
        const achievement = await this.recordAchievementEvent({
          event: "stereograms_all_completed",
          eventKey: "stereogram-completed:" + String(participantId),
        }, principal, { suppressReward: true });
        outcome.unlocked = achievement.unlocked ?? [];
      }
      return outcome;
    },
    async listOwnTransactions(_input = {}, principal) {
      const participantId = requirePrincipal(principal);
      // The participant check, full balance aggregate and recent history are
      // independent reads. Execute them concurrently rather than serially.
      const [participantResult, balanceResult, result] = await Promise.all([
        sql`
          SELECT status FROM participants WHERE id = ${participantId} LIMIT 1
        `,
        sql`
          SELECT wallet_type, SUM(amount) AS balance
          FROM point_transactions VIEW idx_point_transactions_participant_created
          WHERE participant_id = ${participantId}
          GROUP BY wallet_type
        `,
        sql`
          SELECT id, amount, wallet_type, transaction_type, description, created_at
          FROM point_transactions VIEW idx_point_transactions_participant_created
          WHERE participant_id = ${participantId}
          ORDER BY created_at DESC
          LIMIT 200
        `,
      ]);
      const participant = firstRow(participantResult);
      if (!participant || asText(participant.status) !== "active") {
        const error = new Error("Профиль не найден или недоступен.");
        error.code = "PARTICIPANT_NOT_ACTIVE";
        throw error;
      }
      let balance = 0;
      for (const row of balanceResult?.[0] ?? []) {
        balance += Number(row.balance ?? 0);
      }
      const transactions = (result?.[0] ?? []).map(row => ({
        id: String(row.id), amount: Number(row.amount), wallet_type: "regular",
        transaction_type: asText(row.transaction_type), description: asText(row.description),
        created_at: row.created_at,
      }));
      return { success: true, balance, transactions };
    },
    async deductRegularPoints(input, principal) {
      requireKey(input.idempotencyKey);
      if (!Number.isInteger(input.amount) || input.amount < 1 || input.amount > 1000) {
        const error = new Error("Penalty amount must be between 1 and 100");
        error.code = "INVALID_AMOUNT";
        throw error;
      }
      const adminId = requirePrincipal(principal);
      const participantId = new Uuid(input.participantId);
      const now = new Date();

      return runSerializable(sql, async (tx) => {
        const admin = firstRow(await tx`
          SELECT role, is_active FROM staff_profiles WHERE user_id = ${adminId} LIMIT 1
        `);
        if (!admin || admin.is_active !== true || !["admin", "creator"].includes(asText(admin.role))) {
          const error = new Error("Insufficient permissions");
          error.code = "FORBIDDEN";
          throw error;
        }
        const previous = firstRow(await tx`
          SELECT participant_id, result_payload FROM operation_idempotency
          WHERE scope = ${"admin_penalty"} AND idempotency_key = ${input.idempotencyKey}
          LIMIT 1
        `);
        if (previous) {
          if (String(previous.participant_id) !== String(participantId)) {
            const error = new Error("Idempotency key already used");
            error.code = "IDEMPOTENCY_KEY_REUSED";
            throw error;
          }
          return { ...parsePayload(previous.result_payload), duplicate: true };
        }

        const participant = firstRow(await tx`
          SELECT status FROM participants WHERE id = ${participantId} LIMIT 1
        `);
        if (!participant || asText(participant.status) !== "active") {
          const error = new Error("Participant is not active");
          error.code = "PARTICIPANT_NOT_ACTIVE";
          throw error;
        }

        const balanceRow = firstRow(await tx`
          SELECT COALESCE(SUM(amount), 0) AS balance
          FROM point_transactions VIEW idx_point_transactions_participant_created
          WHERE participant_id = ${participantId}
        `);
        const balance = Number(balanceRow?.balance ?? 0);
        const validation = validatePenalty(input.amount, balance);
        if (!validation.valid) {
          const error = new Error(validation.reason);
          error.code = validation.reason;
          throw error;
        }

        await tx`
          INSERT INTO point_transactions
            (id, participant_id, amount, transaction_type, description,
             idempotency_key, created_by, created_at, wallet_type)
          VALUES
            (${new Uuid(randomUUID())}, ${participantId}, ${-input.amount},
             ${"penalty"}, ${input.description ?? "Штраф администратора"},
             ${"penalty:" + input.idempotencyKey}, ${adminId},
             ${now}, ${"regular"})
        `;

        const response = { deducted: input.amount, balanceAfter: validation.balanceAfter, duplicate: false };
        await tx`
          INSERT INTO operation_idempotency
            (scope, idempotency_key, participant_id, operation_type,
             result_payload, created_at)
          VALUES
            (${"admin_penalty"}, ${input.idempotencyKey}, ${participantId},
             ${"penalty"}, ${JSON.stringify(response)}, ${now})
        `;
        return response;
      });
    },
  };
}
