// Only the explicit preview sends game rewards and hints to Yandex.
if ((new URLSearchParams(location.search).get("auth_backend") === "yandex" || sessionStorage.getItem("gorizont-auth-backend-preview") === "yandex")) {
  import("./game-rewards-yandex.js").catch(error => console.error("Yandex game rewards failed to load.", error));
}
