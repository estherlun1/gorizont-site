import "./yandex-test-mode.js";
import "./site-seasonal-theme.js";
import("./site-access-guard-yandex.js").catch(error => {
  console.error("Yandex site access guard failed to load.", error);
});
