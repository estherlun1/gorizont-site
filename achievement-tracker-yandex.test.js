import test from "node:test";
import assert from "node:assert/strict";

const PARTICIPANT_ID = "00000000-0000-4000-8000-000000000001";

function memoryStorage(seed = {}) {
  const values = new Map(Object.entries(seed));
  return {
    getItem(key) { return values.has(key) ? values.get(key) : null; },
    setItem(key, value) { values.set(key, String(value)); },
    removeItem(key) { values.delete(key); },
    snapshot() { return Object.fromEntries(values); },
  };
}

function jsonResponse(payload, status = 200) {
  return new Response(JSON.stringify(payload), {
    status,
    headers: { "Content-Type": "application/json" },
  });
}

test("achievement events retry the same idempotency key and survive a temporary outage", async () => {
  const sessionStorage = memoryStorage({
    "gorizont-auth-backend-preview": "yandex",
    "gorizont-yandex-test-session-v1": JSON.stringify({
      access_token: "a".repeat(43),
      refresh_token: "r".repeat(64),
    }),
  });
  const localStorage = memoryStorage({
    "gorizont-participant": JSON.stringify({ id: PARTICIPANT_ID }),
  });
  const calls = [];
  let serverParticipantId = PARTICIPANT_ID;
  let failuresRemaining = 6;
  let authFailuresRemaining = 1;
  let timerId = 0;
  const listeners = new Map();

  globalThis.GORIZONT_YANDEX_TEST_MODE = true;
  globalThis.GORIZONT_API_BASE_URL = "https://yandex-api.example/api/v1";
  globalThis.sessionStorage = sessionStorage;
  globalThis.fetch = async (input, init = {}) => {
    const url = new URL(String(input));
    if (url.pathname.endsWith("/auth/me")) {
      if (authFailuresRemaining > 0) {
        authFailuresRemaining -= 1;
        return jsonResponse({ error: "temporary YDB overload" }, 503);
      }
      return jsonResponse({ user: { participant: { id: serverParticipantId }, staff: null } });
    }
    if (url.pathname.endsWith("/auth/csrf")) {
      return jsonResponse({ csrf_token: "test-csrf-token-long-enough" });
    }
    if (url.pathname.endsWith("/economy/achievement")) {
      const body = JSON.parse(init.body);
      calls.push({ event: body.event, eventKey: body.event_key });
      if (failuresRemaining > 0) {
        failuresRemaining -= 1;
        return jsonResponse({ error: "temporary YDB overload" }, 503);
      }
      return jsonResponse({ success: true, unlocked: [] });
    }
    return jsonResponse({ error: "unexpected test route: " + url.pathname }, 404);
  };

  globalThis.window = {
    localStorage,
    crypto: { randomUUID: () => "stable-test-generated-key" },
    location: { origin: "https://camp.example" },
    setTimeout(callback, delay) {
      const id = ++timerId;
      if (delay < 30_000) queueMicrotask(callback);
      return id;
    },
    clearTimeout() {},
    addEventListener(name, callback) {
      listeners.set(name, callback);
    },
    dispatchEvent() {},
  };
  globalThis.document = {
    body: { append() {} },
    visibilityState: "hidden",
    addEventListener() {},
    createElement() {
      return {
        style: {},
        setAttribute() {},
        append() {},
        remove() {},
        prepend() {},
      };
    },
  };

  await import("./achievement-tracker-yandex.js?durable-retry-test");

  const first = await window.GorizontAchievements.track(
    "backpack_forbidden_attempt",
    "stable-secret-event-key-0001",
  );
  assert.equal(first.pending, false);
  assert.equal(first.error, "temporary YDB overload");
  assert.equal(calls.length, 0);
  assert.equal(localStorage.getItem("gorizont-yandex-achievement-queue-v1"), null);

  // Once /auth/me confirms the session, a later temporary write outage may
  // safely be queued under that verified participant.
  failuresRemaining = 6;
  const recovered = await window.GorizontAchievements.track(
    "backpack_forbidden_attempt",
    "stable-secret-event-key-0001",
  );
  assert.equal(recovered.pending, true);
  assert.equal(calls.length, 6);
  await new Promise(resolve => setImmediate(resolve));
  failuresRemaining = 0;
  const completed = await window.GorizontAchievements.track(
    "backpack_forbidden_attempt", "stable-secret-event-key-0001",
  );
  assert.equal(completed.success, true);
  assert.equal(calls.length, 7);
  assert.ok(calls.every(item => item.eventKey === "stable-secret-event-key-0001"));
  assert.equal(localStorage.getItem("gorizont-yandex-achievement-queue-v1"), null);

  // The mystery letter uses its own stable key and must reach the same
  // authenticated Yandex economy endpoint as game-originated achievements.
  const letter = await window.GorizontAchievements.track(
    "letter_opened",
    "letter-opened-once-v1",
  );
  assert.equal(letter.success, true);
  assert.deepEqual(calls.at(-1), {
    event: "letter_opened",
    eventKey: "letter-opened-once-v1",
  });
});
