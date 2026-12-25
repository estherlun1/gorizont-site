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

import("./achievement-tracker-yandex.js?v=20261224-achievement-reward-outbox-v8")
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
  });
