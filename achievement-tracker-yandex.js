import { api } from "./api-client.js";

(() => {
  "use strict";

  const STORAGE_KEY = "gorizont-yandex-achievement-queue-v1";
  const RETRY_DELAYS = [350, 900, 1800, 3500, 7000];
  const RETRY_AFTER_FAILURE_MS = 30_000;
  const MAX_QUEUED_PER_ACCOUNT = 100;
  const queues = readQueues();
  const activeFlushes = new Set();
  const retryTimers = new Map();
  const waiters = new Map();
  let statusNotice = null;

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
        "position:fixed;z-index:99999;right:18px;bottom:18px;max-width:min(380px,calc(100vw - 36px));" +
        "padding:12px 15px;border-radius:14px;box-shadow:0 8px 28px #142b2040;" +
        "font:600 13px/1.45 Arial,sans-serif;transition:opacity .2s";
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

  function toast(item) {
    const node = document.createElement("div");
    node.style.cssText = "position:fixed;z-index:99999;right:18px;bottom:18px;max-width:min(360px,calc(100vw - 36px));padding:13px 16px;border-radius:16px;background:#244d3b;color:#fff8e8;box-shadow:0 8px 30px #142b2090;font:700 14px/1.4 Arial,sans-serif;display:flex;align-items:center;gap:10px";
    if (item.icon_path) {
      const image = document.createElement("img");
      let iconPath = String(item.icon_path);
      while (iconPath.startsWith("/")) iconPath = iconPath.slice(1);
      image.src = new URL("/gorizont-site/" + iconPath, window.location.origin).href;
      image.alt = "";
      image.style.cssText = "width:54px;height:54px;object-fit:contain";
      image.onerror = () => {
        image.remove();
        const fallback = document.createElement("span");
        fallback.textContent = "🏅";
        fallback.style.fontSize = "38px";
        node.prepend(fallback);
      };
      node.appendChild(image);
    }
    const label = document.createElement("span");
    label.textContent = "Достижение открыто: " + item.name +
      " · +" + item.reward_points + " горизонтиков";
    node.appendChild(label);
    document.body.appendChild(node);
    window.setTimeout(() => node.remove(), 7000);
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

  async function flush(participantId, { notifyOnFailure = false } = {}) {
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
          (result.unlocked || []).forEach(toast);
          if ((result.unlocked || []).length) {
            window.dispatchEvent(new CustomEvent("gorizont:points-updated"));
          }
          resolveWaiters(participantId, job.key, result);
        } catch (error) {
          console.warn("Achievement tracking:", job.event, error);
          resolveWaiters(participantId, job.key, {
            pending: true, error: String(error?.message || error),
          });
          // Background queue recovery runs on page load/visibility/online.
          // It must never show a spontaneous toast; notify only when the
          // participant just triggered an achievement in the current session.
          if (notifyOnFailure) {
            showNotice(
              "Событие достижения сохранено на устройстве и будет отправлено, когда связь с сервером восстановится."
            );
          }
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
      showNotice("Не удалось проверить вход. Войди в аккаунт и повтори действие после восстановления связи.");
      return { error: String(error?.message || error), pending: false };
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
    void flush(participantId, { notifyOnFailure: true });
    return result;
  }

  async function retryStoredQueue() {
    if (!queues.size) return;
    try {
      const currentId = await resolveParticipantId();
      if (currentId && queues.has(currentId)) void flush(currentId);
    } catch {
      // Keep all account-scoped events for a later authenticated visit.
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
  document.addEventListener("visibilitychange", () => {
    if (document.visibilityState === "visible") void retryStoredQueue();
  });
  if (queues.size) void retryStoredQueue();
})();
