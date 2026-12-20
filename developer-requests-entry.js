// Keep current Supabase behavior by default. Yandex UI is explicitly selected
// only on the migration preview URL (?auth_backend=yandex).
const useYandex = (new URLSearchParams(location.search).get("auth_backend") === "yandex" || sessionStorage.getItem("gorizont-auth-backend-preview") === "yandex");
const modulePath = useYandex ? "./developer-requests-yandex.js" : "./developer-requests.js";
import(modulePath).catch(error => {
  console.error("Could not load " + (useYandex ? "Yandex" : "Supabase") + " module.", error);
});
