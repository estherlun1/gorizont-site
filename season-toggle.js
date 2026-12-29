(() => {
  "use strict";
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
  const reverseAssets = Object.fromEntries(Object.entries(winterAssets).map(([summer,winter])=>[winter,summer]));
  const preferenceKey = "gorizont-season-preference";
  let season = "winter";
  const toPath = value => { try { const pathname = new URL(value, document.baseURI).pathname; return pathname.startsWith("/") ? pathname.slice(1) : pathname; } catch (_) { return value; } };
  function getBaseAsset(value) {
    let path = toPath(value);
    while (path.endsWith("/")) path = path.slice(0, -1);
    // GitHub Pages project sites add a repository prefix, e.g.
    // /gorizont-site/assets/hero-cover.webp. Match by the asset suffix.
    for (const asset of Object.keys(winterAssets)) {
      if (path === asset || path.endsWith("/" + asset)) return asset;
    }
    for (const winter of Object.keys(reverseAssets)) {
      if (path === winter || path.endsWith("/" + winter)) return reverseAssets[winter];
    }
    return null;
  }
  function rewriteUrl(value) {
    return String(value).replace(/url\((['"]?)([^)'"]+)\1\)/g,(whole,q,url)=>{
      const base=getBaseAsset(url);
      if(!base) return whole;
      const target=season==="winter"?winterAssets[base]:base;
      return "url("+q+new URL(target,document.baseURI).href+q+")";
    });
  }
  function applyImg(img) {
    const current=img.getAttribute("src")||"";
    const detectedBase=getBaseAsset(current); const base=detectedBase||img.dataset.seasonBase;
    if(!base) return;
    img.dataset.seasonBase=base;
    const target=season==="winter"?winterAssets[base]:base;
    const url=new URL(target,document.baseURI).href;
    if(img.src!==url) img.src=url;
  }
  function applySpecialBackgrounds() {
    const desktopAsset = season === "winter" ? "assets/winter/board-bg-winter.webp" : "assets/legends/board-bg.webp";
    const mobileAsset = season === "winter" ? "assets/winter/legends-mobile-bg-winter.webp" : "assets/legends-mobile-bg.webp";
    const fireAsset = season === "winter" ? "assets/winter/fire-sprite-winter.webp" : "assets/camp-scene/fire-sprite.webp";
    let style = document.getElementById("gorizont-season-special-backgrounds");
    if (!style) { style = document.createElement("style"); style.id = "gorizont-season-special-backgrounds"; document.head.appendChild(style); }
    const desktopUrl = new URL(desktopAsset, document.baseURI).href;
    const mobileUrl = new URL(mobileAsset, document.baseURI).href;
    const fireUrl = new URL(fireAsset, document.baseURI).href;
    style.textContent = '#legends .legends-board { background-image: url("' + desktopUrl + '") !important; } ' +
      '@media (max-width: 700px), (min-width: 700px) and (max-width: 1400px) and (orientation: portrait) { #legends .legends-board { background-image: url("' + mobileUrl + '") !important; } } ' +
      '.camp-flame-sprite { background-image: url("' + fireUrl + '") !important; }';
  }
  function applyAll() {
    document.querySelectorAll("img").forEach(applyImg);
    document.querySelectorAll("[style]").forEach(el=>{
      const before=el.getAttribute("style")||"";
      const after=rewriteUrl(before);
      if(before!==after) el.setAttribute("style",after);
    });
    const visitRules = rules => {
      for (const rule of Array.from(rules || [])) {
        if (rule.style) {
          for (const prop of Array.from(rule.style)) {
            const value = rule.style.getPropertyValue(prop);
            if (value.toLowerCase().includes("url(")) {
              const changed = rewriteUrl(value);
              if (changed !== value) rule.style.setProperty(prop, changed, rule.style.getPropertyPriority(prop));
            }
          }
        }
        // Recurse into @media, @supports and other nested rule lists.
        if (rule.cssRules) {
          try { visitRules(rule.cssRules); } catch (_) {}
        }
      }
    };
    for (const sheet of Array.from(document.styleSheets)) {
      try { visitRules(sheet.cssRules); } catch (_) {
        // A browser may prevent access to a cross-origin stylesheet.
      }
    }
    applySpecialBackgrounds();
  }
  function renderButton(){
    const button=document.getElementById("seasonPreference");
    if(!button)return;
    button.textContent=season==="winter"?"❄ Зимнее оформление":"☀ Летнее оформление";
    button.setAttribute("aria-pressed",String(season==="winter"));
  }
  function setSeason(next,save=true){
    season=next==="summer"?"summer":"winter";
    document.documentElement.dataset.season=season;
    if(save){try{localStorage.setItem(preferenceKey,season);}catch(_){}}
    applyAll();renderButton();
    window.dispatchEvent(new CustomEvent("gorizont:season-change",{detail:{season}}));
  }
  function init(){
    let saved=null;try{saved=localStorage.getItem(preferenceKey);}catch(_){}
    setSeason(saved==="summer"?"summer":"winter",false);
    const button=document.getElementById("seasonPreference");
    if(button)button.addEventListener("click",()=>setSeason(season==="winter"?"summer":"winter"));
    const observer=new MutationObserver(records=>{
      let refresh=false;
      for(const record of records){
        if(record.type==="attributes"){
          if(record.target instanceof HTMLImageElement)applyImg(record.target);
          else refresh=true;
        }else{
          for(const node of record.addedNodes||[]){
            if(node instanceof HTMLImageElement)applyImg(node);
            else if(node.querySelectorAll)node.querySelectorAll("img").forEach(applyImg);
          }
        }
      }
      if(refresh)applyAll();
    });
    observer.observe(document.documentElement,{subtree:true,childList:true,attributes:true,attributeFilter:["src","style"]});
    window.addEventListener("pageshow",applyAll);
    applyAll();
  }
  if(document.readyState==="loading")document.addEventListener("DOMContentLoaded",init,{once:true});else init();
})();