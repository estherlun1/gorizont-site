import "./yandex-test-mode.js";

// Game scripts can become interactive while the tracker module is still
// downloading. Queue those events instead of silently dropping optional calls.
const pending = [];
let tracker = null;

const bridge = {
  track(event, eventKey) {
    if (!event) return Promise.resolve({ skipped: true });
    if (tracker) return tracker(event, eventKey);
    return new Promise(resolve => pending.push({ event: String(event), eventKey, resolve }));
  },
};

window.GorizontAchievements = bridge;

import("./achievement-tracker-yandex.js?v=20261224-achievement-replay-refresh-v4")
  .then(() => {
    const loaded = window.GorizontAchievements;
    if (!loaded || loaded === bridge || typeof loaded.track !== "function") {
      throw new Error("Yandex achievement tracker did not register its API.");
    }

    tracker = loaded.track.bind(loaded);
    window.GorizontAchievements = bridge;

    for (const job of pending.splice(0)) {
      Promise.resolve(tracker(job.event, job.eventKey))
        .then(job.resolve)
        .catch(error => job.resolve({ error: String(error?.message || error) }));
    }
  })
  .catch(error => {
    console.error("Yandex achievement tracker failed to load.", error);
    for (const job of pending.splice(0)) {
      job.resolve({ error: String(error?.message || error) });
    }
    const notice = document.createElement("div");
    notice.textContent = "Не удалось подключить сохранение достижений. Обнови страницу и повтори игру.";
    notice.setAttribute("role", "status");
    notice.style.cssText = "position:fixed;right:16px;bottom:16px;z-index:100320;max-width:min(360px,calc(100vw - 32px));padding:12px 15px;border-radius:14px;background:#8a4d35;color:#fff;font:600 13px/1.4 Arial,sans-serif;box-shadow:0 8px 24px #0003";
    document.body.append(notice);
  });
