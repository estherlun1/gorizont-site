import "./yandex-test-mode.js";
const status = document.getElementById("authStatus");
import("./auth-ui-yandex.js?v=20261224-achievement-profile-v1").catch(error => {
  if (status) {
    status.textContent = "Не удалось запустить форму входа через Yandex API.";
    status.style.color = "#a33d2b";
  }
  console.error("Yandex auth UI failed to load.", error);
});
