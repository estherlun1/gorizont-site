import "./yandex-test-mode.js";
import("./social-yandex.js?v=20261222-static-achievements-v2").catch(error => {
  console.error("Yandex social UI failed to load.", error);
});
