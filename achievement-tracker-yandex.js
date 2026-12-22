import { api } from "./api-client.js";

(() => {
  "use strict";
  const jobs = [];
  let running = false;

  const makeKey = () => window.crypto?.randomUUID?.() ||
    ("event-" + Date.now() + "-" + Math.random().toString(36).slice(2));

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
    const delays = [350, 900];
    for (let attempt = 0; ; attempt += 1) {
      try {
        // Reuse the same event key: the YDB repository deduplicates retries.
        return await api.recordAchievementEvent(job.event, job.key);
      } catch (error) {
        if (!isRetryable(error) || attempt >= delays.length) throw error;
        await new Promise(resolve => window.setTimeout(resolve, delays[attempt]));
      }
    }
  }

  async function flush() {
    if (running) return;
    running = true;
    while (jobs.length) {
      const job = jobs[0];
      try {
        const result = await recordWithRetry(job);
        (result.unlocked || []).forEach(toast);
        if ((result.unlocked || []).length) {
          window.dispatchEvent(new CustomEvent("gorizont:points-updated"));
        }
        job.resolve(result);
      } catch (error) {
        console.warn("Achievement tracking:", job.event, error);
        job.resolve({ error: String(error?.message || error) });
      }
      jobs.shift();
    }
    running = false;
  }

  function track(event, eventKey) {
    if (!event) return Promise.resolve({ skipped: true });
    return new Promise(resolve => {
      jobs.push({ event: String(event), key: eventKey || makeKey(), resolve });
      void flush();
    });
  }

  window.GorizontAchievements = { track };
  window.addEventListener("gorizont:map-hunt-completed", () => track("map_run_completed"));
  document.addEventListener("click", event => {
    if (event.target.closest(".camp-hotspot-fire")) track("fires_button_clicked");
  });
})();
