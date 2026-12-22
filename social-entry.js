import "./yandex-test-mode.js";
import("./social-yandex.js?v=20261222-social-perf").catch(error => {
  console.error("Yandex social UI failed to load.", error);
});
