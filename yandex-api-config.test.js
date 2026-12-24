import test from "node:test";
import assert from "node:assert/strict";
import {
  initializeYandexApiConfig,
  normalizeYandexApiBase,
} from "./yandex-api-config.js";

function fakeStorage(initial = {}) {
  const values = new Map(Object.entries(initial));
  return {
    getItem(key) { return values.has(key) ? values.get(key) : null; },
    setItem(key, value) { values.set(key, String(value)); },
    removeItem(key) { values.delete(key); },
  };
}

const PAGE = "https://gorizont-camp.marp200383.workers.dev";
const GATEWAY = "https://d5d8v399dneu5gjjrm0o.pzzsjmlr.apigw.yandexcloud.net/api/v1";

test("API base accepts only a secure Yandex Gateway or same-origin proxy", () => {
  assert.equal(normalizeYandexApiBase(GATEWAY, PAGE), GATEWAY);
  assert.equal(normalizeYandexApiBase("/api/v1", PAGE), "/api/v1");
  for (const value of [
    "http://d5d8v399dneu5gjjrm0o.apigw.yandexcloud.net/api/v1",
    "https://example.apigw.yandexcloud.net.evil.com/api/v1",
    "https://user:pass@d5d8v399dneu5gjjrm0o.apigw.yandexcloud.net/api/v1",
    "https://d5d8v399dneu5gjjrm0o.apigw.yandexcloud.net/api/v1?x=1",
    "https://d5d8v399dneu5gjjrm0o.apigw.yandexcloud.net/other",
  ]) assert.throws(() => normalizeYandexApiBase(value, PAGE));
});

test("the application always selects Yandex and ignores legacy backend URL parameters", () => {
  for (const search of [
    "",
    "?auth_backend=supabase",
    "?auth_backend=yandex",
    "?auth_backend=supabase&api_base=https://evil.example/api/v1",
  ]) {
    const storage = fakeStorage({
      "gorizont-auth-backend": "supabase",
      "gorizont-api-base": "https://old.example/api/v1",
    });
    const target = {};
    const result = initializeYandexApiConfig({
      locationLike: { origin: PAGE, search },
      storage,
      target,
    });
    assert.equal(result.baseUrl, GATEWAY);
    assert.equal(target.GORIZONT_API_BASE_URL, GATEWAY);
    assert.equal(storage.getItem("gorizont-auth-backend"), "yandex");
    assert.equal(storage.getItem("gorizont-api-base"), GATEWAY);
  }
});

test("Yandex API configuration works when session storage is unavailable", () => {
  const target = {};
  const result = initializeYandexApiConfig({
    locationLike: { origin: PAGE, search: "?auth_backend=supabase" },
    storage: null,
    target,
  });
  assert.equal(result.baseUrl, GATEWAY);
  assert.equal(target.GORIZONT_API_BASE_URL, GATEWAY);
});

test("Yandex API configuration works when storage methods throw", () => {
  const brokenStorage = {
    getItem() { throw new Error("storage blocked"); },
    setItem() { throw new Error("storage blocked"); },
    removeItem() { throw new Error("storage blocked"); },
  };
  const target = {};
  const result = initializeYandexApiConfig({
    locationLike: { origin: PAGE, search: "" },
    storage: brokenStorage,
    target,
  });
  assert.equal(result.baseUrl, GATEWAY);
  assert.equal(target.GORIZONT_API_BASE_URL, GATEWAY);
});
