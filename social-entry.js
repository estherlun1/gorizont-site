// The original Supabase account UI remains the default. The Yandex profile,
// friend and achievement panel is loaded only in the explicit migration preview.
if ((new URLSearchParams(location.search).get("auth_backend") === "yandex" || sessionStorage.getItem("gorizont-auth-backend-preview") === "yandex")) {
  import("./social-yandex.js").catch(error => console.error("Yandex social UI failed to load.", error));
}
