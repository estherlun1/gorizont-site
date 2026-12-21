import "./yandex-test-mode.js";
import("./notifications-yandex.js").catch(error => {
  console.error("Yandex notifications failed to load.", error);
});
