// Only the explicit preview sends game rewards and hints to Yandex.
const yandexPreviewSelected =
  new URLSearchParams(location.search).get("auth_backend") === "yandex" ||
  (() => {
    try { return sessionStorage.getItem("gorizont-auth-backend-preview") === "yandex"; }
    catch { return false; }
  })();

if (yandexPreviewSelected) {
  const ready = import("./game-rewards-yandex.js").then(() => {
    if (!globalThis.GorizontYandexGameRewards) {
      throw new Error("Yandex game reward adapter did not initialize.");
    }
    return globalThis.GorizontYandexGameRewards;
  }).catch(error => {
    console.error("Yandex game rewards failed to load.", error);
    throw error;
  });
  globalThis.GorizontYandexGameRewardsReady = ready;
  // Mark the rejection as observed; callers can still await the original promise.
  ready.catch(() => {});
}
