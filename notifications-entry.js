// Keep current Supabase behavior by default. Yandex UI is explicitly selected
// only on the migration preview URL (?auth_backend=yandex).
const useYandex = new URLSearchParams(window.location.search).get("auth_backend") === "yandex";
const modulePath = useYandex ? "./notifications-yandex.js" : "./notifications.js";
import(modulePath).catch(error => {
  console.error("Could not load " + (useYandex ? "Yandex" : "Supabase") + " module.", error);
});
