(() => {
  const KEY="gorizont-season";
  const winterAssets={
    "assets/hero-cover.webp":"assets/winter/hero-cover-winter.webp",
    "assets/hero-characters.webp":"assets/winter/hero-characters-winter.webp",
    "assets/hero-grass.webp":"assets/winter/hero-grass-winter.webp",
    "assets/camp-scene/forest-background.webp":"assets/winter/forest-background-winter.webp",
    "assets/camp-scene/campfire-base.webp":"assets/winter/campfire-base-winter.webp",
    "assets/camp-scene/kids-camp.webp":"assets/winter/kids-camp-winter.webp",
    "assets/camp-scene/camp-props.webp":"assets/winter/camp-props-winter.webp",
    "assets/camp-scene/forest-foreground.webp":"assets/winter/forest-foreground-winter.webp"
  };
  function setSeason(season){
    const winter=season==="winter";
    document.documentElement.dataset.season=winter?"winter":"summer";
    document.querySelectorAll("#scene img.layer,#campScene img.camp-layer").forEach(img=>{
      const src=img.getAttribute("src")||"";
      if(winterAssets[src]){img.dataset.summerSrc=src;img.src=winter?winterAssets[src]:src;}
      else if(img.dataset.summerSrc){img.src=img.dataset.summerSrc;}
    });
    const button=document.getElementById("seasonToggle");
    if(button){button.textContent=winter?"☀ Летнее оформление":"❄ Зимнее оформление";button.setAttribute("aria-pressed",String(winter));}
    try{localStorage.setItem(KEY,winter?"winter":"summer");}catch(_){}
    window.dispatchEvent(new Event("gorizont:season-change"));
  }
  function init(){
    const button=document.getElementById("seasonToggle");if(!button)return;
    let saved="summer";try{saved=localStorage.getItem(KEY)||"summer";}catch(_){}
    setSeason(saved);
    button.addEventListener("click",()=>setSeason(document.documentElement.dataset.season==="winter"?"summer":"winter"));
  }
  if(document.readyState==="loading")document.addEventListener("DOMContentLoaded",init,{once:true});else init();
})();