import "./yandex-test-mode.js";
import("./social-yandex.js?v=20261224-own-achievements-scalar-v2").catch(error => {
  console.error("Yandex social UI failed to load.", error);
});
