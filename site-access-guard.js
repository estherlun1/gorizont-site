// The existing Supabase guard remains the default production behavior.
// Yandex preview uses the same server-side access policy via the Yandex API.
const selected = new URLSearchParams(location.search).get("auth_backend");
if (selected === "yandex") {
  sessionStorage.setItem("gorizont-auth-backend-preview", "yandex");
}
const yandexPreview = selected === "yandex" ||
  sessionStorage.getItem("gorizont-auth-backend-preview") === "yandex";

if (yandexPreview) {
  import("./site-access-guard-yandex.js").catch(error => {
    console.error("Yandex site access guard failed to load.", error);
  });
} else {
  import("./site-access-guard-supabase.js").catch(error => {
    console.error("Supabase site access guard failed to load.", error);
  });
}
