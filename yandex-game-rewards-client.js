import "./yandex-test-mode.js";

const PREVIEW_KEY = "gorizont-auth-backend-preview";

export function isYandexPreviewSelected({
  search = globalThis.location?.search || "",
  storage = globalThis.sessionStorage,
} = {}) {
  if (globalThis.GORIZONT_YANDEX_TEST_MODE === true) return true;
  if (new URLSearchParams(search).get("auth_backend") === "yandex") return true;
  try {
    return storage?.getItem(PREVIEW_KEY) === "yandex";
  } catch {
    return false;
  }
}

export async function getYandexGameRewards(target = globalThis) {
  const active = target.GorizontYandexGameRewards;
  if (active) return active;

  const pending = target.GorizontYandexGameRewardsReady;
  if (pending && typeof pending.then === "function") {
    const loaded = await pending;
    if (loaded && typeof loaded.complete === "function") return loaded;
  }

  throw new Error(
    "Модуль наград Yandex не загрузился. Обнови страницу и попробуй ещё раз.",
  );
}
