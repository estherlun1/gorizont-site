(() => {
  const bearWrap = document.querySelector('#bear-wrap');
  const bearHead = document.querySelector('#bear-head');
  const bearEyes = document.querySelector('#bear-eyes');
  const statusText = document.querySelector('#status-text');
  const statusIndicator = document.querySelector('#status-indicator');
  const catchCountEl = document.querySelector('#catch-count');
  const hintPill = document.querySelector('#hint-pill');
  const pauseButton = document.querySelector('#pause-button');
  const jumpButton = document.querySelector('#jump-button');
  const catchButton = document.querySelector('#catch-button');
  const reducedMotion = window.matchMedia('(prefers-reduced-motion: reduce)');

  const state = {
    x: window.innerWidth * 0.68,
    y: window.innerHeight * 0.72,
    targetX: window.innerWidth * 0.74,
    targetY: window.innerHeight * 0.68,
    mode: 'run',
    paused: reducedMotion.matches,
    caught: 0,
    pointer: null,
    lastFlee: 0,
    fleeUntil: 0,
    started: performance.now(),
    phase: 0,
    jumpStart: 0,
    catchStart: 0,
    tilt: 0
  };

  let lastStatus = '';
  let lastKind = '';
  let lastFrame = performance.now();

  function setStatus(message, kind = 'ready') {
    if (message === lastStatus && kind === lastKind) return;
    lastStatus = message;
    lastKind = kind;
    statusText.textContent = message;
    statusIndicator.classList.toggle('paused', kind === 'paused');
    statusIndicator.classList.toggle('error', kind === 'error');
  }

  function bounds() {
    const w = window.innerWidth;
    const h = window.innerHeight;
    const card = document.querySelector('.intro-card').getBoundingClientRect();
    const mobile = w <= 700;
    const half = bearWrap.getBoundingClientRect().width * 0.52;
    if (mobile) {
      const minY = Math.min(Math.max(card.bottom + 156, h * 0.80), h - 36);
      return {
        minX: Math.max(70, w * 0.23),
        maxX: Math.min(w - 70, w * 0.77),
        minY,
        maxY: Math.max(minY + 12, h - 30)
      };
    }
    return {
      minX: Math.max(card.right + half + 32, w * 0.31),
      maxX: w - Math.max(half + 35, 110),
      minY: 165,
      maxY: h - 80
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
      y = Math.max(b.minY, Math.min(b.maxY, state.y + dy / length * 180 + (Math.random() - .5) * 70));
      if (Math.hypot(x - state.x, y - state.y) < 120) {
        x = state.x < (b.minX + b.maxX) / 2 ? b.maxX : b.minX;
      }
    }
    state.targetX = x;
    state.targetY = y;
    state.mode = 'run';
    bearWrap.classList.remove('idle', 'caught', 'jumping');
    bearWrap.classList.add('running');
  }

  function facePointer(point) {
    const rect = bearWrap.getBoundingClientRect();
    const headX = rect.left + rect.width * .5;
    const headY = rect.top + rect.height * .25;
    const dx = point.x - headX;
    const dy = point.y - headY;
    const eyeX = Math.max(-4.2, Math.min(4.2, dx / 110));
    const eyeY = Math.max(-3.2, Math.min(3.2, dy / 125));
    bearEyes.setAttribute('transform', 'translate(' + eyeX.toFixed(2) + ' ' + eyeY.toFixed(2) + ')');
    const angle = Math.max(-4.5, Math.min(4.5, dx / 55));
    bearHead.setAttribute('transform', 'rotate(' + angle.toFixed(2) + ' 150 100)');
  }

  function catchBear() {
    if (state.mode === 'caught') return;
    state.mode = 'caught';
    state.catchStart = performance.now();
    state.caught += 1;
    catchCountEl.textContent = String(state.caught);
    bearWrap.classList.remove('running', 'idle', 'jumping');
    bearWrap.classList.add('caught');
    hintPill.classList.add('is-caught');
    setStatus('Поймал! Медведь удивлён 😊');
  }

  function showJump() {
    if (state.paused || state.mode === 'caught') return;
    state.mode = 'jump';
    state.jumpStart = performance.now();
    bearWrap.classList.remove('running', 'idle', 'caught');
    bearWrap.classList.add('jumping');
    setStatus('Медведь подпрыгивает!');
  }

  function update(dt, now) {
    if (state.mode === 'caught') {
      if (now - state.catchStart > 1080) {
        bearWrap.classList.remove('caught');
        hintPill.classList.remove('is-caught');
        setStatus('Медведь снова отправился гулять');
        chooseTarget();
      }
      return;
    }

    if (state.mode === 'jump') {
      if (now - state.jumpStart > 740) {
        bearWrap.classList.remove('jumping');
        chooseTarget();
        setStatus('Медведь продолжает прогулку');
      }
      return;
    }

    if (state.paused) return;

    if (state.pointer && now - state.pointer.at < 260) {
      const dx = state.pointer.x - state.x;
      const dy = state.pointer.y - state.y - 85;
      if (Math.hypot(dx, dy) < 128 && now - state.lastFlee > 900) {
        state.lastFlee = now;
        state.fleeUntil = now + 1300;
        chooseTarget(state.pointer);
        setStatus('Ой! Медведь заметил тебя и убегает!');
        hintPill.classList.remove('is-caught');
      }
    }

    if (state.mode === 'idle') {
      if (now - state.started > 900 + Math.random() * 700) {
        chooseTarget();
        state.started = now;
      }
    } else {
      const dx = state.targetX - state.x;
      const dy = state.targetY - state.y;
      const distance = Math.hypot(dx, dy);
      if (distance < 12) {
        state.mode = 'idle';
        state.started = now;
        bearWrap.classList.remove('running');
        bearWrap.classList.add('idle');
        setStatus('Медведь остановился передохнуть');
      } else {
        const fleeing = now < state.fleeUntil;
        const speed = fleeing ? 470 : 225;
        const step = Math.min(distance, speed * dt);
        state.x += dx / distance * step;
        state.y += dy / distance * step;
        state.tilt += (Math.max(-7, Math.min(7, dx / 35)) - state.tilt) * Math.min(1, dt * 5);
        if (fleeing) setStatus('Медведь пытается убежать!');
      }
    }

    bearWrap.style.transform = 'translate3d(' + state.x.toFixed(1) + 'px,' + state.y.toFixed(1) + 'px,0) translate(-50%,-100%) rotate(' + state.tilt.toFixed(2) + 'deg)';
    if (state.pointer) facePointer(state.pointer);
  }

  function resize() {
    const b = bounds();
    state.x = Math.max(b.minX, Math.min(b.maxX, state.x));
    state.y = Math.max(b.minY, Math.min(b.maxY, state.y));
    state.targetX = Math.max(b.minX, Math.min(b.maxX, state.targetX));
    state.targetY = Math.max(b.minY, Math.min(b.maxY, state.targetY));
    bearWrap.style.transform = 'translate3d(' + state.x.toFixed(1) + 'px,' + state.y.toFixed(1) + 'px,0) translate(-50%,-100%)';
  }

  function frame(now) {
    requestAnimationFrame(frame);
    const dt = Math.min((now - lastFrame) / 1000, .04);
    lastFrame = now;
    update(dt, now);
  }

  document.addEventListener('pointermove', event => {
    state.pointer = {x:event.clientX, y:event.clientY, at:performance.now()};
    facePointer(state.pointer);
  }, {passive:true});

  bearWrap.addEventListener('pointerdown', event => {
    event.preventDefault();
    catchBear();
  });

  pauseButton.addEventListener('click', () => {
    state.paused = !state.paused;
    pauseButton.textContent = state.paused ? 'Продолжить' : 'Пауза';
    if (state.paused) {
      bearWrap.classList.remove('running', 'idle');
      bearWrap.classList.add('idle');
      setStatus('Прогулка на паузе', 'paused');
    } else {
      chooseTarget();
      setStatus('Медведь снова гуляет');
    }
  });

  jumpButton.addEventListener('click', showJump);
  catchButton.addEventListener('click', catchBear);

  reducedMotion.addEventListener('change', event => {
    state.paused = event.matches;
    pauseButton.textContent = state.paused ? 'Продолжить' : 'Пауза';
    if (state.paused) {
      bearWrap.classList.remove('running');
      bearWrap.classList.add('idle');
      setStatus('Включено уменьшение движения — прогулка остановлена', 'paused');
    } else {
      chooseTarget();
      setStatus('Медведь снова гуляет');
    }
  });

  window.addEventListener('resize', resize, {passive:true});
  resize();
  if (state.paused) {
    pauseButton.textContent = 'Продолжить';
    setStatus('Включено уменьшение движения — прогулка остановлена', 'paused');
  } else {
    chooseTarget();
    setStatus('Медведь уже гуляет. Попробуй его поймать!');
  }
  requestAnimationFrame(frame);
})();