import { getYandexGameRewards } from "./yandex-game-rewards-client.js";

function showMessage(message) {
  let el = document.getElementById("dailyRewardMessage");
  if (!el) {
    el = document.createElement("p");
    el.id = "dailyRewardMessage";
    el.style.cssText = "margin:14px auto;padding:12px 16px;max-width:680px;border-radius:12px;background:#fff4d8;color:#594321;text-align:center;font-weight:700;line-height:1.45";
    (document.getElementById("card") || document.querySelector("main") || document.body).appendChild(el);
  }
  el.textContent = message;
}

export async function submitDailyGameReward(gameSlug, score) {
  try {
    const rewards = await getYandexGameRewards();
    const result = await rewards.complete(gameSlug, score, []);
    showMessage(rewards.resultMessage(result));
    return result;
  } catch (error) {
    console.error("Yandex daily reward error:", error);
    showMessage(error.message || "Не удалось отправить результат. Проверь вход в аккаунт и попробуй ещё раз.");
    throw error;
  }
}
