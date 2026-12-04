(function(){
  if(document.getElementById('horizonSoundPlayer')) return;

  // Resolve assets relative to this script, so playback works both on a custom domain
  // and on GitHub Pages project paths such as /gorizont-site/.
  const scriptUrl = document.currentScript && document.currentScript.src ? document.currentScript.src : location.href;
  const assetUrl = file => new URL('./assets/' + file, scriptUrl).href;
  const tracks = [
    {id:'night', name:'Ночной лес', desc:'Mysterious and Relaxing Nighttime Forest Soundscape', src:assetUrl('desifreemusic-mysterious-and-relaxing-nighttime-forest-soundscape-377061.mp3')},
    {id:'mist', name:'Лесной туман', desc:'Forest Mist Ambience', src:assetUrl('desifreemusic-forest-mist-ambience-dreamy-nature-pad-music-477513.mp3')},
    {id:'whispers', name:'Шёпот леса', desc:'Forest Whispers', src:assetUrl('natureseye-forest-whispers-16466.mp3')}
  ];
  const store = {
    get(k,d){try{return localStorage.getItem('horizon-audio-'+k)??d}catch{return d}},
    set(k,v){try{localStorage.setItem('horizon-audio-'+k,v)}catch{}}
  };
  let index = Math.max(0, tracks.findIndex(t=>t.id===store.get('track','night')));
  let playing = false;
  let expanded = store.get('expanded','0') === '1';
  let cricketsOn = store.get('crickets','1') === '1';
  let volume = Math.min(1,Math.max(0,Number(store.get('volume','0.42')) || 0.42));
  let autoplayPending = true;
  let manualPause = false;
  let startPromise = null;

  const music = new Audio();
  music.preload = 'auto';
  music.loop = true;
  music.src = tracks[index].src;

  // Separate, very quiet ambience layer; it is only active while music plays.
  const crickets = new Audio('https://sfxmint.com/dl/ambience-forest-51.mp3');
  crickets.preload = 'none';
  crickets.loop = true;
  crickets.volume = 0.035;

  const style = document.createElement('style');
  style.textContent = `
    #horizonSoundPlayer{position:fixed;z-index:1200;left:22px;bottom:20px;width:min(390px,calc(100vw - 28px));font-family:inherit;color:#294c3e}
    #horizonSoundPlayer *{box-sizing:border-box}
    #hspShell{border:1px solid rgba(255,255,255,.78);border-radius:18px;background:rgba(255,255,255,.3);box-shadow:0 8px 28px rgba(32,55,47,.13),inset 0 1px 0 rgba(255,255,255,.58);backdrop-filter:blur(18px) saturate(145%);-webkit-backdrop-filter:blur(18px) saturate(145%);overflow:hidden}
    #hspBar{height:48px;display:flex;align-items:center;gap:10px;padding:5px 9px 5px 14px;cursor:pointer}
    #hspNow{min-width:0;flex:1;font-size:12px;font-weight:750;white-space:nowrap;overflow:hidden;text-overflow:ellipsis}
    #hspPlay,#hspExpand,#hspPrev,#hspNext{flex:0 0 34px;width:34px;height:34px;border:1px solid rgba(255,255,255,.8);border-radius:50%;background:rgba(255,255,255,.48);color:#315b49;font-size:15px;cursor:pointer;display:grid;place-items:center}
    #hspPlay{background:rgba(255,255,255,.68);color:#bd6b35}
    #hspDetails{display:grid;grid-template-rows:0fr;opacity:0;transition:grid-template-rows .38s cubic-bezier(.2,.75,.25,1),opacity .25s ease}
    #hspShell.is-open #hspDetails{grid-template-rows:1fr;opacity:1}
    #hspDetailsInner{overflow:hidden;min-height:0}
    #hspContent{padding:0 14px 13px;border-top:1px solid rgba(255,255,255,.48)}
    #hspTrack{font-size:13px;font-weight:850;margin:11px 0 2px}
    #hspDesc{font-size:10px;color:#68776c}
    #hspControls{display:flex;align-items:center;gap:8px;margin-top:10px}
    #hspControls input{min-width:0;flex:1;accent-color:#bd6b35}
    #hspCrickets{display:flex;align-items:center;gap:7px;margin-top:9px;font-size:11px}
    #hspCrickets input{accent-color:#bd6b35}
    #hspStatus{font-size:10px;color:#788477;margin-top:6px;min-height:12px}
    @media(max-width:600px){#horizonSoundPlayer{left:12px;bottom:calc(12px + env(safe-area-inset-bottom));width:min(360px,calc(100vw - 24px))}#hspBar{height:46px}}
    @media(prefers-reduced-motion:reduce){#hspDetails{transition:none}}
  `;
  document.head.appendChild(style);

  const root = document.createElement('div');
  root.id = 'horizonSoundPlayer';
  root.innerHTML = `
    <section id="hspShell" aria-label="Музыкальный плеер">
      <div id="hspBar">
        <div id="hspNow"></div>
        <button id="hspPlay" type="button" aria-label="Воспроизвести">▶</button>
        <button id="hspExpand" type="button" aria-label="Развернуть плеер">⌃</button>
      </div>
      <div id="hspDetails"><div id="hspDetailsInner"><div id="hspContent">
        <div id="hspTrack"></div><div id="hspDesc"></div>
        <div id="hspControls">
          <button id="hspPrev" type="button" aria-label="Предыдущая мелодия">‹</button>
          <button id="hspNext" type="button" aria-label="Следующая мелодия">›</button>
          <input id="hspVolume" type="range" min="0" max="1" step=".01" aria-label="Громкость музыки">
        </div>
        <label id="hspCrickets"><input id="hspCricketsCheck" type="checkbox"> Тихие сверчки</label>
        <div id="hspStatus" aria-live="polite"></div>
      </div></div></div>
    </section>`;
  document.body.appendChild(root);

  const shell = root.querySelector('#hspShell');
  const playButton = root.querySelector('#hspPlay');
  const expandButton = root.querySelector('#hspExpand');
  const status = root.querySelector('#hspStatus');

  function applyVolume(){
    music.volume = volume;
    crickets.volume = 0.035;
  }
  function stopCrickets(){
    crickets.pause();
    try{crickets.currentTime=0}catch{}
  }
  function syncCrickets(){
    if(playing && cricketsOn){
      crickets.play().catch(()=>{});
    }else stopCrickets();
  }
  function render(){
    shell.classList.toggle('is-open',expanded);
    expandButton.textContent = expanded ? '⌄' : '⌃';
    expandButton.setAttribute('aria-label',expanded?'Свернуть плеер':'Развернуть плеер');
    root.querySelector('#hspNow').textContent = tracks[index].name;
    root.querySelector('#hspTrack').textContent = tracks[index].name;
    root.querySelector('#hspDesc').textContent = tracks[index].desc;
    playButton.textContent = playing ? 'Ⅱ' : '▶';
    playButton.setAttribute('aria-label',playing?'Пауза':'Воспроизвести');
    root.querySelector('#hspVolume').value = String(volume);
    root.querySelector('#hspCricketsCheck').checked = cricketsOn;
    store.set('expanded',expanded?'1':'0');
  }
  async function start(){
    if(startPromise) return startPromise;
    manualPause = false;
    startPromise = (async()=>{
      try{
        await music.play();
        if(!music.paused){
          playing = true;
          autoplayPending = false;
          status.textContent = '';
          syncCrickets();
        }
      }catch(error){
        playing = false;
        autoplayPending = true;
        stopCrickets();
        status.textContent = 'Нажми на ▶, чтобы разрешить воспроизведение в браузере.';
      }finally{
        startPromise = null;
        render();
      }
    })();
    return startPromise;
  }
  function pause(){
    manualPause = true;
    autoplayPending = false;
    music.pause();
    playing = false;
    stopCrickets();
    render();
  }
  function setTrack(next){
    const wasPlaying = playing;
    index = (next + tracks.length) % tracks.length;
    store.set('track',tracks[index].id);
    music.src = tracks[index].src;
    music.load();
    render();
    if(wasPlaying || autoplayPending) start();
  }

  playButton.addEventListener('click',e=>{e.stopPropagation();playing?pause():start()});
  expandButton.addEventListener('click',e=>{e.stopPropagation();expanded=!expanded;render()});
  root.querySelector('#hspBar').addEventListener('click',e=>{
    if(e.target.closest('button')) return;
    expanded=!expanded;render();
  });
  root.querySelector('#hspPrev').addEventListener('click',()=>setTrack(index-1));
  root.querySelector('#hspNext').addEventListener('click',()=>setTrack(index+1));
  root.querySelector('#hspVolume').addEventListener('input',e=>{
    volume=Number(e.target.value);store.set('volume',String(volume));applyVolume();
  });
  root.querySelector('#hspCricketsCheck').addEventListener('change',e=>{
    cricketsOn=e.target.checked;store.set('crickets',cricketsOn?'1':'0');syncCrickets();
  });
  music.addEventListener('error',()=>{
    playing=false;stopCrickets();
    const code = music.error ? music.error.code : 'неизвестно';
    status.textContent='Не удалось загрузить файл музыки (ошибка '+code+'). Проверь путь к файлу или подключение.';
    render();
  });
  music.addEventListener('play',()=>{playing=true;autoplayPending=false;syncCrickets();render()});
  music.addEventListener('pause',()=>{
    playing=false;
    stopCrickets();
    if(!manualPause) autoplayPending=true;
    render();
  });

  // Attempt immediately. If the browser blocks autoplay, retry on the first
  // genuine user interaction without requiring a dedicated player-button click.
  const retryAutoplay = ()=>{
    if(!autoplayPending || playing || manualPause) return;
    start();
  };
  // Keep listening: the first interaction may happen before the browser interrupts autoplay.
  document.addEventListener('pointerdown',retryAutoplay,{capture:true,passive:true});
  document.addEventListener('keydown',retryAutoplay,{capture:true});
  applyVolume();
  render();
  start();
})();