import "./yandex-test-mode.js";
import("./social-yandex.js?v=20261223-own-achievements-fix").catch(error => {
  console.error("Yandex social UI failed to load.", error);
});
