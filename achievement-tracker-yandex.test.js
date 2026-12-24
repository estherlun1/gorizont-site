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
  let pointsUpdated = 0;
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
    if (url.pathname.endsWith("/auth/csrf")) {
      return jsonResponse({ csrf_token: "test-csrf-token-long-enough" });
    }
    if (url.pathname.endsWith("/economy/achievement/rewards/process")) {
      return jsonResponse({ processed: 1, points_awarded: 10 });
    }
    if (url.pathname.endsWith("/economy/achievement")) {
      const body = JSON.parse(init.body);
      calls.push({ event: body.event, eventKey: body.event_key });
      if (failuresRemaining > 0) {
        failuresRemaining -= 1;
        return jsonResponse({ error: "temporary YDB overload" }, 503);
      }
      const unlocked = body.event === "letter_opened" ? [{
        code: "letter_from_nowhere",
        name: "Письмо из ниоткуда",
        icon_path: "assets/achievements/letter-from-nowhere.png",
        reward_points: 0,
        level: 1,
      }] : [];
      return jsonResponse({ success: true, unlocked });
    }
    return jsonResponse({ error: "unexpected test route: " + url.pathname }, 404);
  };

  globalThis.window = {
    localStorage,
    crypto: { randomUUID: () => "stable-test-generated-key" },
    location: { origin: "https://camp.example", pathname: "/gorizont-site/" },
    setTimeout(callback, delay) {
      const id = ++timerId;
      if (delay < 7_500) queueMicrotask(callback);
      return id;
    },
    clearTimeout() {},
    addEventListener(name, callback) {
      listeners.set(name, callback);
    },
    dispatchEvent(event) {
      if (event?.type === "gorizont:points-updated") pointsUpdated += 1;
    },
  };
  const createdElements = [];
  const bodyChildren = [];
  function createElement(tagName) {
    const element = {
      tagName,
      style: {},
      attributes: {},
      children: [],
      setAttribute(name, value) { this.attributes[name] = value; },
      appendChild(child) {
        child.parentNode = this;
        this.children.push(child);
        return child;
      },
      append(...children) { children.forEach(child => this.appendChild(child)); },
      prepend(child) {
        child.parentNode = this;
        this.children.unshift(child);
      },
      remove() {
        this.removed = true;
        if (this.parentNode) {
          this.parentNode.children = this.parentNode.children.filter(child => child !== this);
        }
      },
      get allText() {
        return String(this.textContent || "") + this.children.map(child => child.allText || child.textContent || "").join("");
      },
    };
    createdElements.push(element);
    return element;
  }
  globalThis.document = {
    body: {
      append(...children) { bodyChildren.push(...children); },
      appendChild(child) { bodyChildren.push(child); child.parentNode = this; return child; },
    },
    visibilityState: "hidden",
    addEventListener() {},
    createElement,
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
  const toastStack = createdElements.find(item => item.className === "gorizont-achievement-toast-stack");
  assert.ok(toastStack, "achievement unlocks must create a persistent bottom-right toast stack");
  assert.match(toastStack.style.cssText, /z-index:100300/,
    "unlock toast must appear above the letter modal");
  const toast = createdElements.find(item => item.className === "gorizont-achievement-toast");
  assert.ok(toast, "a newly unlocked achievement must show a visible toast");
  assert.match(toast.allText, /Достижение получено!/);
  assert.match(toast.allText, /Письмо из ниоткуда/);
  assert.doesNotMatch(toast.allText, /0 горизонтиков/,
    "the unlock celebration must not wait for or depend on wallet credit");
  await new Promise(resolve => setImmediate(resolve));
  assert.ok(pointsUpdated > 0,
    "wallet refresh must happen after the independent reward outbox processor succeeds");
});
