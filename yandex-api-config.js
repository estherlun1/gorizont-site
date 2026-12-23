import "./yandex-test-mode.js";
const BACKEND_KEY = "gorizont-auth-backend-preview";
const API_BASE_KEY = "gorizont-yandex-api-base";
const TEST_API_BASE = "https://d5d8v399dneu5gjjrm0o.pzzsjmlr.apigw.yandexcloud.net/api/v1";

function resolveStorage(candidate) {
  if (candidate !== undefined) return candidate;
  try { return globalThis.sessionStorage; }
  catch { return null; }
}

function read(storage, key) {
  try { return storage?.getItem?.(key) ?? null; }
  catch { return null; }
}

function write(storage, key, value) {
  try { storage?.setItem?.(key, value); } catch { /* Storage is optional. */ }
}

function remove(storage, key) {
  try { storage?.removeItem?.(key); } catch { /* Storage is optional. */ }
}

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
  const path = url.pathname.replace(/\\/+$/, "");
  if (url.username || url.password || url.search || url.hash || path !== "/api/v1") {
    throw new TypeError("API base должен указывать только на /api/v1 без параметров.");
  }
  if (pageOrigin && url.origin === pageOrigin) return path;
  if (url.protocol !== "https:" || !url.hostname.endsWith(".apigw.yandexcloud.net") ||
      (url.port && url.port !== "443")) {
    throw new TypeError("Разрешён только HTTPS API Gateway Yandex Cloud или same-origin /api/v1.");
  }
  return url.origin + path;
}

export function initializeYandexApiConfig({
  locationLike = globalThis.location,
  storage: suppliedStorage,
  target = globalThis,
} = {}) {
  const storage = resolveStorage(suppliedStorage);
  if (!locationLike) return { preview: false, baseUrl: null, error: null };

  if (target.GORIZONT_YANDEX_TEST_MODE === true) {
    write(storage, BACKEND_KEY, "yandex");
    write(storage, API_BASE_KEY, TEST_API_BASE);
    target.GORIZONT_API_BASE_URL = TEST_API_BASE;
    delete target.GORIZONT_API_CONFIG_ERROR;
    return { preview: true, baseUrl: TEST_API_BASE, error: null };
  }

  const params = new URLSearchParams(locationLike.search || "");
  const selected = params.get("auth_backend");
  if (selected === "yandex") write(storage, BACKEND_KEY, "yandex");
  if (selected === "supabase") {
    remove(storage, BACKEND_KEY);
    remove(storage, API_BASE_KEY);
    delete target.GORIZONT_API_BASE_URL;
    delete target.GORIZONT_API_CONFIG_ERROR;
  }

  const preview = selected === "yandex" || read(storage, BACKEND_KEY) === "yandex";
  if (!preview) return { preview: false, baseUrl: null, error: null };

  const supplied = params.get("api_base");
  if (supplied) write(storage, API_BASE_KEY, supplied);

  const candidate = supplied || read(storage, API_BASE_KEY) ||
    (typeof target.GORIZONT_API_BASE_URL === "string" ? target.GORIZONT_API_BASE_URL : null);
  if (!candidate) {
    const error = "Тестовый Yandex API ещё не настроен. После развёртывания добавь api_base=https://<gateway>.apigw.yandexcloud.net/api/v1 к ссылке preview.";
    target.GORIZONT_API_CONFIG_ERROR = error;
    return { preview: true, baseUrl: null, error };
  }

  try {
    const baseUrl = normalizeYandexApiBase(candidate, locationLike.origin);
    write(storage, API_BASE_KEY, baseUrl);
    target.GORIZONT_API_BASE_URL = baseUrl;
    delete target.GORIZONT_API_CONFIG_ERROR;
    return { preview: true, baseUrl, error: null };
  } catch (error) {
    remove(storage, API_BASE_KEY);
    delete target.GORIZONT_API_BASE_URL;
    target.GORIZONT_API_CONFIG_ERROR = error.message;
    return { preview: true, baseUrl: null, error: error.message };
  }
}

initializeYandexApiConfig();
