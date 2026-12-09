(() => {
  const canvas = document.querySelector('#bear-stage');
  const ctx = canvas.getContext('2d', {alpha:true});
  const statusText = document.querySelector('#status-text');
  const statusIndicator = document.querySelector('#status-indicator');
  const catchCountEl = document.querySelector('#catch-count');
  const hintPill = document.querySelector('#hint-pill');
  const pauseButton = document.querySelector('#pause-button');
  const jumpButton = document.querySelector('#jump-button');
  const catchButton = document.querySelector('#catch-button');
  const reducedMotion = window.matchMedia('(prefers-reduced-motion: reduce)');

  const state = {
    x: window.innerWidth * .70,
    y: window.innerHeight * .72,
    targetX: window.innerWidth * .76,
    targetY: window.innerHeight * .66,
    mode: 'idle',
    paused: reducedMotion.matches,
    caught: 0,
    pointer: null,
    lastNotice: 0,
    fleeUntil: 0,
    phase: 0,
    frame: 0,
    lastFrame: performance.now(),
    modeStarted: performance.now(),
    jumpStart: 0,
    catchStart: 0,
    lean: 0,
    facingRight: true
  };

  let frontImage = null;
  let walkRight = null;
  let walkLeft = null;
  let assetsReady = false;
  let lastStatus = '';
  let lastKind = '';
  let dpr = 1;
  let viewWidth = window.innerWidth;
  let viewHeight = window.innerHeight;

  function setStatus(message, kind = 'ready') {
    if (message === lastStatus && kind === lastKind) return;
    lastStatus = message;
    lastKind = kind;
    statusText.textContent = message;
    statusIndicator.classList.toggle('paused', kind === 'paused');
    statusIndicator.classList.toggle('error', kind === 'error');
  }

  function loadImage(src) {
    return new Promise((resolve, reject) => {
      const image = new Image();
      image.onload = () => resolve(image);
      image.onerror = () => reject(new Error('Не удалось загрузить ' + src));
      image.src = src;
    });
  }

  function removeMagentaBackground(image) {
    const layer = document.createElement('canvas');
    layer.width = image.naturalWidth;
    layer.height = image.naturalHeight;
    const layerCtx = layer.getContext('2d', {willReadFrequently:true});
    layerCtx.drawImage(image, 0, 0);
    const frame = layerCtx.getImageData(0, 0, layer.width, layer.height);
    const pixels = frame.data;

    for (let i = 0; i < pixels.length; i += 4) {
      const r = pixels[i];
      const g = pixels[i + 1];
      const b = pixels[i + 2];
      const magentaStrength = Math.min(r, b) - g;
      if (r > 145 && b > 145 && magentaStrength > 42) {
        const transparency = Math.max(0, Math.min(1, (magentaStrength - 24) / 118));
        pixels[i + 3] = Math.round(pixels[i + 3] * (1 - transparency));
        if (pixels[i + 3] < 12) pixels[i + 3] = 0;
      }
    }
    layerCtx.putImageData(frame, 0, 0);
    return layer;
  }

  async function loadAssets() {
    try {
      const [front, right, left] = await Promise.all([
        loadImage('./assets/bear.webp'),
        loadImage('./assets/bear-walk.webp'),
        loadImage('./assets/bear-walk-right.webp')
      ]);
      frontImage = front;
      walkRight = removeMagentaBackground(right);
      walkLeft = removeMagentaBackground(left);
      assetsReady = true;
      resize();
      if (!state.paused) {
        chooseTarget();
        setStatus('Медведь уже гуляет. Попробуй его поймать!');
      }
    } catch (error) {
      console.error(error);
      setStatus('Не удалось загрузить рисунки медведя', 'error');
    }
  }

  function characterSize() {
    const mobile = viewWidth <= 700;
    const width = mobile ? Math.min(170, Math.max(125, viewWidth * .34)) : Math.min(235, Math.max(185, viewWidth * .17));
    const height = frontImage ? width * frontImage.naturalHeight / frontImage.naturalWidth : width * 1.25;
    return {width, height};
  }

  function bounds() {
    const card = document.querySelector('.intro-card').getBoundingClientRect();
    const {width,height} = getDrawMetrics();
    if (viewWidth <= 700) {
      const minY = Math.min(Math.max(card.bottom + 126, viewHeight * .78), viewHeight - 40);
      return {
        minX: Math.max(width * .46, viewWidth * .18),
        maxX: Math.min(viewWidth - width * .46, viewWidth * .82),
        minY,
        maxY: Math.max(minY + 10, viewHeight - 28)
      };
    }
    return {
      minX: Math.max(card.right + width * .58 + 28, viewWidth * .32),
      maxX: viewWidth - width * .58 - 32,
      minY: Math.max(150, height * .64),
      maxY: viewHeight - 66
    };
  }

  function chooseTarget(escapePoint = null) {
    const b = bounds();
    let x = b.minX + Math.random() * Math.max(1, b.maxX - b.minX);
    let y = b.minY + Math.random() * Math.max(1, b.maxY - b.minY);
    if (escapePoint) {
      const dx = state.x - escapePoint.x;
      const dy = state.y - escapePoint.y;
      const length = Math.hypot(dx, dy) || 1;
      x = Math.max(b.minX, Math.min(b.maxX, state.x + dx / length * 260));
      y = Math.max(b.minY, Math.min(b.maxY, state.y + dy / length * 175 + (Math.random() - .5) * 55));
      if (Math.hypot(x - state.x, y - state.y) < 110) {
        x = state.x < (b.minX + b.maxX) / 2 ? b.maxX : b.minX;
      }
    }
    state.targetX = x;
    state.targetY = y;
    state.mode = 'run';
    state.modeStarted = performance.now();
    state.facingRight = x >= state.x;
  }

  function getDrawMetrics() {
    const {width} = characterSize();
    const height = frontImage ? width * frontImage.naturalHeight / frontImage.naturalWidth : width * 1.25;
    return {width,height};
  }

  function draw(now) {
    ctx.clearRect(0, 0, viewWidth, viewHeight);
    if (!assetsReady) return;

    const {width,height} = getDrawMetrics();
    const jumping = state.mode === 'jump';
    const caught = state.mode === 'caught';
    const looking = state.mode === 'look' || state.mode === 'idle' || state.paused || jumping || caught;
    let drawY = state.y + (jumping ? -Math.sin(Math.PI * Math.min(1,(now-state.jumpStart)/720)) * 42 : 0);
    let drawX = state.x;
    let scaleX = 1;
    let scaleY = 1;
    let rotation = state.lean * Math.PI / 180;

    if (caught) {
      const p = Math.min(1, (now-state.catchStart)/1050);
      rotation += Math.sin(p*Math.PI*2) * .10;
      scaleX = 1 + Math.sin(p*Math.PI)*.07;
      scaleY = 1 - Math.sin(p*Math.PI)*.07;
      drawY += Math.sin(p*Math.PI) * 8;
    }

    ctx.save();
    ctx.translate(drawX, drawY);
    ctx.rotate(rotation);
    ctx.scale(scaleX, scaleY);
    ctx.globalAlpha = state.mode === 'look' ? .98 : 1;

    ctx.save();
    ctx.fillStyle = 'rgba(63,80,61,.16)';
    ctx.filter = 'blur(8px)';
    ctx.beginPath();
    ctx.ellipse(0, 1, width * (jumping ? .28 : .34), Math.max(5,width*.035), 0, 0, Math.PI*2);
    ctx.fill();
    ctx.restore();

    if (looking) {
      ctx.drawImage(frontImage, -width/2, -height, width, height);
      if (state.pointer && state.mode !== 'caught') {
        const targetDx = state.pointer.x - state.x;
        const tilt = Math.max(-.035,Math.min(.035,targetDx/900));
        // A tiny head-on lean keeps the original front-facing illustration expressive without redrawing it.
        ctx.translate(0,-height*.55);
        ctx.rotate(tilt);
        ctx.translate(0,height*.55);
      }
    } else {
      const sheet = state.facingRight ? walkRight : walkLeft;
      const columns = 8;
      const frameWidth = sheet.width / columns;
      const frameHeight = sheet.height;
      const frameWidthOnScreen = width;
      const frameHeightOnScreen = width * frameHeight / frameWidth;
      const frame = Math.floor(state.phase * 11) % columns;
      ctx.drawImage(sheet, frame*frameWidth, 0, frameWidth, frameHeight, -frameWidthOnScreen/2, -frameHeightOnScreen, frameWidthOnScreen, frameHeightOnScreen);
    }

    ctx.restore();
  }

  function update(dt, now) {
    if (state.mode === 'caught') {
      if (now - state.catchStart > 1080) {
        state.mode = 'idle';
        state.modeStarted = now;
        hintPill.classList.remove('is-caught');
        setStatus('Медведь снова отправился гулять');
      }
      return;
    }

    if (state.mode === 'jump') {
      if (now - state.jumpStart > 740) {
        state.mode = 'idle';
        state.modeStarted = now;
        setStatus('Медведь продолжает прогулку');
      }
      return;
    }

    if (state.paused) return;

    if (state.mode !== 'look' && state.pointer && now - state.pointer.at < 280) {
      const {height} = getDrawMetrics();
      const distance = Math.hypot(state.pointer.x - state.x, state.pointer.y - (state.y-height*.55));
      if (distance < Math.max(165, viewWidth*.11) && now - state.lastNotice > 1300) {
        state.lastNotice = now;
        state.mode = 'look';
        state.modeStarted = now;
        state.lookUntil = now + 650;
        state.lookPoint = {...state.pointer};
        setStatus('Медведь заметил тебя и смотрит в твою сторону');
      }
    }

    if (state.mode === 'look') {
      if (now >= state.lookUntil) {
        chooseTarget(state.lookPoint || state.pointer || {x:state.x,y:state.y});
        state.fleeUntil = now + 1200;
        setStatus('Ой! Медведь испугался и убегает!');
      }
      return;
    }

    if (state.mode === 'idle') {
      if (now - state.modeStarted > 900 + Math.random()*600) chooseTarget();
      return;
    }

    const dx = state.targetX - state.x;
    const dy = state.targetY - state.y;
    const distance = Math.hypot(dx,dy);
    if (distance < 10) {
      state.mode = 'idle';
      state.modeStarted = now;
      setStatus('Медведь остановился передохнуть');
      return;
    }

    const fleeing = now < state.fleeUntil;
    const speed = fleeing ? 455 : 205;
    const step = Math.min(distance,speed*dt);
    state.x += dx/distance*step;
    state.y += dy/distance*step;
    state.facingRight = dx > 0;
    state.phase += dt;
    const tiltGoal = Math.max(-5,Math.min(5,dx/45));
    state.lean += (tiltGoal-state.lean)*Math.min(1,dt*4);
    if (fleeing) setStatus('Медведь пытается убежать!');
  }

  function resize() {
    viewWidth = window.innerWidth;
    viewHeight = window.innerHeight;
    dpr = Math.min(window.devicePixelRatio || 1, 2);
    canvas.width = Math.round(viewWidth*dpr);
    canvas.height = Math.round(viewHeight*dpr);
    canvas.style.width = viewWidth+'px';
    canvas.style.height = viewHeight+'px';
    ctx.setTransform(dpr,0,0,dpr,0,0);
    if (assetsReady) {
      const b = bounds();
      state.x = Math.max(b.minX,Math.min(b.maxX,state.x));
      state.y = Math.max(b.minY,Math.min(b.maxY,state.y));
      state.targetX = Math.max(b.minX,Math.min(b.maxX,state.targetX));
      state.targetY = Math.max(b.minY,Math.min(b.maxY,state.targetY));
    }
  }

  function catchBear() {
    if (state.mode === 'caught') return;
    state.mode = 'caught';
    state.catchStart = performance.now();
    state.caught += 1;
    catchCountEl.textContent = String(state.caught);
    hintPill.classList.add('is-caught');
    setStatus('Поймал! Медведь удивлён 😊');
  }

  function showJump() {
    if (state.paused || state.mode === 'caught') return;
    state.mode = 'jump';
    state.jumpStart = performance.now();
    setStatus('Медведь подпрыгивает!');
  }

  function hitBear(x,y) {
    const {width,height} = getDrawMetrics();
    const hitWidth = width*.70;
    return x >= state.x-hitWidth/2 && x <= state.x+hitWidth/2 && y <= state.y && y >= state.y-height;
  }

  function frame(now) {
    const dt = Math.min((now-state.lastFrame)/1000,.04);
    state.lastFrame = now;
    update(dt,now);
    draw(now);
    requestAnimationFrame(frame);
  }

  document.addEventListener('pointermove',event => {
    state.pointer = {x:event.clientX,y:event.clientY,at:performance.now()};
  },{passive:true});

  document.addEventListener('pointerdown',event => {
    if (assetsReady && hitBear(event.clientX,event.clientY)) catchBear();
  },{passive:true});

  pauseButton.addEventListener('click',() => {
    state.paused = !state.paused;
    pauseButton.textContent = state.paused ? 'Продолжить' : 'Пауза';
    if (state.paused) {
      state.mode = 'idle';
      setStatus('Прогулка на паузе','paused');
    } else {
      chooseTarget();
      setStatus('Медведь снова гуляет');
    }
  });

  jumpButton.addEventListener('click',showJump);
  catchButton.addEventListener('click',catchBear);

  reducedMotion.addEventListener('change',event => {
    state.paused = event.matches;
    pauseButton.textContent = state.paused ? 'Продолжить' : 'Пауза';
    if (state.paused) {
      state.mode = 'idle';
      setStatus('Включено уменьшение движения — прогулка остановлена','paused');
    } else {
      chooseTarget();
      setStatus('Медведь снова гуляет');
    }
  });

  window.addEventListener('resize',resize,{passive:true});
  resize();
  loadAssets();
  requestAnimationFrame(frame);
})();