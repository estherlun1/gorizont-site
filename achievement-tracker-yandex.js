import { api } from "./api-client.js?v=20261224-achievement-reward-outbox-v1";

(() => {
  "use strict";

  const STORAGE_KEY = "gorizont-yandex-achievement-queue-v1";
  const RETRY_DELAYS = [350, 900, 1800, 3500, 7000];
  const RETRY_AFTER_FAILURE_MS = 30_000;
  const MAX_QUEUED_PER_ACCOUNT = 100;
  const queues = readQueues();
  const activeFlushes = new Set();
  const activeRewardProcessors = new Set();
  const rewardProcessRequested = new Set();
  const retryTimers = new Map();
  const rewardRetryTimers = new Map();
  const waiters = new Map();
  let statusNotice = null;
  let toastStack = null;

  function readQueues() {
    try {
      const parsed = JSON.parse(window.localStorage?.getItem(STORAGE_KEY) || "{}");
      if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) return new Map();
      const result = new Map();
      for (const [participantId, entries] of Object.entries(parsed)) {
        if (!Array.isArray(entries)) continue;
        const safeEntries = entries
          .filter(item => item && typeof item.event === "string" &&
            typeof item.key === "string" && item.key.length >= 8)
          .slice(-MAX_QUEUED_PER_ACCOUNT)
          .map(item => ({
            event: item.event,
            key: item.key,
            createdAt: Number(item.createdAt) || Date.now(),
          }));
        if (safeEntries.length) result.set(participantId, safeEntries);
      }
      return result;
    } catch {
      return new Map();
    }
  }

  function persistQueues() {
    try {
      const stored = Object.fromEntries(
        [...queues.entries()].filter(([, entries]) => entries.length)
      );
      if (Object.keys(stored).length) {
        window.localStorage?.setItem(STORAGE_KEY, JSON.stringify(stored));
      } else {
        window.localStorage?.removeItem(STORAGE_KEY);
      }
    } catch (error) {
      console.warn("Achievement queue could not be persisted locally:", error);
    }
  }

  function currentParticipantId(user) {
    const id = user?.participant?.id;
    return typeof id === "string" && id.length >= 36 ? id : null;
  }

  function storedParticipantId() {
    try {
      const participant = JSON.parse(window.localStorage?.getItem("gorizont-participant") || "null");
      return currentParticipantId({ participant });
    } catch {
      return null;
    }
  }

  async function resolveParticipantId() {
    // A cached profile or localStorage value is not proof of a live session.
    // Always ask the Yandex API before an event is queued or submitted.
    const user = await api.me();
    return currentParticipantId(user);
  }

  function makeKey() {
    return window.crypto?.randomUUID?.() ||
      ("event-" + Date.now() + "-" + Math.random().toString(36).slice(2));
  }

  function showNotice(message, kind = "warning") {
    if (!statusNotice) {
      statusNotice = document.createElement("div");
      statusNotice.setAttribute("role", "status");
      statusNotice.setAttribute("aria-live", "polite");
      statusNotice.style.cssText =
        "position:fixed;z-index:100320;right:16px;bottom:calc(16px + env(safe-area-inset-bottom));" +
        "max-width:min(390px,calc(100vw - 32px));padding:12px 15px;border-radius:14px;" +
        "box-shadow:0 8px 28px #142b2040;font:600 13px/1.45 Arial,sans-serif;transition:opacity .2s";
      document.body.append(statusNotice);
    }
    statusNotice.style.background = kind === "success" ? "#244d3b" : "#8a4d35";
    statusNotice.style.color = "#fff8e8";
    statusNotice.textContent = message;
    statusNotice.style.opacity = "1";
    window.clearTimeout(statusNotice.hideTimer);
    statusNotice.hideTimer = window.setTimeout(() => {
      if (statusNotice) statusNotice.style.opacity = "0";
    }, 9000);
  }

  function getToastStack() {
    if (toastStack) return toastStack;
    toastStack = document.createElement("div");
    toastStack.className = "gorizont-achievement-toast-stack";
    toastStack.setAttribute("aria-live", "polite");
    toastStack.setAttribute("aria-relevant", "additions");
    toastStack.style.cssText =
      "position:fixed;z-index:100300;right:16px;bottom:calc(16px + env(safe-area-inset-bottom));" +
      "display:flex;flex-direction:column;align-items:stretch;gap:9px;" +
      "width:min(390px,calc(100vw - 32px));pointer-events:none";
    document.body.appendChild(toastStack);
    return toastStack;
  }

  function achievementIconUrl(iconPath) {
    const relativePath = String(iconPath || "").split("/").filter(Boolean).join("/");
    const pagePath = String(window.location.pathname || "");
    const basePath = pagePath.startsWith("/gorizont-site/") ? "/gorizont-site/" : "/";
    return new URL(basePath + relativePath, window.location.origin).href;
  }

  function toast(item) {
    const stack = getToastStack();
    const node = document.createElement("div");
    node.className = "gorizont-achievement-toast";
    node.setAttribute("role", "status");
    node.style.cssText =
      "display:flex;align-items:center;gap:11px;width:100%;min-width:0;padding:12px 15px;" +
      "border:1px solid #d7bd87;border-radius:17px;background:linear-gradient(145deg,#285440,#1d4034);" +
      "color:#fff8e8;box-shadow:0 10px 32px #101e1870;font:600 13px/1.35 Inter,Arial,sans-serif;" +
      "pointer-events:auto;opacity:1;transition:opacity .2s";
    const fallback = document.createElement("span");
    fallback.textContent = "🏅";
    fallback.style.cssText =
      "flex:0 0 48px;width:48px;height:48px;display:grid;place-items:center;font-size:35px";
    if (item.icon_path) {
      const image = document.createElement("img");
      image.src = achievementIconUrl(item.icon_path);
      image.alt = "";
      image.style.cssText = "flex:0 0 48px;width:48px;height:48px;object-fit:contain";
      image.onerror = () => {
        image.remove();
        node.prepend(fallback);
      };
      node.appendChild(image);
    } else {
      node.appendChild(fallback);
    }
    const copy = document.createElement("span");
    copy.style.cssText = "display:flex;flex-direction:column;gap:3px;min-width:0";
    const heading = document.createElement("strong");
    heading.textContent = "Достижение получено!";
    heading.style.cssText =
      "font-size:11px;letter-spacing:.04em;text-transform:uppercase;color:#f4d99e";
    const name = document.createElement("span");
    name.textContent = item.name || "Новое достижение";
    name.style.cssText = "font-size:15px;font-weight:800;overflow-wrap:anywhere";
    copy.appendChild(heading);
    copy.appendChild(name);
    if (Number(item.level) > 1) {
      const level = document.createElement("small");
      level.textContent = "Уровень " + Number(item.level);
      level.style.cssText = "color:#dce9d7;font-size:11px";
      copy.appendChild(level);
    }
    node.appendChild(copy);
    stack.appendChild(node);
    window.setTimeout(() => node.remove(), 7500);
  }

  function isRetryable(error) {
    const status = Number(error?.status || 0);
    return error?.code === "API_TIMEOUT" || !status ||
      status === 408 || status === 429 || status >= 500;
  }

  async function recordWithRetry(job) {
    for (let attempt = 0; ; attempt += 1) {
      try {
        // The stable event key makes every retry safe against duplicate writes.
        return await api.recordAchievementEvent(job.event, job.key);
      } catch (error) {
        if (!isRetryable(error) || attempt >= RETRY_DELAYS.length) throw error;
        const delay = error?.status === 429
          ? Math.max(RETRY_DELAYS[attempt], 1500 * (attempt + 1))
          : RETRY_DELAYS[attempt];
        await new Promise(resolve => window.setTimeout(resolve, delay));
      }
    }
  }

  function scheduleRewardRetry(participantId) {
    if (rewardRetryTimers.has(participantId)) return;
    const timer = window.setTimeout(() => {
      rewardRetryTimers.delete(participantId);
      void processPendingRewards(participantId);
    }, RETRY_AFTER_FAILURE_MS);
    rewardRetryTimers.set(participantId, timer);
  }

  async function processPendingRewards(participantId) {
    if (activeRewardProcessors.has(participantId)) {
      // A second achievement may be unlocked while the first outbox pass is
      // still running. Schedule another pass so its reward is not left behind.
      rewardProcessRequested.add(participantId);
      return;
    }
    activeRewardProcessors.add(participantId);
    try {
      const currentId = await resolveParticipantId();
      if (currentId !== participantId) return;
      const result = await api.processPendingAchievementRewards();
      if (Number(result?.processed || 0) > 0) {
        window.dispatchEvent(new CustomEvent("gorizont:points-updated"));
      }
    } catch (error) {
      console.warn("Achievement reward outbox processing:", error);
      if (isRetryable(error)) scheduleRewardRetry(participantId);
    } finally {
      activeRewardProcessors.delete(participantId);
      if (rewardProcessRequested.delete(participantId)) {
        void processPendingRewards(participantId);
      }
    }
  }

  function resolveWaiters(participantId, key, result) {
    const waiterKey = participantId + ":" + key;
    const listeners = waiters.get(waiterKey) || [];
    waiters.delete(waiterKey);
    for (const resolve of listeners) resolve(result);
  }

  function scheduleRetry(participantId) {
    if (retryTimers.has(participantId)) return;
    const timer = window.setTimeout(async () => {
      retryTimers.delete(participantId);
      try {
        const currentId = await resolveParticipantId();
        if (currentId === participantId) void flush(participantId);
      } catch {
        // Leave the durable queue untouched. It will be retried on the next
        // online event, page visibility change, or new achievement event.
      }
    }, RETRY_AFTER_FAILURE_MS);
    retryTimers.set(participantId, timer);
  }

  async function flush(participantId) {
    if (activeFlushes.has(participantId)) return;
    const queue = queues.get(participantId);
    if (!queue?.length) return;

    activeFlushes.add(participantId);
    try {
      while (queue.length) {
        const job = queue[0];
        try {
          const currentId = await resolveParticipantId();
          if (currentId !== participantId) {
            // Never send a queued achievement under a different account.
            resolveWaiters(participantId, job.key, {
              pending: true, error: "Событие ожидает входа в исходный аккаунт.",
            });
            return;
          }
          const result = await recordWithRetry(job);
          queue.shift();
          persistQueues();
          const unlocked = Array.isArray(result.unlocked) ? result.unlocked : [];
          unlocked.forEach(item => {
            // Celebrate the unlock itself; balance refresh happens independently.
            toast(item);
            window.dispatchEvent(new CustomEvent("gorizont:achievement-unlocked", { detail: item }));
          });
          // Refresh the profile even for an idempotent replay: the original
          // request may have committed while its response was lost. A retry can
          // return duplicate=true with no toast payload, but the card is in YDB.
          window.dispatchEvent(new CustomEvent("gorizont:achievements-updated"));
          // Wallet credit is a separate durable operation. Do not delay the
          // unlock toast or achievement card refresh while points are processed.
          void processPendingRewards(participantId);
          resolveWaiters(participantId, job.key, result);
        } catch (error) {
          console.warn("Achievement tracking:", job.event, error);
          resolveWaiters(participantId, job.key, {
            pending: true, error: String(error?.message || error),
          });

          if (isRetryable(error)) scheduleRetry(participantId);
          break;
        }
      }
    } finally {
      if (!queue.length) {
        queues.delete(participantId);
        persistQueues();
      }
      activeFlushes.delete(participantId);
    }
  }

  async function track(event, eventKey) {
    if (!event) return { skipped: true };
    let participantId;
    // Verify the live Yandex session before persisting anything locally.
    // A stale gorizont-participant value must never create a false "saved later" notice.
    try {
      participantId = await resolveParticipantId();
    } catch (error) {
      // A transient /auth/me failure must not discard a game event for a user
      // who has already authenticated in this tab. Queue it under the known
      // account ID; flush() still verifies the live session before any write.
      participantId = currentParticipantId(api.getCurrentUser?.()) || storedParticipantId();
      if (!participantId) {
        showNotice("Не удалось проверить вход. Войди в аккаунт и повтори действие после восстановления связи.");
        return { error: String(error?.message || error), pending: false };
      }
      showNotice("Действие сохранено. Достижение проверится автоматически, когда связь с аккаунтом восстановится.", "success");
    }
    if (!participantId) {
      showNotice("Чтобы сохранить достижение, сначала войди в аккаунт участника.");
      return { error: "Требуется авторизация.", pending: false };
    }

    const key = eventKey || makeKey();
    let queue = queues.get(participantId);
    if (!queue) {
      queue = [];
      queues.set(participantId, queue);
    }
    let job = queue.find(item => item.key === key);
    if (!job) {
      if (queue.length >= MAX_QUEUED_PER_ACCOUNT) {
        showNotice("Очередь достижений заполнена. Подключись к интернету и обнови страницу.");
        return { error: "ACHIEVEMENT_QUEUE_FULL", pending: false };
      }
      job = { event: String(event), key, createdAt: Date.now() };
      queue.push(job);
      persistQueues();
    }

    const waiterKey = participantId + ":" + key;
    const result = new Promise(resolve => {
      const listeners = waiters.get(waiterKey) || [];
      listeners.push(resolve);
      waiters.set(waiterKey, listeners);
    });
    void flush(participantId);
    return result;
  }

  async function retryStoredQueue() {
    try {
      const currentId = await resolveParticipantId();
      if (!currentId) return;
      // Pending wallet rewards are independent of the local event queue and
      // must still be retried after a reload or when the tab becomes visible.
      void processPendingRewards(currentId);
      if (queues.has(currentId)) void flush(currentId);
    } catch {
      // Keep all account-scoped events and reward outbox rows for a later visit.
    }
  }

  // Keep the global events that are emitted by the main map and campfire UI.
  window.addEventListener("gorizont:map-hunt-completed", () => {
    void track("map_run_completed");
  });
  document.addEventListener("click", event => {
    if (event.target?.closest?.(".camp-hotspot-fire")) {
      void track("fires_button_clicked");
    }
  });

  window.GorizontAchievements = Object.freeze({ track });
  window.addEventListener("online", retryStoredQueue);
  window.addEventListener("pageshow", retryStoredQueue);
  window.addEventListener("gorizont:auth-changed", retryStoredQueue);
  document.addEventListener("visibilitychange", () => {
    if (document.visibilityState === "visible") void retryStoredQueue();
  });
  void retryStoredQueue();
})();
