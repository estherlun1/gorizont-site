import "./yandex-test-mode.js";
const BACKEND_KEY = "gorizont-auth-backend";
const API_BASE_KEY = "gorizont-api-base";
const API_BASE = "https://d5d8v399dneu5gjjrm0o.pzzsjmlr.apigw.yandexcloud.net/api/v1";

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
    throw new TypeError("Не удалось настроить соединение с сервером.");
  }
  let url;
  try {
    url = new URL(value.trim(), pageOrigin);
  } catch {
    throw new TypeError("Не удалось настроить соединение с сервером.");
  }
  const path = url.pathname.replace(/\/+$/, "");
  if (url.username || url.password || url.search || url.hash || path !== "/api/v1") {
    throw new TypeError("API base должен указывать только на /api/v1 без параметров.");
  }
  if (pageOrigin && url.origin === pageOrigin) return path;
  if (url.protocol !== "https:" || !url.hostname.endsWith(".apigw.yandexcloud.net") ||
      (url.port && url.port !== "443")) {
    throw new TypeError("Адрес сервера недопустим.");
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

  // Не допускаем переключения на старый backend ни параметром URL, ни сохранённой настройкой.
  write(storage, BACKEND_KEY, "yandex");
  write(storage, API_BASE_KEY, API_BASE);
  target.GORIZONT_API_BASE_URL = API_BASE;
  delete target.GORIZONT_API_CONFIG_ERROR;
  return { preview: false, baseUrl: API_BASE, error: null };
}

initializeYandexApiConfig();
