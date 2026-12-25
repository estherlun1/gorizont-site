import { createClient } from "https://esm.sh/@supabase/supabase-js@2";

(() => {
  const URL = "https://jrvukdqqrmfjbtskrayy.supabase.co";
  const KEY = "sb_publishable_AAHg7Xgeq_KRm6PdropyMg_V6op0enJ";
  const supabase = createClient(URL, KEY, { auth: { persistSession: false, autoRefreshToken: false } });
  const winterAssets = {
    "assets/hero-cover.webp":"assets/winter/hero-cover-winter.webp",
    "assets/hero-characters.webp":"assets/winter/hero-characters-winter.webp",
    "assets/hero-grass.webp":"assets/winter/hero-grass-winter.webp",
    "assets/camp-scene/forest-background.webp":"assets/winter/forest-background-winter.webp",
    "assets/camp-scene/campfire-base.webp":"assets/winter/campfire-base-winter.webp",
    "assets/camp-scene/kids-camp.webp":"assets/winter/kids-camp-winter.webp",
    "assets/camp-scene/camp-props.webp":"assets/winter/camp-props-winter.webp",
    "assets/camp-scene/forest-foreground.webp":"assets/winter/forest-foreground-winter.webp"
  };

  function applySeason(season) {
    const winter = season === "winter";
    document.documentElement.dataset.season = winter ? "winter" : "summer";
    document.querySelectorAll("#scene img.layer,#campScene img.camp-layer").forEach(img => {
      if (!img.dataset.seasonOriginalSrc) {
        const current = img.getAttribute("src") || "";
        if (winterAssets[current]) img.dataset.seasonOriginalSrc = current;
        else if (img.dataset.summerSrc) img.dataset.seasonOriginalSrc = img.dataset.summerSrc;
      }
      const original = img.dataset.seasonOriginalSrc;
      if (original && winterAssets[original]) img.src = winter ? winterAssets[original] : original;
    });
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

    supabase
      .channel("site-appearance-live")
      .on("postgres_changes", {
        event: "UPDATE",
        schema: "public",
        table: "site_appearance_settings",
        filter: "id=eq.true"
      }, payload => applySeason(payload.new.season))
      .subscribe();

    // Keep visitors in sync even if a Realtime connection is temporarily interrupted.
    window.setInterval(() => { void loadSeason().catch(error => console.warn("Не удалось обновить оформление:", error)); }, 60000);
  }

  if (document.readyState === "loading") document.addEventListener("DOMContentLoaded", init, { once: true });
  else void init();
})();
