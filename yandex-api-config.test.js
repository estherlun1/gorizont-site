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

test("the application always uses Yandex regardless of URL backend parameters", () => {
  for (const search of ["", "?auth_backend=supabase", "?auth_backend=yandex", "?auth_backend=supabase&api_base=https://evil.example/api/v1"]) {
    const storage = fakeStorage({ "gorizont-auth-backend": "supabase", "gorizont-api-base": "https://old.example/api/v1" });
    const target = {};
    const result = initializeYandexApiConfig({
      locationLike: { origin: PAGE, search },
      storage,
      target,
    });
    assert.equal(result.baseUrl, "https://d5d8v399dneu5gjjrm0o.pzzsjmlr.apigw.yandexcloud.net/api/v1");
    assert.equal(target.GORIZONT_API_BASE_URL, result.baseUrl);
    assert.equal(storage.getItem("gorizont-auth-backend"), "yandex");
    assert.equal(storage.getItem("gorizont-api-base"), result.baseUrl);
  }
});

test("the Yandex backend initializes when session storage is unavailable", () => {
  const target = {};
  const result = initializeYandexApiConfig({
    locationLike: { origin: PAGE, search: "?auth_backend=supabase" },
    storage: null,
    target,
  });
  assert.equal(result.baseUrl, "https://d5d8v399dneu5gjjrm0o.pzzsjmlr.apigw.yandexcloud.net/api/v1");
  assert.equal(target.GORIZONT_API_BASE_URL, result.baseUrl);
});

test("the Yandex backend initializes when storage methods throw", () => {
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
  assert.equal(result.baseUrl, "https://d5d8v399dneu5gjjrm0o.pzzsjmlr.apigw.yandexcloud.net/api/v1");
  assert.equal(target.GORIZONT_API_BASE_URL, result.baseUrl);
});
