import "./yandex-test-mode.js";
const ready = import("./game-rewards-yandex.js?v=20261223-yandex-rewards-v2").then(() => {
  if (!globalThis.GorizontYandexGameRewards) {
    throw new Error("Yandex game reward adapter did not initialize.");
  }
  return globalThis.GorizontYandexGameRewards;
}).catch(error => {
  console.error("Yandex game rewards failed to load.", error);
  throw error;
});
globalThis.GorizontYandexGameRewardsReady = ready;
ready.catch(() => {});
