import { api } from "./api-client.js";

(() => {
  "use strict";
  function showMessage(message, selector = "#card") {
    const target = document.querySelector(selector);
    if (!target) return;
    let node = target.querySelector("[data-yandex-game-reward]");
    if (!node) {
      node = document.createElement("p");
      node.dataset.yandexGameReward = "true";
      node.setAttribute("role", "status");
      node.style.cssText = "margin:12px auto;padding:10px 14px;border-radius:12px;background:#fff4d8;color:#594321;text-align:center;font-weight:700;line-height:1.45";
      target.append(node);
    }
    node.textContent = message;
  }

  function resultMessage(result) {
    // The YDB repository returns camelCase fields; accept the legacy snake_case
    // shape as well so successful awards are always reported to the player.
    const pointsAwarded = Number(result?.pointsAwarded ?? result?.points_awarded ?? 0);
    if (pointsAwarded > 0 || result?.status === "awarded") {
      return "Отлично! Тебе начислено " + pointsAwarded + " горизонтиков! ⭐";
    }
    if (result?.status === "daily_limit" || result?.daily_limit || result?.alreadyClaimedToday) {
      return "Награду за эту игру сегодня ты уже получил(а). Возвращайся завтра!";
    }
    if (result?.status === "duplicate_request" || result?.duplicate) {
      return "Этот результат уже был принят сервером.";
    }
    return "Результат игры обработан сервером.";
  }

  function isRetryable(error) {
    const status = Number(error?.status || 0);
    return error?.code === "API_TIMEOUT" || !status ||
      status === 408 || status === 429 || status >= 500;
  }

  async function retryWithSameKey(action) {
    const delays = [450, 1200];
    for (let attempt = 0; ; attempt += 1) {
      try {
        return await action();
      } catch (error) {
        if (!isRetryable(error) || attempt >= delays.length) throw error;
        await new Promise(resolve => window.setTimeout(resolve, delays[attempt]));
      }
    }
  }

  async function complete(gameSlug, score, itemIds = [], suppliedIdempotencyKey = null) {
    const idempotencyKey = suppliedIdempotencyKey || window.crypto?.randomUUID?.() ||
      ("gorizont-game-" + Date.now() + "-" + Math.random().toString(36).slice(2));
    const result = await retryWithSameKey(() =>
      api.completeDailyGame(gameSlug, score, itemIds, idempotencyKey)
    );
    window.dispatchEvent(new CustomEvent("gorizont:points-updated"));
    return result;
  }

  async function hint(gameSlug, attemptId, hintNumber, idempotencyKey) {
    const result = await retryWithSameKey(() =>
      api.useGameHint(gameSlug, attemptId, hintNumber, idempotencyKey)
    );
    window.dispatchEvent(new CustomEvent("gorizont:points-updated"));
    return result;
  }

  window.GorizontYandexGameRewards = Object.freeze({ complete, hint, resultMessage, showMessage });

  window.addEventListener("gorizont:map-hunt-completed", async event => {
    const itemIds = event.detail?.item_ids;
    if (!Array.isArray(itemIds) || itemIds.length !== 8) {
      showMessage("Не удалось подтвердить результат. Попробуй пройти игру ещё раз.", "#huntTab");
      return;
    }
    showMessage("Проверяем результат и начисляем горизонтики…", "#huntTab");
    try {
      const result = await complete("map_hunt", itemIds.length, itemIds);
      showMessage(resultMessage(result), "#huntTab");
    } catch (error) {
      showMessage(error.message || "Не удалось отправить результат. Проверь вход в аккаунт и попробуй позже.", "#huntTab");
    }
  });
})();
