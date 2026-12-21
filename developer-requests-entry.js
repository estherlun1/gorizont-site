import "./yandex-test-mode.js";
import("./developer-requests-yandex.js").catch(error => {
  console.error("Yandex support UI failed to load.", error);
});
