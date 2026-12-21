// Test-only browser bootstrap. This branch is deliberately Yandex-only.
(() => {
  if (typeof window === "undefined" || typeof document === "undefined") return;
  if (globalThis.GORIZONT_YANDEX_TEST_MODE) return;

  const API_BASE = "https://d5d8v399dneu5gjjrm0o.pzzsjmlr.apigw.yandexcloud.net/api/v1";
  const STORAGE_BACKEND_KEY = "gorizont-auth-backend-preview";
  const STORAGE_API_KEY = "gorizont-yandex-api-base";
  globalThis.GORIZONT_YANDEX_TEST_MODE = true;
  globalThis.GORIZONT_API_BASE_URL = API_BASE;

  try {
    sessionStorage.setItem(STORAGE_BACKEND_KEY, "yandex");
    sessionStorage.setItem(STORAGE_API_KEY, API_BASE);
  } catch (error) {
    console.warn("Yandex test mode could not persist the backend flag:", error);
  }

  const blockedMessage = "Supabase отключён в тестовой ветке Горизонта. Запрос не отправлен.";
  let blockedCount = 0;
  let bannerStatus = null;

  function isSupabaseUrl(value) {
    try {
      const raw = typeof value === "string" ? value : value?.url;
      if (typeof raw !== "string") return false;
      const host = new URL(raw, location.href).hostname.toLowerCase();
      return host === "supabase.co" || host.endsWith(".supabase.co");
    } catch {
      return false;
    }
  }

  function markBlocked(channel, value) {
    blockedCount += 1;
    if (bannerStatus) {
      bannerStatus.textContent = "Supabase заблокирован · попыток: " + blockedCount;
    }
    console.warn(blockedMessage, { channel, url: String(value || "") });
  }

  if (typeof window.fetch === "function") {
    const nativeFetch = window.fetch.bind(window);
    globalThis.GORIZONT_NATIVE_FETCH = nativeFetch;
    window.fetch = function(input, init) {
      const url = typeof input === "string" ? input : input?.url;
      if (isSupabaseUrl(url)) {
        markBlocked("fetch", url);
        return Promise.reject(new Error(blockedMessage));
      }
      return nativeFetch(input, init);
    };
    globalThis.fetch = window.fetch;

    globalThis.GORIZONT_YANDEX_API_PROBE = async () => {
      if (!bannerStatus) return;
      bannerStatus.textContent = "Проверяем Yandex API…";
      try {
        const response = await nativeFetch(API_BASE + "/site/access", {
          method: "GET",
          credentials: "include",
          cache: "no-store",
          headers: { Accept: "application/json" }
        });
        const payload = await response.json().catch(() => ({}));
        if (response.ok && typeof payload.mode === "string") {
          bannerStatus.textContent = "YDB API отвечает · " + payload.mode;
          bannerStatus.style.color = "#c9f7d2";
        } else {
          bannerStatus.textContent = "Yandex API: HTTP " + response.status;
          bannerStatus.style.color = "#ffe0ae";
        }
      } catch (error) {
        bannerStatus.textContent = "Нет связи с Yandex API · проверь CORS";
        bannerStatus.style.color = "#ffd0c8";
        console.error("Yandex test API probe failed:", error);
      }
    };
  }

  if (window.XMLHttpRequest?.prototype) {
    const nativeOpen = XMLHttpRequest.prototype.open;
    XMLHttpRequest.prototype.open = function(method, url, ...rest) {
      if (isSupabaseUrl(url)) {
        markBlocked("XMLHttpRequest", url);
        throw new Error(blockedMessage);
      }
      return nativeOpen.call(this, method, url, ...rest);
    };
  }

  if (typeof window.WebSocket === "function") {
    const NativeWebSocket = window.WebSocket;
    const GuardedWebSocket = function(url, protocols) {
      if (isSupabaseUrl(url)) {
        markBlocked("WebSocket", url);
        throw new Error(blockedMessage);
      }
      return protocols === undefined
        ? new NativeWebSocket(url)
        : new NativeWebSocket(url, protocols);
    };
    Object.setPrototypeOf(GuardedWebSocket, NativeWebSocket);
    GuardedWebSocket.prototype = NativeWebSocket.prototype;
    window.WebSocket = GuardedWebSocket;
  }

  try {
    if (navigator.sendBeacon) {
      const nativeBeacon = navigator.sendBeacon.bind(navigator);
      navigator.sendBeacon = function(url, data) {
        if (isSupabaseUrl(url)) {
          markBlocked("sendBeacon", url);
          return false;
        }
        return nativeBeacon(url, data);
      };
    }
  } catch (error) {
    console.warn("Could not install sendBeacon guard:", error);
  }

  const banner = document.createElement("aside");
  banner.setAttribute("role", "status");
  banner.setAttribute("aria-live", "polite");
  banner.style.cssText = "position:fixed;right:10px;bottom:10px;z-index:2147483647;max-width:min(92vw,430px);display:flex;flex-direction:column;gap:4px;padding:10px 13px;border:1px solid rgba(255,255,255,.25);border-radius:13px;background:#173d31;color:#fff;box-shadow:0 8px 26px rgba(0,0,0,.28);font:600 12px/1.35 Inter,system-ui,sans-serif";
  const title = document.createElement("strong");
  title.textContent = "ТЕСТОВАЯ КОПИЯ · YANDEX ONLY";
  const detail = document.createElement("span");
  detail.textContent = "Supabase-запросы заблокированы";
  detail.style.cssText = "font-weight:500;opacity:.9";
  bannerStatus = document.createElement("span");
  bannerStatus.textContent = "Yandex API проверяется…";
  bannerStatus.style.cssText = "font-weight:600;color:#ffe0ae";
  banner.append(title, detail, bannerStatus);
  (document.body || document.documentElement).append(banner);

  if (globalThis.GORIZONT_YANDEX_API_PROBE) {
    void globalThis.GORIZONT_YANDEX_API_PROBE();
  }
})();
