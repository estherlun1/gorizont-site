import "./yandex-test-mode.js";
import("./social-yandex.js").catch(error => {
  console.error("Yandex social UI failed to load.", error);
});
