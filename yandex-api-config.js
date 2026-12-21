import "./yandex-test-mode.js";
const BACKEND_KEY = "gorizont-auth-backend-preview";
const API_BASE_KEY = "gorizont-yandex-api-base";
const TEST_API_BASE = "https://d5d8v399dneu5gjjrm0o.pzzsjmlr.apigw.yandexcloud.net/api/v1";

export function normalizeYandexApiBase(value, pageOrigin) {
  if (typeof value !== "string" || !value.trim()) {
    throw new TypeError("Для тестового режима Yandex не указан API Gateway URL.");
  }
  let url;
  try {
    url = new URL(value.trim(), pageOrigin);
  } catch {
    throw new TypeError("Проверь адрес Yandex API Gateway.");
  }
  const path = url.pathname.replace(/\/+$/, "");
  if (url.username || url.password || url.search || url.hash || path !== "/api/v1") {
    throw new TypeError("API base должен указывать только на /api/v1 без параметров.");
  }
  if (pageOrigin && url.origin === pageOrigin) {
    return path;
  }
  if (url.protocol !== "https:" || !url.hostname.endsWith(".apigw.yandexcloud.net") ||
      (url.port && url.port !== "443")) {
    throw new TypeError("Разрешён только HTTPS API Gateway Yandex Cloud или same-origin /api/v1.");
  }
  return url.origin + path;
}

export function initializeYandexApiConfig({
  locationLike = globalThis.location,
  storage = globalThis.sessionStorage,
  target = globalThis,
} = {}) {
  if (!locationLike || !storage || typeof storage.getItem !== "function") {
    return { preview: false, baseUrl: null, error: null };
  }

  if (target.GORIZONT_YANDEX_TEST_MODE === true) {
    try {
      storage.setItem(BACKEND_KEY, "yandex");
      storage.setItem(API_BASE_KEY, TEST_API_BASE);
    } catch { /* Global configuration still covers this page load. */ }
    target.GORIZONT_API_BASE_URL = TEST_API_BASE;
    delete target.GORIZONT_API_CONFIG_ERROR;
    return { preview: true, baseUrl: TEST_API_BASE, error: null };
  }

  const params = new URLSearchParams(locationLike.search || "");
  const selected = params.get("auth_backend");
  if (selected === "yandex") storage.setItem(BACKEND_KEY, "yandex");
  if (selected === "supabase") {
    storage.removeItem(BACKEND_KEY);
    storage.removeItem(API_BASE_KEY);
    delete target.GORIZONT_API_BASE_URL;
    delete target.GORIZONT_API_CONFIG_ERROR;
  }

  const preview = selected === "yandex" || storage.getItem(BACKEND_KEY) === "yandex";
  if (!preview) return { preview: false, baseUrl: null, error: null };

  const supplied = params.get("api_base");
  if (supplied) storage.setItem(API_BASE_KEY, supplied);

  const candidate = supplied || storage.getItem(API_BASE_KEY) ||
    (typeof target.GORIZONT_API_BASE_URL === "string" ? target.GORIZONT_API_BASE_URL : null);
  if (!candidate) {
    const error = "Тестовый Yandex API ещё не настроен. После развёртывания добавь api_base=https://<gateway>.apigw.yandexcloud.net/api/v1 к ссылке preview.";
    target.GORIZONT_API_CONFIG_ERROR = error;
    return { preview: true, baseUrl: null, error };
  }

  try {
    const baseUrl = normalizeYandexApiBase(candidate, locationLike.origin);
    storage.setItem(API_BASE_KEY, baseUrl);
    target.GORIZONT_API_BASE_URL = baseUrl;
    delete target.GORIZONT_API_CONFIG_ERROR;
    return { preview: true, baseUrl, error: null };
  } catch (error) {
    storage.removeItem(API_BASE_KEY);
    delete target.GORIZONT_API_BASE_URL;
    target.GORIZONT_API_CONFIG_ERROR = error.message;
    return { preview: true, baseUrl: null, error: error.message };
  }
}

initializeYandexApiConfig();
