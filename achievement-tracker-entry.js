// Keep the legacy tracker unchanged outside the Yandex preview.
if ((new URLSearchParams(location.search).get("auth_backend") === "yandex" || sessionStorage.getItem("gorizont-auth-backend-preview") === "yandex")) {
  import("./achievement-tracker-yandex.js").catch(error => console.error("Yandex achievement tracker failed to load.", error));
} else {
  const script = document.createElement("script");
  script.src = "./achievement-tracker.js?v=20261125-achievements-fixed";
  script.defer = true;
  document.head.append(script);
}
