(function () {
  "use strict";
  // Compatibility entry point for older pages. Achievement events are handled
  // exclusively by the Yandex/YDB implementation; this file must never connect
  // to Supabase.
  if (window.GorizontAchievements?.track) return;
  let tracker = null;
  const pending = [];
  window.GorizontAchievements = {
    track(event, eventKey) {
      if (!event) return Promise.resolve({ skipped: true });
      if (tracker) return tracker(event, eventKey);
      return new Promise(resolve => pending.push({ event, eventKey, resolve }));
    }
  };
  import("./achievement-tracker-yandex.js?v=20261224-yandex-only-compat-v1")
    .then(() => {
      const loaded = window.GorizontAchievements;
      if (!loaded || typeof loaded.track !== "function") {
        throw new Error("Yandex achievement tracker did not register its API.");
      }
      tracker = loaded.track.bind(loaded);
      window.GorizontAchievements.track = tracker;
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
})();