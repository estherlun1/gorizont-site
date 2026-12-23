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
    snapshot() { return Object.fromEntries(values); },
  };
}

const PAGE = "https://gorizont-camp.marp200383.workers.dev";
const GATEWAY = "https://d5dexample.apigw.yandexcloud.net/api/v1";

test("Yandex API base accepts HTTPS Yandex API Gateway origin with the exact /api/v1 path", () => {
  assert.equal(normalizeYandexApiBase(GATEWAY, PAGE), GATEWAY);
});

test("Yandex API base accepts a same-origin API proxy path", () => {
  assert.equal(normalizeYandexApiBase("/api/v1", PAGE), "/api/v1");
});

test("Yandex API base rejects HTTP, lookalike domains, credentials, query strings and other paths", () => {
  for (const value of [
    "http://d5dexample.apigw.yandexcloud.net/api/v1",
    "https://d5dexample.apigw.yandexcloud.net.evil.test/api/v1",
    "https://user:pass@d5dexample.apigw.yandexcloud.net/api/v1",
    "https://d5dexample.apigw.yandexcloud.net/api/v1?redirect=evil",
    "https://d5dexample.apigw.yandexcloud.net/auth",
  ]) {
    assert.throws(() => normalizeYandexApiBase(value, PAGE), TypeError, value);
  }
});

test("explicit Yandex preview saves its Gateway URL only in tab session storage", () => {
  const storage = fakeStorage();
  const target = {};
  const result = initializeYandexApiConfig({
    locationLike: {
      origin: PAGE,
      search: "?auth_backend=yandex&api_base=" + encodeURIComponent(GATEWAY),
    },
    storage,
    target,
  });
  assert.equal(result.preview, true);
  assert.equal(result.baseUrl, GATEWAY);
  assert.equal(target.GORIZONT_API_BASE_URL, GATEWAY);
  assert.deepEqual(storage.snapshot(), {
    "gorizont-auth-backend-preview": "yandex",
    "gorizont-yandex-api-base": GATEWAY,
  });
});

test("Yandex selection persists to same-tab pages after query parameters disappear", () => {
  const storage = fakeStorage({
    "gorizont-auth-backend-preview": "yandex",
    "gorizont-yandex-api-base": GATEWAY,
  });
  const target = {};
  const result = initializeYandexApiConfig({
    locationLike: { origin: PAGE, search: "" },
    storage,
    target,
  });
  assert.equal(result.preview, true);
  assert.equal(result.baseUrl, GATEWAY);
  assert.equal(target.GORIZONT_API_BASE_URL, GATEWAY);
});

test("Yandex preview without a Gateway fails closed and never chooses the website origin", () => {
  const storage = fakeStorage();
  const target = {};
  const result = initializeYandexApiConfig({
    locationLike: { origin: PAGE, search: "?auth_backend=yandex" },
    storage,
    target,
  });
  assert.equal(result.preview, true);
  assert.equal(result.baseUrl, null);
  assert.match(result.error, /API ещё не настроен/);
  assert.equal(target.GORIZONT_API_BASE_URL, undefined);
});

test("explicit Supabase selection clears only tab-scoped Yandex preview values", () => {
  const storage = fakeStorage({
    "gorizont-auth-backend-preview": "yandex",
    "gorizont-yandex-api-base": GATEWAY,
  });
  const target = { GORIZONT_API_BASE_URL: GATEWAY, GORIZONT_API_CONFIG_ERROR: "old error" };
  const result = initializeYandexApiConfig({
    locationLike: { origin: PAGE, search: "?auth_backend=supabase" },
    storage,
    target,
  });
  assert.equal(result.preview, false);
  assert.deepEqual(storage.snapshot(), {});
  assert.equal(target.GORIZONT_API_BASE_URL, undefined);
  assert.equal(target.GORIZONT_API_CONFIG_ERROR, undefined);
});


test("Yandex preview still initializes when session storage is unavailable", () => {
  const target = {};
  const result = initializeYandexApiConfig({
    locationLike: {
      origin: PAGE,
      search: "?auth_backend=yandex&api_base=" + encodeURIComponent(GATEWAY),
    },
    storage: null,
    target,
  });
  assert.equal(result.preview, true);
  assert.equal(result.baseUrl, GATEWAY);
  assert.equal(target.GORIZONT_API_BASE_URL, GATEWAY);
});

test("Yandex preview tolerates storage methods that throw", () => {
  const brokenStorage = {
    getItem() { throw new Error("storage blocked"); },
    setItem() { throw new Error("storage blocked"); },
    removeItem() { throw new Error("storage blocked"); },
  };
  const target = { GORIZONT_YANDEX_TEST_MODE: true };
  const result = initializeYandexApiConfig({
    locationLike: { origin: PAGE, search: "" },
    storage: brokenStorage,
    target,
  });
  assert.equal(result.preview, true);
  assert.equal(result.baseUrl, "https://d5d8v399dneu5gjjrm0o.pzzsjmlr.apigw.yandexcloud.net/api/v1");
  assert.equal(target.GORIZONT_API_BASE_URL, result.baseUrl);
});

test("remembered Yandex preview can use global API config if storage is blocked", () => {
  const target = { GORIZONT_API_BASE_URL: GATEWAY };
  const result = initializeYandexApiConfig({
    locationLike: { origin: PAGE, search: "?auth_backend=yandex" },
    storage: null,
    target,
  });
  assert.equal(result.preview, true);
  assert.equal(result.baseUrl, GATEWAY);
});
