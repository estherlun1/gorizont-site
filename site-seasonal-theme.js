import { api } from "./api-client.js";

(async () => {
  try {
    const link = document.createElement("link");
    link.rel = "stylesheet";
    link.href = new URL("./seasonal-theme.css", import.meta.url).toString();
    if (!document.querySelector('link[data-gorizont-seasonal-theme]')) {
      link.dataset.gorizontSeasonalTheme = "true";
      document.head.append(link);
    }
    const result = await api.siteAppearance();
    const season = ["normal", "winter", "summer"].includes(result?.season) ? result.season : "normal";
    document.documentElement.dataset.season = season;
    if (season === "winter") await import("./winter-snow.js");
    document.dispatchEvent(new CustomEvent("gorizont:season-changed", { detail: { season } }));
  } catch (error) {
    console.warn("Не удалось загрузить сезонное оформление:", error);
    document.documentElement.dataset.season = "normal";
  }
})();
