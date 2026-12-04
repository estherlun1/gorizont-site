(function(){
  if(document.getElementById('horizonSoundPlayer')) return;
  const tracks=[
    {id:'forest',name:'Утро в лесу',desc:'Пение птиц среди деревьев',src:'https://sfxmint.com/dl/ambience-forest-55.mp3',credit:'CC0 1.0'},
    {id:'evening',name:'Вечерний лес',desc:'Тихие голоса птиц на закате',src:'https://sfxmint.com/dl/ambience-forest-54.mp3',credit:'CC0 1.0'},
    {id:'night',name:'Ночной лес',desc:'Ветер и сверчки',src:'https://sfxmint.com/dl/ambience-forest-51.mp3',credit:'CC0 1.0'}
  ];
  const store={get(k,d){try{return localStorage.getItem('horizon-audio-'+k)??d}catch{return d}},set(k,v){try{localStorage.setItem('horizon-audio-'+k,v)}catch{}}};
  let index=Math.max(0,tracks.findIndex(t=>t.id===store.get('track','forest')));
  let playing=false,expanded=store.get('expanded','0')==='1',cricketsOn=store.get('crickets','1')==='1';
  const music=new Audio(); music.preload='none'; music.loop=true;
  const crickets=new Audio('https://sfxmint.com/dl/ambience-forest-51.mp3'); crickets.preload='none'; crickets.loop=true;
  let volume=Math.min(1,Math.max(0,Number(store.get('volume','0.55'))||0.55));
  function applyVolume(){music.volume=volume;crickets.volume=0.07;}
  function stopCrickets(){crickets.pause();crickets.currentTime=0;}
  function syncCrickets(){if(playing&&cricketsOn&&tracks[index].id!=='night'){crickets.play().catch(()=>{});}else stopCrickets();}
  function setTrack(i,autoplay){index=(i+tracks.length)%tracks.length;store.set('track',tracks[index].id);music.src=tracks[index].src;music.load();render();if(autoplay)start();}
  async function start(){try{await music.play();playing=true;syncCrickets();render();}catch(e){playing=false;render();}}
  function pause(){music.pause();playing=false;stopCrickets();render();}
  music.addEventListener('ended',()=>{if(playing)start()});
  music.addEventListener('error',()=>{playing=false;render();status.textContent='Не удалось загрузить звук. Попробуй позже.'});
  const style=document.createElement('style');style.textContent=`
  #horizonSoundPlayer{position:fixed;z-index:1200;left:50%;bottom:18px;transform:translateX(-50%);font-family:inherit;color:#294c3e;max-width:calc(100vw - 24px)}
  #horizonSoundPlayer *{box-sizing:border-box}
  #hspPanel{width:min(360px,calc(100vw - 24px));background:rgba(255,255,255,.28);border:1px solid rgba(255,255,255,.72);border-radius:22px;box-shadow:0 10px 32px rgba(32,55,47,.13),inset 0 1px 0 rgba(255,255,255,.55);padding:13px 15px;backdrop-filter:blur(18px) saturate(145%);-webkit-backdrop-filter:blur(18px) saturate(145%)}
  #hspTop{display:flex;align-items:center;gap:10px}
  #hspTitle{font-weight:900;font-size:14px;flex:1}
  #hspToggle,#hspPlay,#hspPrev,#hspNext{border:1px solid rgba(255,255,255,.68);border-radius:50%;width:36px;height:36px;background:rgba(255,255,255,.42);color:#315b49;font-size:17px;cursor:pointer;backdrop-filter:blur(8px)}
  #hspToggle{background:rgba(255,255,255,.3);color:#315b49}
  #hspTrack{font-weight:800;font-size:14px;margin:10px 0 2px}
  #hspDesc{font-size:11px;color:#788071}
  #hspControls{display:flex;align-items:center;gap:9px;margin-top:10px}
  #hspControls input{min-width:0;flex:1;accent-color:#315b49}
  #hspCrickets{display:flex;align-items:center;gap:7px;margin-top:10px;font-size:12px}
  #hspCrickets input{accent-color:#315b49}
  #hspStatus{font-size:10px;color:#858777;margin-top:7px;min-height:12px}
  #hspMini{border:1px solid rgba(255,255,255,.75);border-radius:24px;background:rgba(255,255,255,.3);color:#315b49;padding:10px 15px;box-shadow:0 6px 22px rgba(35,59,45,.12);backdrop-filter:blur(18px) saturate(145%);-webkit-backdrop-filter:blur(18px) saturate(145%);font-weight:800;cursor:pointer}
  @media(max-width:600px){#horizonSoundPlayer{left:50%;bottom:calc(12px + env(safe-area-inset-bottom));transform:translateX(-50%)}#hspPanel{width:min(340px,calc(100vw - 24px))}}
  `;document.head.appendChild(style);
  const root=document.createElement('div');root.id='horizonSoundPlayer';document.body.appendChild(root);
  let status;
  function render(){
    root.innerHTML=expanded?`<section id="hspPanel" aria-label="Музыкальный плеер">
      <div id="hspTop"><div id="hspTitle">♫ Звуки ГОРИЗОНТА</div><button id="hspToggle" aria-label="Свернуть плеер">−</button></div>
      <div id="hspTrack">${tracks[index].name}</div><div id="hspDesc">${tracks[index].desc}</div>
      <div id="hspControls"><button id="hspPrev" aria-label="Предыдущий звук">‹</button><button id="hspPlay" aria-label="${playing?'Пауза':'Воспроизвести'}">${playing?'Ⅱ':'▶'}</button><button id="hspNext" aria-label="Следующий звук">›</button><input id="hspVolume" type="range" min="0" max="1" step=".01" value="${volume}" aria-label="Громкость"></div>
      <label id="hspCrickets"><input id="hspCricketsCheck" type="checkbox" ${cricketsOn?'checked':''}> Тихие сверчки на фоне</label>
      <div id="hspStatus">Звук включается только по нажатию. Лицензия звуков: CC0 1.0.</div>
    </section>`:`<button id="hspMini">♫ Звуки лагеря ${playing?'Ⅱ':'▶'}</button>`;
    status=root.querySelector('#hspStatus');
    const toggle=root.querySelector('#hspToggle')||root.querySelector('#hspMini');
    toggle.addEventListener('click',()=>{expanded=!expanded;store.set('expanded',expanded?'1':'0');render()});
    if(!expanded)return;
    root.querySelector('#hspPlay').addEventListener('click',()=>playing?pause():start());
    root.querySelector('#hspPrev').addEventListener('click',()=>setTrack(index-1,playing));
    root.querySelector('#hspNext').addEventListener('click',()=>setTrack(index+1,playing));
    root.querySelector('#hspVolume').addEventListener('input',e=>{volume=Number(e.target.value);store.set('volume',String(volume));applyVolume()});
    root.querySelector('#hspCricketsCheck').addEventListener('change',e=>{cricketsOn=e.target.checked;store.set('crickets',cricketsOn?'1':'0');syncCrickets()});
  }
  applyVolume();music.src=tracks[index].src;render();
})();