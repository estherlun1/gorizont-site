import "./yandex-test-mode.js";
const status = document.getElementById("authStatus");
import("./auth-ui-yandex.js?v=20261224-game-history-labels-v5").catch(error => {
  if (status) {
    status.textContent = "Не удалось открыть форму входа.";
    status.style.color = "#a33d2b";
  }
  console.error("Не удалось загрузить форму входа.", error);
});
