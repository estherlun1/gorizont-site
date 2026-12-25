(function(){
  if(document.getElementById('horizonSoundPlayer')) return;

  // Resolve assets relative to this script, so playback works both on a custom domain
  // and on GitHub Pages project paths such as /gorizont-site/.
  const scriptUrl = document.currentScript && document.currentScript.src ? document.currentScript.src : location.href;
  const assetUrl = file => new URL('./assets/' + file, scriptUrl).href;
  const tracks = [
    {id:'horizont', name:'Гимн лагеря «Горизонт»', desc:'Официальный гимн лагеря', src:assetUrl('horizont.mp3')},
    {id:'night', name:'Ночной лес', desc:'Mysterious and Relaxing Nighttime Forest Soundscape', src:assetUrl('desifreemusic-mysterious-and-relaxing-nighttime-forest-soundscape-377061.mp3')},
    {id:'mist', name:'Лесной туман', desc:'Forest Mist Ambience', src:assetUrl('desifreemusic-forest-mist-ambience-dreamy-nature-pad-music-477513.mp3')},
    {id:'whispers', name:'Шёпот леса', desc:'Forest Whispers', src:assetUrl('natureseye-forest-whispers-16466.mp3')}
  ];
  const store = {
    get(k,d){try{return localStorage.getItem('horizon-audio-'+k)??d}catch{return d}},
    set(k,v){try{localStorage.setItem('horizon-audio-'+k,v)}catch{}}
  };
  let index = Math.max(0, tracks.findIndex(t=>t.id===store.get('track','horizont')));
  let playing = false;
  let expanded = store.get('expanded','0') === '1';
  let volume = Math.min(1,Math.max(0,Number(store.get('volume','0.42')) || 0.42));
  let autoplayPending = true;
  let manualPause = false;
  let startPromise = null;

  const music = new Audio();
  music.preload = 'metadata';
  music.loop = true;
  music.src = tracks[index].src;


  const style = document.createElement('style');
  style.textContent = `
    #horizonSoundPlayer{position:fixed;z-index:1200;left:0;top:50%;bottom:auto;width:44px;font-family:inherit;color:#294c3e;transform:translateY(-50%);transition:left .28s ease,top .28s ease,bottom .28s ease,width .28s ease,transform .28s ease}#horizonSoundPlayer.is-open{left:16px;top:auto;bottom:18px;width:min(360px,calc(100vw - 28px));transform:none}
    #horizonSoundPlayer *{box-sizing:border-box}
    #hspShell{border:1px solid rgba(255,255,255,.78);border-radius:0 16px 16px 0;background:rgba(255,255,255,.42);box-shadow:0 5px 20px rgba(32,55,47,.16),inset 0 1px 0 rgba(255,255,255,.58);backdrop-filter:blur(18px) saturate(145%);-webkit-backdrop-filter:blur(18px) saturate(145%);overflow:hidden}#horizonSoundPlayer.is-open #hspShell{border-radius:18px}
    #hspBar{height:112px;display:flex;flex-direction:column;align-items:center;justify-content:center;gap:9px;padding:9px 4px;cursor:pointer}#horizonSoundPlayer.is-open #hspBar{height:48px;flex-direction:row;justify-content:flex-start;gap:10px;padding:5px 9px 5px 14px}#horizonSoundPlayer:not(.is-open) #hspNow{display:none}
    #hspNow{min-width:0;flex:1;font-size:12px;font-weight:750;white-space:nowrap;overflow:hidden;text-overflow:ellipsis}
    #hspPlay,#hspExpand,#hspPrev,#hspNext{flex:0 0 34px;width:34px;height:34px;border:1px solid rgba(255,255,255,.8);border-radius:50%;background:rgba(255,255,255,.48);color:#315b49;font-size:15px;cursor:pointer;display:grid;place-items:center}
    #hspPlay{background:rgba(255,255,255,.68);color:#bd6b35}
    #hspDetails{display:grid;grid-template-rows:0fr;opacity:0;transition:grid-template-rows .38s cubic-bezier(.2,.75,.25,1),opacity .25s ease}
    #hspShell.is-open #hspDetails{grid-template-rows:1fr;opacity:1}
    #hspDetailsInner{overflow:hidden;min-height:0}
    #hspContent{padding:0 14px 13px;border-top:1px solid rgba(255,255,255,.48)}
    #hspTrack{font-size:13px;font-weight:850;margin:11px 0 2px}
    #hspDesc{font-size:10px;color:#68776c}
    #hspControls{display:flex;align-items:center;gap:8px;margin-top:12px}
    #hspTrackSelect{min-width:0;flex:1;padding:8px 10px;border:1px solid rgba(255,255,255,.8);border-radius:10px;background:rgba(255,255,255,.7);color:#315b49;font:600 11px Inter,sans-serif}
    #hspVolumeRow{display:flex;align-items:center;gap:9px;margin-top:12px;font-size:12px;color:#315b49}#hspVolumeLabel{white-space:nowrap;font-weight:650}#hspVolumeIcon{width:16px;height:16px;flex:0 0 16px;opacity:.82}
    #hspVolumeRow input{min-width:0;flex:1;accent-color:#bd6b35;cursor:pointer}
    #hspVolumeValue{width:34px;text-align:right;font-size:11px;font-variant-numeric:tabular-nums}
    #hspStatus{font-size:10px;color:#788477;margin-top:6px;min-height:12px}
    @media(max-width:600px){#horizonSoundPlayer.is-open{left:10px;bottom:calc(12px + env(safe-area-inset-bottom));width:min(340px,calc(100vw - 20px))}}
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
          <select id="hspTrackSelect" aria-label="Выбрать музыку"></select>
          <button id="hspPrev" type="button" aria-label="Предыдущая мелодия">‹</button>
          <button id="hspNext" type="button" aria-label="Следующая мелодия">›</button>
        </div>
        <label id="hspVolumeRow"><svg id="hspVolumeIcon" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M11 5 6 9H3v6h3l5 4V5Z"/><path d="M15.5 8.5a5 5 0 0 1 0 7"/><path d="M19 5a10 10 0 0 1 0 14"/></svg><span id="hspVolumeLabel">Громкость музыки</span><input id="hspVolume" type="range" min="0" max="1" step=".01" aria-label="Громкость музыки" title="Регулировка громкости музыки"><span id="hspVolumeValue"></span></label>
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
  }
  function render(){
    shell.classList.toggle('is-open',expanded);root.classList.toggle('is-open',expanded);
    expandButton.textContent = expanded ? '⌄' : '⌃';
    expandButton.setAttribute('aria-label',expanded?'Свернуть плеер':'Развернуть плеер');
    root.querySelector('#hspNow').textContent = tracks[index].name;
    root.querySelector('#hspTrack').textContent = tracks[index].name;
    root.querySelector('#hspDesc').textContent = tracks[index].desc;
    root.querySelector('#hspTrackSelect').value = tracks[index].id;
    playButton.textContent = playing ? 'Ⅱ' : '▶';
    playButton.setAttribute('aria-label',playing?'Пауза':'Воспроизвести');
    root.querySelector('#hspVolume').value = String(volume);
    root.querySelector('#hspVolumeValue').textContent = Math.round(volume*100)+'%';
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
        }
      }catch(error){
        playing = false;
        autoplayPending = true;
        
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
  const trackSelect = root.querySelector('#hspTrackSelect');
  tracks.forEach(track=>{
    const option=document.createElement('option');
    option.value=track.id;option.textContent=track.name;trackSelect.append(option);
  });
  trackSelect.addEventListener('change',()=>{
    const next=tracks.findIndex(track=>track.id===trackSelect.value);
    if(next>=0)setTrack(next);
  });
  root.querySelector('#hspPrev').addEventListener('click',()=>setTrack(index-1));
  root.querySelector('#hspNext').addEventListener('click',()=>setTrack(index+1));
  root.querySelector('#hspVolume').addEventListener('input',e=>{
    volume=Number(e.target.value);store.set('volume',String(volume));applyVolume();
  });
  music.addEventListener('error',()=>{
    playing=false;
    const code = music.error ? music.error.code : 'неизвестно';
    console.error('Ошибка загрузки аудио:',music.currentSrc,music.error);
    status.textContent='Не удалось загрузить «'+tracks[index].name+'» (код '+code+'). Проверь подключение и доступность файла.';
    render();
  });
  music.addEventListener('play',()=>{playing=true;autoplayPending=false;render()});
  music.addEventListener('pause',()=>{
    playing=false;
    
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