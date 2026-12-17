import { Date as YdbDate, Uuid } from "@ydbjs/value/primitive";
import { setTimeout as sleep } from "node:timers/promises";
import { getDailyReward, validateIdempotencyKey, validatePenalty } from "./economy-core.js";

function firstRow(resultSets) {
  return resultSets?.[0]?.[0] ?? null;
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
      const retryable = /transaction failed|locks invalidated|aborted|overloaded|temporarily unavailable/i.test(message);
      if (!retryable || attempt >= 4) throw error;
      await sleep(20 * (2 ** attempt));
    }
  }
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
    async awardDailyGame(input) {
      requireKey(input.idempotencyKey);
      const reward = getDailyReward(input.gameSlug, input.score);
      const participantId = new Uuid(input.participantId);
      const gameId = new Uuid(input.gameId);
      const resultId = new Uuid(input.resultId);
      const now = new Date(input.now ?? Date.now());
      const rewardDate = input.rewardDate;
      if (!/^\d{4}-\d{2}-\d{2}$/.test(rewardDate ?? "")) {
        throw new TypeError("rewardDate must be YYYY-MM-DD in Europe/Moscow");
      }

      const rewardDateValue = new YdbDate(new Date(`${rewardDate}T00:00:00.000Z`));

      return runSerializable(sql, async (tx) => {
        const previous = firstRow(await tx`
          SELECT result_payload FROM operation_idempotency
          WHERE scope = ${"game_completion"} AND idempotency_key = ${input.idempotencyKey}
          LIMIT 1
        `);
        if (previous) return { ...parsePayload(previous.result_payload), duplicate: true };

        const participant = firstRow(await tx`
          SELECT status FROM participants WHERE id = ${participantId} LIMIT 1
        `);
        if (!participant || participant.status !== "active") {
          const error = new Error("Participant is not active");
          error.code = "PARTICIPANT_NOT_ACTIVE";
          throw error;
        }

        const game = firstRow(await tx`
          SELECT id FROM games
          WHERE id = ${gameId} AND slug = ${input.gameSlug} AND is_active = true
          LIMIT 1
        `);
        if (!game) {
          const error = new Error("Game is not active");
          error.code = "GAME_NOT_ACTIVE";
          throw error;
        }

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
          const walletType = input.walletType ?? "regular";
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
              (${new Uuid(input.rewardId)}, ${participantId}, ${gameId},
               ${rewardDateValue}, ${reward}, ${resultId}, ${now})
          `;
          await tx`
            INSERT INTO point_transactions
              (id, participant_id, amount, transaction_type, description,
               idempotency_key, created_by, created_at, wallet_type)
            VALUES
              (${new Uuid(input.transactionId)}, ${participantId}, ${reward},
               ${"game_reward"}, ${"Награда за игру: " + input.gameSlug},
               ${"daily:" + input.idempotencyKey}, NULL, ${now}, ${walletType})
          `;
          pointsAwarded = reward;
        }

        const response = {
          resultId: input.resultId,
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

    async deductRegularPoints(input) {
      requireKey(input.idempotencyKey);
      if (!Number.isInteger(input.amount) || input.amount < 1 || input.amount > 100) {
        const error = new Error("Penalty amount must be between 1 and 100");
        error.code = "INVALID_AMOUNT";
        throw error;
      }
      const participantId = new Uuid(input.participantId);
      const now = new Date(input.now ?? Date.now());

      return runSerializable(sql, async (tx) => {
        const previous = firstRow(await tx`
          SELECT result_payload FROM operation_idempotency
          WHERE scope = ${"admin_penalty"} AND idempotency_key = ${input.idempotencyKey}
          LIMIT 1
        `);
        if (previous) return { ...parsePayload(previous.result_payload), duplicate: true };

        const participant = firstRow(await tx`
          SELECT status FROM participants WHERE id = ${participantId} LIMIT 1
        `);
        if (!participant || participant.status !== "active") {
          const error = new Error("Participant is not active");
          error.code = "PARTICIPANT_NOT_ACTIVE";
          throw error;
        }

        const balanceRow = firstRow(await tx`
          SELECT COALESCE(SUM(amount), 0) AS balance
          FROM point_transactions
          WHERE participant_id = ${participantId} AND wallet_type = ${"regular"}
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
            (${new Uuid(input.transactionId)}, ${participantId}, ${-input.amount},
             ${"penalty"}, ${input.description ?? "Штраф администратора"},
             ${"penalty:" + input.idempotencyKey}, ${new Uuid(input.adminId)},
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
