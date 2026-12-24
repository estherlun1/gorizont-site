// Единственный активный транспорт сайта — API на инфраструктуре лагеря.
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
    /* Сетевые настройки доступны и без sessionStorage. */
  }

  const blockedMessage = "Запрос к отключённому сервису заблокирован.";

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
    console.warn(blockedMessage, { channel, url: String(value || "") });
  }

  if (typeof window.fetch === "function") {
    const nativeFetch = window.fetch.bind(window);
    window.fetch = function(input, init) {
      const url = typeof input === "string" ? input : input?.url;
      if (isSupabaseUrl(url)) {
        markBlocked("fetch", url);
        return Promise.reject(new Error(blockedMessage));
      }
      return nativeFetch(input, init);
    };
    globalThis.fetch = window.fetch;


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
    /* sendBeacon guard is optional in restricted browsers. */
  }


})();
