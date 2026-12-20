// Production remains on Supabase by default. Yandex is selected only when
// the user explicitly opens the migration preview; the choice then follows
// same-tab navigation to profile and game pages.
const params = new URLSearchParams(window.location.search);
const requestedBackend = params.get("auth_backend");
if (requestedBackend === "yandex") {
  sessionStorage.setItem("gorizont-auth-backend-preview", "yandex");
} else if (requestedBackend === "supabase") {
  sessionStorage.removeItem("gorizont-auth-backend-preview");
}
const useYandex = requestedBackend === "yandex" ||
  sessionStorage.getItem("gorizont-auth-backend-preview") === "yandex";

if (useYandex) {
  import("./auth-ui-yandex.js").catch(error => {
    const status = document.getElementById("authStatus");
    if (status) {
      status.textContent = "Не удалось запустить форму Yandex авторизации.";
      status.style.color = "#a33d2b";
    }
    console.error("Yandex auth UI failed to load.", error);
  });
} else {
  import("./auth-ui.js").catch(error => {
    const status = document.getElementById("authStatus");
    if (status) {
      status.textContent = "Не удалось запустить форму авторизации.";
      status.style.color = "#a33d2b";
    }
    console.error("Supabase auth UI failed to load.", error);
  });
}
