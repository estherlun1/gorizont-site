import { api } from "./api-client.js";

(async () => {
  try {
    const result = await api.siteAppearance();
    const season = ["normal", "winter", "summer"].includes(result?.season) ? result.season : "normal";
    document.documentElement.dataset.season = season;
    document.dispatchEvent(new CustomEvent("gorizont:season-changed", { detail: { season } }));
  } catch (error) {
    console.warn("Не удалось загрузить сезонное оформление:", error);
    document.documentElement.dataset.season = "normal";
  }
})();
