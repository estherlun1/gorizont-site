import "./yandex-test-mode.js";
import("./social-yandex.js?v=20261222-static-achievements").catch(error => {
  console.error("Yandex social UI failed to load.", error);
});
