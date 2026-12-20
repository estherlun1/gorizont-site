// Temporary backend selector for side-by-side migration testing.
 // Production remains on the existing Supabase auth UI unless the preview
 // parameter is explicitly supplied.
 const authBackend = new URLSearchParams(window.location.search).get("auth_backend");
 if (authBackend === "yandex") {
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
