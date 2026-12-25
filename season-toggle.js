import { createClient } from "https://esm.sh/@supabase/supabase-js@2";

(() => {
  const URL = "https://jrvukdqqrmfjbtskrayy.supabase.co";
  const KEY = "sb_publishable_AAHg7Xgeq_KRm6PdropyMg_V6op0enJ";
  const supabase = createClient(URL, KEY, { auth: { persistSession: false, autoRefreshToken: false } });

  // Explicit summer -> winter pairs. Both desktop and mobile artwork use the same map.
  const winterAssets = {
    "assets/hero-cover.webp":"assets/winter/hero-cover-winter.webp",
    "assets/hero-characters.webp":"assets/winter/hero-characters-winter.webp",
    "assets/hero-grass.webp":"assets/winter/hero-grass-winter.webp",
    "assets/mobile-hero.webp":"assets/winter/mobile-hero-winter.webp",
    "assets/camp-scene/forest-background.webp":"assets/winter/forest-background-winter.webp",
    "assets/camp-scene/campfire-base.webp":"assets/winter/campfire-base-winter.webp",
    "assets/camp-scene/kids-camp.webp":"assets/winter/kids-camp-winter.webp",
    "assets/camp-scene/camp-props.webp":"assets/winter/camp-props-winter.webp",
    "assets/camp-scene/forest-foreground.webp":"assets/winter/forest-foreground-winter.webp",
    "assets/camp-scene/mobile-camp.webp":"assets/winter/mobile-camp-winter.webp",
    "assets/camp-fire-mobile.webp":"assets/winter/camp-fire-mobile-winter.webp",
    "assets/map/map.webp":"assets/winter/map-winter.webp",
    "assets/map/mobile-stationary.webp":"assets/winter/mobile-stationary-winter.webp",
    "assets/map/mobile-tent.webp":"assets/winter/mobile-tent-winter.webp",
    "assets/counselors/bg.webp":"assets/winter/photo_background-winter.webp",
    "assets/counselors/anya.webp":"assets/winter/anya-winter.webp",
    "assets/counselors/matvey.webp":"assets/winter/matvey-winter.webp",
    "assets/counselors/polina.webp":"assets/winter/polina-winter.webp",
    "assets/counselors/sonya.webp":"assets/winter/sonya-winter.webp",
    "assets/counselors/foreground.webp":"assets/winter/foreground-winter.webp",
    "assets/day-scenes/01-morning.webp":"assets/winter/01-morning-winter.webp",
    "assets/day-scenes/02-workshops.webp":"assets/winter/02-workshops-winter.webp",
    "assets/day-scenes/03-sports.webp":"assets/winter/03-sports-winter.webp",
    "assets/day-scenes/04-friends.webp":"assets/winter/04-friends-winter.webp",
    "assets/day-scenes/05-preparation.webp":"assets/winter/05-preparation-winter.webp",
    "assets/day-scenes/06-evening.webp":"assets/winter/06-evening-winter.webp",
    "assets/day-scenes/07-night.webp":"assets/winter/07-night-winter.webp",
    "assets/schedule-08-morning-mobile-375x812.webp":"assets/winter/schedule-08-morning-mobile-375x812-winter.webp",
    "assets/schedule-1030-workshops-mobile-375x812.webp":"assets/winter/schedule-1030-workshops-mobile-375x812-winter.webp",
    "assets/schedule-15-sports-mobile-375x812.webp":"assets/winter/schedule-15-sports-mobile-375x812-winter.webp",
    "assets/schedule-17-friends-mobile-375x812.webp":"assets/winter/schedule-17-friends-mobile-375x812-winter.webp",
    "assets/schedule-18-preparation-mobile-375x812.webp":"assets/winter/schedule-18-preparation-mobile-375x812-winter.webp",
    "assets/schedule-20-evening-mobile-375x812.webp":"assets/winter/schedule-20-evening-mobile-375x812-winter.webp",
    "assets/schedule-2130-rest-mobile-375x812.webp":"assets/winter/schedule-2130-rest-mobile-375x812-winter.webp",
    "assets/games-mobile-bg.webp":"assets/winter/games-mobile-bg-winter.webp",
    "assets/games/games-background.webp":"assets/winter/games-background-winter.webp",
    "assets/games/games-board.webp":"assets/winter/games-board-winter.webp",
    "assets/games/games-foreground.webp":"assets/winter/games-foreground-winter.webp"
  };
  const winterToSummer = Object.fromEntries(Object.entries(winterAssets).map(([summer,winter]) => [winter,summer]));
  const preferenceKey = "gorizont-season-preference";
  let globalSeason = "winter";
  let currentSeason = "winter";

  function assetKeyFromSrc(src) {
    let path = src || "";
    try { path = new URL(path, document.baseURI).pathname; } catch (_) {}
    for (const asset of Object.keys(winterAssets)) if (path === "/" + asset || path.endsWith("/" + asset)) return asset;
    for (const [winter,summer] of Object.entries(winterToSummer)) if (path === "/" + winter || path.endsWith("/" + winter)) return summer;
    return null;
  }

  function applyImageSeason(img) {
    const src = img.getAttribute("src") || "";
    const foundKey = assetKeyFromSrc(src);
    if (foundKey) img.dataset.seasonAssetKey = foundKey;
    const key = img.dataset.seasonAssetKey;
    if (!key || !winterAssets[key]) return;
    const target = currentSeason === "winter" ? winterAssets[key] : key;
    const targetUrl = new URL(target, document.baseURI).href;
    if (img.src !== targetUrl) img.src = targetUrl;
  }

  function applySeasonAssets() {
    document.querySelectorAll("img").forEach(applyImageSeason);
  }

  function renderSeasonControl() {
    const button = document.getElementById("seasonPreference");
    if (!button) return;
    button.textContent = currentSeason === "winter" ? "❄ Зимнее оформление" : "☀ Летнее оформление";
    button.setAttribute("aria-label", "Сейчас выбрано " + (currentSeason === "winter" ? "зимнее" : "летнее") + " оформление. Нажми, чтобы переключить.");
    button.setAttribute("aria-pressed", currentSeason === "winter" ? "true" : "false");
  }

  function applySeason(season) {
    currentSeason = season === "winter" ? "winter" : "summer";
    document.documentElement.dataset.season = currentSeason;
    applySeasonAssets();
    renderSeasonControl();
    window.dispatchEvent(new CustomEvent("gorizont:season-change", {detail:{season:currentSeason}}));
  }

  function chooseSeason(season) {
    try { localStorage.setItem(preferenceKey, season); } catch (_) {}
    applySeason(season);
  }

  async function loadSeason() {
    const { data, error } = await supabase
      .from("site_appearance_settings")
      .select("season")
      .eq("id", true)
      .single();
    if (error) throw error;
    globalSeason = data.season === "winter" ? "winter" : "summer";
    let saved = null;
    try { saved = localStorage.getItem(preferenceKey); } catch (_) {}
    applySeason(saved === "winter" || saved === "summer" ? saved : globalSeason);
  }

  function init() {
    const control = document.getElementById("seasonPreference");
    if (control) control.addEventListener("click", () => chooseSeason(currentSeason === "winter" ? "summer" : "winter"));

    // Dynamic schedule/game images are also updated when their src changes later.
    const observer = new MutationObserver(records => {
      for (const record of records) {
        if (record.type === "attributes" && record.target instanceof HTMLImageElement) applyImageSeason(record.target);
        for (const node of record.addedNodes || []) {
          if (node instanceof HTMLImageElement) applyImageSeason(node);
          else if (node.querySelectorAll) node.querySelectorAll("img").forEach(applyImageSeason);
        }
      }
    });
    observer.observe(document.documentElement, {subtree:true, childList:true, attributes:true, attributeFilter:["src"]});

    // CSS artwork that is not an <img>.
    const css = document.createElement("style");
    css.id = "gorizont-season-backgrounds";
    css.textContent = `
      html[data-season="winter"] .camp-flame-sprite{background-image:url("assets/winter/fire-sprite-winter.webp") !important}
      html[data-season="winter"] #legends .legends-board{background-image:url("assets/winter/board-bg-winter.webp") !important}
      html[data-season="summer"] .camp-flame-sprite{background-image:url("assets/camp-scene/fire-sprite.webp") !important}
      html[data-season="summer"] #legends .legends-board{background-image:url("assets/legends/board-bg.webp") !important}
      @media(max-width:760px){
        html[data-season="winter"] #legends .legends-board{background-image:url("assets/winter/legends-mobile-bg-winter.webp") !important}
        html[data-season="summer"] #legends .legends-board{background-image:url("assets/legends-mobile-bg.webp") !important}
      }
    `;
    document.head.appendChild(css);

    applySeason(globalSeason);
    void loadSeason().catch(error => {
      console.error("Не удалось загрузить общее оформление сайта:", error);
      applySeason(globalSeason);
    });

    supabase.channel("site-appearance-live")
      .on("postgres_changes", {event:"UPDATE",schema:"public",table:"site_appearance_settings",filter:"id=eq.true"}, payload => {
        globalSeason = payload.new.season === "winter" ? "winter" : "summer";
        let saved = null;
        try { saved = localStorage.getItem(preferenceKey); } catch (_) {}
        if (saved !== "winter" && saved !== "summer") applySeason(globalSeason);
      })
      .subscribe();

    const refresh = () => {
      if (document.hidden) return;
      void loadSeason().catch(error => console.warn("Не удалось обновить оформление:", error));
    };
    document.addEventListener("visibilitychange", refresh);
    window.addEventListener("pageshow", refresh);
    window.setInterval(refresh, 60000);
  }

  if (document.readyState === "loading") document.addEventListener("DOMContentLoaded", init, {once:true});
  else init();
})();
