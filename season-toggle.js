import { createClient } from "https://esm.sh/@supabase/supabase-js@2";

(() => {
  const URL = "https://jrvukdqqrmfjbtskrayy.supabase.co";
  const KEY = "sb_publishable_AAHg7Xgeq_KRm6PdropyMg_V6op0enJ";
  const supabase = createClient(URL, KEY, { auth: { persistSession: false, autoRefreshToken: false } });

  // The mobile layout uses separate artwork files. Include both desktop and
  // mobile variants so the global season setting applies to every viewport.
  const winterAssets = {
    "assets/hero-cover.webp":"assets/winter/hero-cover-winter.webp",
    "assets/hero-characters.webp":"assets/winter/hero-characters-winter.webp",
    "assets/hero-grass.webp":"assets/winter/hero-grass-winter.webp",
    "assets/camp-scene/forest-background.webp":"assets/winter/forest-background-winter.webp",
    "assets/camp-scene/campfire-base.webp":"assets/winter/campfire-base-winter.webp",
    "assets/camp-scene/kids-camp.webp":"assets/winter/kids-camp-winter.webp",
    "assets/camp-scene/camp-props.webp":"assets/winter/camp-props-winter.webp",
    "assets/camp-scene/forest-foreground.webp":"assets/winter/forest-foreground-winter.webp",
    "assets/mobile-hero.webp":"assets/winter/mobile-hero-winter.webp",
    "assets/camp-scene/mobile-camp.webp":"assets/winter/mobile-camp-winter.webp",
    "assets/camp-fire-mobile.webp":"assets/winter/camp-fire-mobile-winter.webp",
    "assets/games-mobile-bg.webp":"assets/winter/games-mobile-bg-winter.webp",
    "assets/dressup-bg-mobile.webp":"assets/winter/dressup-bg-mobile-winter.webp",
    "assets/legends-mobile-bg.webp":"assets/winter/legends-mobile-bg-winter.webp",
    "assets/map/mobile-stationary.webp":"assets/winter/mobile-stationary-winter.webp",
    "assets/map/mobile-tent.webp":"assets/winter/mobile-tent-winter.webp",
    "assets/schedule-08-morning-mobile-375x812.webp":"assets/winter/schedule-08-morning-mobile-375x812-winter.webp",
    "assets/schedule-1030-workshops-mobile-375x812.webp":"assets/winter/schedule-1030-workshops-mobile-375x812-winter.webp",
    "assets/schedule-15-sports-mobile-375x812.webp":"assets/winter/schedule-15-sports-mobile-375x812-winter.webp",
    "assets/schedule-17-friends-mobile-375x812.webp":"assets/winter/schedule-17-friends-mobile-375x812-winter.webp",
    "assets/schedule-18-preparation-mobile-375x812.webp":"assets/winter/schedule-18-preparation-mobile-375x812-winter.webp",
    "assets/schedule-20-evening-mobile-375x812.webp":"assets/winter/schedule-20-evening-mobile-375x812-winter.webp",
    "assets/schedule-2130-rest-mobile-375x812.webp":"assets/winter/schedule-2130-rest-mobile-375x812-winter.webp"
  };
  const winterToSummer = Object.fromEntries(Object.entries(winterAssets).map(([summer,winter]) => [winter,summer]));
  let currentSeason = "summer";

  function pathMatches(path, asset) {
    return path === asset || path.endsWith("/" + asset);
  }

  function assetKeyFromSrc(src) {
    let path = src || "";
    try { path = new URL(path, document.baseURI).pathname; } catch (_) {}
    for (const asset of Object.keys(winterAssets)) if (pathMatches(path, asset)) return asset;
    for (const [winter,summer] of Object.entries(winterToSummer)) if (pathMatches(path, winter)) return summer;
    return null;
  }

  function applyImageSeason(img) {
    const src = img.getAttribute("src") || "";
    const foundKey = assetKeyFromSrc(src);
    if (foundKey) img.dataset.seasonAssetKey = foundKey;
    const key = img.dataset.seasonAssetKey;
    if (!key || !winterAssets[key]) return;
    const targetPath = currentSeason === "winter" ? winterAssets[key] : key;
    const targetUrl = new URL(targetPath, document.baseURI).href;
    if (img.src !== targetUrl) img.src = targetUrl;
  }

  function applySeason(season) {
    currentSeason = season === "winter" ? "winter" : "summer";
    document.documentElement.dataset.season = currentSeason;
    document.querySelectorAll("img").forEach(applyImageSeason);
    window.dispatchEvent(new Event("gorizont:season-change"));
  }

  async function loadSeason() {
    const { data, error } = await supabase
      .from("site_appearance_settings")
      .select("season")
      .eq("id", true)
      .single();
    if (error) throw error;
    applySeason(data.season);
  }

  async function init() {
    try {
      await loadSeason();
    } catch (error) {
      console.error("Не удалось загрузить общее оформление сайта:", error);
      applySeason("summer");
    }

    // Also handle images inserted or changed by mobile-specific page scripts.
    const observer = new MutationObserver(records => {
      for (const record of records) {
        if (record.type === "attributes" && record.target instanceof HTMLImageElement) {
          applyImageSeason(record.target);
        }
        for (const node of record.addedNodes || []) {
          if (node instanceof HTMLImageElement) applyImageSeason(node);
          else if (node.querySelectorAll) node.querySelectorAll("img").forEach(applyImageSeason);
        }
      }
    });
    observer.observe(document.documentElement, { subtree:true, childList:true, attributes:true, attributeFilter:["src"] });

    supabase
      .channel("site-appearance-live")
      .on("postgres_changes", {
        event: "UPDATE",
        schema: "public",
        table: "site_appearance_settings",
        filter: "id=eq.true"
      }, payload => applySeason(payload.new.season))
      .subscribe(status => {
        if (status === "SUBSCRIBED") void loadSeason().catch(error => console.warn("Не удалось синхронизировать оформление:", error));
      });

    // Mobile browsers can suspend Realtime while the page is backgrounded.
    // Refresh immediately on return and poll more frequently while visible.
    const refresh = () => { if (!document.hidden) void loadSeason().catch(error => console.warn("Не удалось обновить оформление:", error)); };
    document.addEventListener("visibilitychange", refresh);
    window.addEventListener("pageshow", refresh);
    window.addEventListener("focus", refresh);
    window.setInterval(refresh, 12000);
  }

  if (document.readyState === "loading") document.addEventListener("DOMContentLoaded", init, { once: true });
  else void init();
})();