import { api } from "./api-client.js";

const WINTER_ASSETS = {
  "01-morning.webp": "01-morning-winter.webp",
  "02-workshops.webp": "02-workshops-winter.webp",
  "03-sports.webp": "03-sports-winter.webp",
  "04-friends.webp": "04-friends-winter.webp",
  "05-preparation.webp": "05-preparation-winter.webp",
  "06-evening.webp": "06-evening-winter.webp",
  "07-night.webp": "07-night-winter.webp",
  "anya.webp": "anya-winter.webp",
  "bg.webp": "bg-winter.webp",
  "board-bg.webp": "board-bg-winter.webp",
  "camp-fire-mobile.webp": "camp-fire-mobile-winter.webp",
  "camp-props.webp": "camp-props-winter.webp",
  "camp-tent-background.webp": "camp-tent-background-winter.webp",
  "campfire-base.webp": "campfire-base-winter.webp",
  "dressup-bg-mobile.webp": "dressup-bg-mobile-winter.webp",
  "fire-sprite.webp": "fire-sprite-winter.webp",
  "fire.webp": "fire-winter.webp",
  "foreground.webp": "foreground-winter.webp",
  "forest-background.webp": "forest-background-winter.webp",
  "forest-foreground.webp": "forest-foreground-winter.webp",
  "game-background.webp": "game-background-winter.webp",
  "games-background.webp": "games-background-winter.webp",
  "games-board.webp": "games-board-winter.webp",
  "games-foreground.webp": "games-foreground-winter.webp",
  "games-mobile-bg.webp": "games-mobile-bg-winter.webp",
  "hero-characters.webp": "hero-characters-winter.webp",
  "hero-cover.webp": "hero-cover-winter.webp",
  "hero-grass.webp": "hero-grass-winter.webp",
  "kids-camp.webp": "kids-camp-winter.webp",
  "legends-mobile-bg.webp": "legends-mobile-bg-winter.webp",
  "map.webp": "map-winter.webp",
  "matvey.webp": "matvey-winter.webp",
  "mobile-camp.webp": "mobile-camp-winter.webp",
  "mobile-hero.webp": "mobile-hero-winter.webp",
  "mobile-stationary.webp": "mobile-stationary-winter.webp",
  "mobile-tent.webp": "mobile-tent-winter.webp",
  "photo_background.webp": "photo_background-winter.webp",
  "polina.webp": "polina-winter.webp",
  "schedule-08-morning-mobile-375x812.webp": "schedule-08-morning-mobile-375x812-winter.webp",
  "schedule-1030-workshops-mobile-375x812.webp": "schedule-1030-workshops-mobile-375x812-winter.webp",
  "schedule-15-sports-mobile-375x812.webp": "schedule-15-sports-mobile-375x812-winter.webp",
  "schedule-17-friends-mobile-375x812.webp": "schedule-17-friends-mobile-375x812-winter.webp",
  "schedule-18-preparation-mobile-375x812.webp": "schedule-18-preparation-mobile-375x812-winter.webp",
  "schedule-20-evening-mobile-375x812.webp": "schedule-20-evening-mobile-375x812-winter.webp",
  "schedule-2130-rest-mobile-375x812.webp": "schedule-2130-rest-mobile-375x812-winter.webp",
  "sonya.webp": "sonya-winter.webp",
  "table-bg.webp": "table-bg-winter.webp"
};

function winterUrl(value) {
  if (typeof value !== "string" || !value || value.startsWith("data:") || value.startsWith("blob:")) return value;
  return value.replace(/((?:\\.\\/|\\/)?assets\\/)(?:[^"'\\s)]*\\/)?([^/]+\\.(?:webp|png|jpe?g|svg|gif))(?:([?#][^"'\\s)]*))?/gi, (match, prefix, file, suffix = "") => {
    const winterFile = WINTER_ASSETS[file];
    if (!winterFile) return match;
    return prefix + "winter/" + winterFile + suffix;
  });
}

function rewriteElement(element) {
  if (!(element instanceof Element)) return;
  for (const attr of ["src", "href", "poster", "data-src", "data-background", "data-bg", "srcset"]) {
    const value = element.getAttribute(attr);
    if (!value) continue;
    const next = attr === "srcset"
      ? value.split(",").map(part => {
          const bits = part.trim().split(/\\s+/, 2);
          return winterUrl(bits[0]) + (bits[1] ? " " + bits[1] : "");
        }).join(", ")
      : winterUrl(value);
    if (next !== value) element.setAttribute(attr, next);
  }
  const style = element.getAttribute("style");
  if (style) {
    const next = style.replace(/url\\((['"]?)(.*?)\\1\\)/gi, (all, quote, url) => "url(" + quote + winterUrl(url) + quote + ")");
    if (next !== style) element.setAttribute("style", next);
  }
}

function rewriteCss() {
  for (const sheet of Array.from(document.styleSheets)) {
    try {
      for (const rule of Array.from(sheet.cssRules || [])) {
        if (rule.style) {
          for (const property of Array.from(rule.style)) {
            const value = rule.style.getPropertyValue(property);
            const next = value.replace(/url\\((['"]?)(.*?)\\1\\)/gi, (all, quote, url) => "url(" + quote + winterUrl(url) + quote + ")");
            if (next !== value) rule.style.setProperty(property, next, rule.style.getPropertyPriority(property));
          }
        }
      }
    } catch (_) { /* Cross-origin stylesheets are intentionally skipped. */ }
  }
  for (const styleTag of document.querySelectorAll("style")) {
    const value = styleTag.textContent || "";
    const next = value.replace(/url\\((['"]?)(.*?)\\1\\)/gi, (all, quote, url) => "url(" + quote + winterUrl(url) + quote + ")");
    if (next !== value) styleTag.textContent = next;
  }
}

async function applySeason() {
  try {
    const result = await api.siteAppearance();
    const season = ["normal", "winter", "summer"].includes(result?.season) ? result.season : "normal";
    document.documentElement.dataset.season = season;
    if (season === "winter") {
      document.querySelectorAll("*").forEach(rewriteElement);
      rewriteCss();
      const observer = new MutationObserver(records => {
        for (const record of records) {
          if (record.type === "attributes") rewriteElement(record.target);
          for (const node of record.addedNodes || []) {
            if (node.nodeType === Node.ELEMENT_NODE) {
              rewriteElement(node);
              node.querySelectorAll?.("*").forEach(rewriteElement);
            }
          }
        }
      });
      observer.observe(document.documentElement, { subtree: true, childList: true, attributes: true, attributeFilter: ["src","href","poster","data-src","data-background","data-bg","srcset","style"] });
      rewriteCss();
      window.addEventListener("load", rewriteCss, { once: true });
    }
    if (season === "winter") await import("./winter-snow.js");
    document.dispatchEvent(new CustomEvent("gorizont:season-changed", { detail: { season } }));
  } catch (error) {
    console.warn("Не удалось загрузить сезонное оформление:", error);
    document.documentElement.dataset.season = "normal";
  }
}

if (document.readyState === "loading") document.addEventListener("DOMContentLoaded", applySeason, { once: true });
else applySeason();
