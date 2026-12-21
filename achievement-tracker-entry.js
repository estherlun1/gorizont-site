import "./yandex-test-mode.js";
import("./achievement-tracker-yandex.js").catch(error => {
  console.error("Yandex achievement tracker failed to load.", error);
});
