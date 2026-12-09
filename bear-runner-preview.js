import * as THREE from 'three';

const canvas = document.querySelector('#bear-stage');
const statusText = document.querySelector('#status-text');
const statusIndicator = document.querySelector('#status-indicator');
const catchCountEl = document.querySelector('#catch-count');
const hintPill = document.querySelector('#hint-pill');
const pauseButton = document.querySelector('#pause-button');
const jumpButton = document.querySelector('#jump-button');
const catchButton = document.querySelector('#catch-button');
const fallback = document.querySelector('#fallback-message');
const reducedMotion = window.matchMedia('(prefers-reduced-motion: reduce)');

let renderer;
try {
  renderer = new THREE.WebGLRenderer({
    canvas,
    alpha: true,
    antialias: true,
    powerPreference: 'low-power',
    premultipliedAlpha: true
  });
} catch (error) {
  console.error('WebGL renderer could not be created:', error);
  fallback.hidden = false;
  statusText.textContent = 'WebGL недоступен';
  statusIndicator.classList.add('error');
  throw error;
}

renderer.setPixelRatio(Math.min(window.devicePixelRatio || 1, 1.6));
renderer.outputColorSpace = THREE.SRGBColorSpace;
renderer.toneMapping = THREE.ACESFilmicToneMapping;
renderer.toneMappingExposure = 1.12;

const scene = new THREE.Scene();
const WORLD_H = 8.6;
let worldW = WORLD_H * window.innerWidth / window.innerHeight;
const camera = new THREE.OrthographicCamera(-worldW / 2, worldW / 2, WORLD_H / 2, -WORLD_H / 2, 0.1, 50);
camera.position.set(0, 0, 14);
camera.lookAt(0, 0, 0);

scene.add(new THREE.HemisphereLight(0xfff3df, 0x6a8c71, 2.1));
const keyLight = new THREE.DirectionalLight(0xfff0d7, 2.6);
keyLight.position.set(-4, 8, 7);
scene.add(keyLight);
const fillLight = new THREE.DirectionalLight(0xc9e7ff, 1.0);
fillLight.position.set(5, 3, -5);
scene.add(fillLight);

const mat = (color, roughness = 0.83) => new THREE.MeshStandardMaterial({ color, roughness, metalness: 0.0 });
const fur = mat(0x87512f);
const furLight = mat(0xa66c43);
const furShade = mat(0x57321f);
const muzzleMat = mat(0xe4c49a);
const bellyMat = mat(0xd9b58a);
const innerEarMat = mat(0xc98978);
const eyeMat = new THREE.MeshStandardMaterial({ color:0x17130f, roughness:0.28 });
const shineMat = new THREE.MeshBasicMaterial({ color:0xfff7e9 });
const noseMat = new THREE.MeshStandardMaterial({ color:0x302018, roughness:0.38 });
const mouthMat = new THREE.MeshStandardMaterial({ color:0x3c2119, roughness:0.7 });

function sphere(parent, name, position, scale, material, segments = 22) {
  const mesh = new THREE.Mesh(new THREE.SphereGeometry(1, segments, Math.max(12, Math.round(segments * 0.7))), material);
  mesh.name = name;
  mesh.position.set(...position);
  mesh.scale.set(...scale);
  mesh.castShadow = true;
  mesh.receiveShadow = true;
  parent.add(mesh);
  return mesh;
}

function capsule(parent, name, position, radius, length, material) {
  const mesh = new THREE.Mesh(new THREE.CapsuleGeometry(radius, length, 5, 12), material);
  mesh.name = name;
  mesh.position.set(...position);
  mesh.castShadow = true;
  parent.add(mesh);
  return mesh;
}

function makeBear() {
  const root = new THREE.Group();
  root.name = 'GorizontBear';
  const torso = new THREE.Group();
  root.add(torso);

  sphere(torso, 'body', [0, 1.03, 0], [0.62, 0.83, 0.48], fur, 30);
  sphere(torso, 'belly', [0, 1.0, 0.414], [0.39, 0.56, 0.105], bellyMat, 26);

  const head = new THREE.Group();
  head.position.set(0, 1.98, 0.035);
  torso.add(head);
  sphere(head, 'head', [0, 0.0, 0], [0.61, 0.59, 0.53], fur, 32);

  for (const side of [-1, 1]) {
    sphere(head, 'ear', [side * 0.43, 0.48, 0.0], [0.22, 0.25, 0.18], furLight, 22);
    sphere(head, 'ear-inner', [side * 0.43, 0.485, 0.145], [0.12, 0.145, 0.055], innerEarMat, 18);
    sphere(head, 'eye', [side * 0.225, 0.085, 0.485], [0.065, 0.084, 0.044], eyeMat, 18);
    sphere(head, 'eye-glint', [side * 0.225 - 0.018, 0.115, 0.523], [0.019, 0.023, 0.012], shineMat, 12);
    sphere(head, 'cheek', [side * 0.36, -0.17, 0.42], [0.14, 0.095, 0.04], innerEarMat, 16);
  }

  sphere(head, 'muzzle', [0, -0.17, 0.475], [0.29, 0.205, 0.18], muzzleMat, 26);
  sphere(head, 'nose', [0, -0.105, 0.635], [0.125, 0.082, 0.075], noseMat, 22);
  sphere(head, 'nose-glint', [-0.035, -0.075, 0.699], [0.028, 0.014, 0.01], shineMat, 12);

  const mouthCurve = new THREE.QuadraticBezierCurve3(
    new THREE.Vector3(0, -0.20, 0.638),
    new THREE.Vector3(0, -0.285, 0.626),
    new THREE.Vector3(0, -0.30, 0.59)
  );
  const mouth = new THREE.Mesh(new THREE.TubeGeometry(mouthCurve, 12, 0.012, 6, false), mouthMat);
  head.add(mouth);

  const arms = [];
  for (const side of [-1, 1]) {
    const pivot = new THREE.Group();
    pivot.position.set(side * 0.53, 1.52, 0.0);
    torso.add(pivot);
    capsule(pivot, 'upper-arm', [0, -0.27, 0], 0.16, 0.35, furLight);
    sphere(pivot, 'paw', [0, -0.55, 0.055], [0.19, 0.18, 0.18], fur, 18);
    for (let toe = -1; toe <= 1; toe++) {
      sphere(pivot, 'paw-toe', [toe * 0.085, -0.62, 0.19], [0.045, 0.055, 0.035], muzzleMat, 12);
    }
    arms.push({ pivot, side });
  }

  const legs = [];
  for (const side of [-1, 1]) {
    const pivot = new THREE.Group();
    pivot.position.set(side * 0.25, 0.56, 0.015);
    torso.add(pivot);
    capsule(pivot, 'leg', [0, -0.19, 0], 0.19, 0.31, furShade);
    sphere(pivot, 'foot', [0, -0.40, 0.12], [0.22, 0.13, 0.29], fur, 18);
    for (let toe = -1; toe <= 1; toe++) {
      sphere(pivot, 'foot-toe', [toe * 0.095, -0.43, 0.355], [0.043, 0.045, 0.045], muzzleMat, 12);
    }
    legs.push({ pivot, side });
  }

  sphere(torso, 'tail', [0, 0.98, -0.51], [0.19, 0.19, 0.19], furLight, 18);

  const shadowMaterial = new THREE.MeshBasicMaterial({ color:0x38594b, transparent:true, opacity:0.13, depthWrite:false });
  const shadow = new THREE.Mesh(new THREE.CircleGeometry(0.88, 40), shadowMaterial);
  shadow.rotation.x = -Math.PI / 2;
  shadow.scale.set(1.0, 0.34, 1);
  shadow.position.set(0, 0.008, 0);
  root.add(shadow);

  return { root, torso, head, arms, legs, shadow };
}

const bear = makeBear();
scene.add(bear.root);

const state = {
  mode: 'run',
  paused: false,
  caught: 0,
  x: -worldW * 0.38,
  y: -2.55,
  targetX: worldW * 0.24,
  targetY: -2.25,
  direction: 1,
  phase: 0,
  modeStarted: performance.now(),
  idleUntil: 0,
  fleeUntil: 0,
  lastFlee: 0,
  jumpStarted: 0,
  catchStarted: 0,
  pointer: null,
  lastMove: performance.now()
};

bear.root.position.set(state.x, state.y, 0);

let lastStatus = '';
let lastStatusKind = '';
function setStatus(message, kind = 'ready') {
  if (message === lastStatus && kind === lastStatusKind) return;
  lastStatus = message;
  lastStatusKind = kind;
  statusText.textContent = message;
  statusIndicator.classList.toggle('paused', kind === 'paused');
  statusIndicator.classList.toggle('error', kind === 'error');
}

function chooseTarget(fast = false, awayFrom = null) {
  const margin = 1.1;
  const minX = -worldW / 2 + margin;
  const maxX = worldW / 2 - margin;
  let x = minX + Math.random() * (maxX - minX);
  let y = -2.9 + Math.random() * 3.65;

  if (awayFrom) {
    const dx = state.x - awayFrom.x;
    const dy = state.y + 1.15 - awayFrom.y;
    const length = Math.hypot(dx, dy) || 1;
    x = THREE.MathUtils.clamp(state.x + (dx / length) * (fast ? 4.3 : 2.8), minX, maxX);
    y = THREE.MathUtils.clamp(state.y + (dy / length) * 2.0 + (Math.random() - 0.5), -3.0, 0.9);
    if (Math.abs(x - state.x) < 1.0) x = state.x < 0 ? Math.min(maxX, state.x + 2.0) : Math.max(minX, state.x - 2.0);
  }

  state.targetX = x;
  state.targetY = y;
  state.mode = 'run';
  state.modeStarted = performance.now();
}

function screenToWorld(clientX, clientY) {
  return {
    x: (clientX / window.innerWidth - 0.5) * worldW,
    y: (0.5 - clientY / window.innerHeight) * WORLD_H
  };
}

function pointerDistance(point) {
  const centerY = state.y + 1.24;
  return Math.hypot(point.x - state.x, point.y - centerY);
}

function catchBear() {
  if (state.mode === 'caught') return;
  state.mode = 'caught';
  state.catchStarted = performance.now();
  state.caught += 1;
  catchCountEl.textContent = String(state.caught);
  setStatus('Поймал! Медведь удивлён 😊');
  hintPill.classList.add('is-caught');
  bear.head.rotation.z = -0.1;
}

function showJump() {
  if (state.paused || state.mode === 'caught') return;
  state.mode = 'jump';
  state.jumpStarted = performance.now();
  state.modeStarted = state.jumpStarted;
  setStatus('Медведь подпрыгивает!');
}

function updateBear(dt, now) {
  const elapsed = (now - state.modeStarted) / 1000;

  if (state.mode !== 'caught' && state.pointer && now - state.pointer.at < 280) {
    const distance = pointerDistance(state.pointer);
    if (distance < 1.15 && now - state.lastFlee > 650) {
      state.lastFlee = now;
      state.fleeUntil = now + 1100;
      chooseTarget(true, state.pointer);
      setStatus('Ой! Медведь заметил тебя и убегает!');
      hintPill.classList.remove('is-caught');
    }
  }

  if (state.mode === 'caught') {
    const p = THREE.MathUtils.clamp((now - state.catchStarted) / 1450, 0, 1);
    const fall = Math.sin(p * Math.PI);
    bear.root.rotation.z = -0.62 * fall;
    bear.root.position.y = state.y - fall * 0.35;
    bear.root.scale.set(1 + fall * 0.08, 1 - fall * 0.12, 1);
    bear.torso.rotation.z = 0.1 * fall;
    bear.head.rotation.z = -0.28 * fall;
    bear.legs[0].pivot.rotation.z = -0.45 * fall;
    bear.legs[1].pivot.rotation.z = 0.4 * fall;
    bear.arms[0].pivot.rotation.z = 0.8 * fall;
    bear.arms[1].pivot.rotation.z = -0.8 * fall;
    if (p >= 1) {
      bear.root.rotation.z = 0;
      bear.root.scale.set(1,1,1);
      bear.root.position.y = state.y;
      bear.torso.rotation.z = 0;
      bear.head.rotation.z = 0;
      bear.legs.forEach(x => x.pivot.rotation.z = 0);
      bear.arms.forEach(x => x.pivot.rotation.z = 0);
      hintPill.classList.remove('is-caught');
      chooseTarget(false);
      setStatus('Медведь снова отправился гулять');
    }
    return;
  }

  if (state.mode === 'jump') {
    const p = THREE.MathUtils.clamp((now - state.jumpStarted) / 720, 0, 1);
    const arc = Math.sin(Math.PI * p);
    bear.root.position.set(state.x, state.y + arc * 1.15, 0);
    bear.root.scale.set(1 + 0.10 * arc, 1 - 0.08 * arc, 1);
    bear.legs[0].pivot.rotation.z = -0.55 * arc;
    bear.legs[1].pivot.rotation.z = 0.55 * arc;
    bear.arms[0].pivot.rotation.z = 0.9 * arc;
    bear.arms[1].pivot.rotation.z = -0.9 * arc;
    bear.head.rotation.z = -0.07 * arc;
    if (p >= 1) {
      bear.root.scale.set(1,1,1);
      bear.legs.forEach(x => x.pivot.rotation.z = 0);
      bear.arms.forEach(x => x.pivot.rotation.z = 0);
      bear.head.rotation.z = 0;
      state.y = THREE.MathUtils.clamp(state.y, -3.0, 0.8);
      bear.root.position.set(state.x, state.y, 0);
      chooseTarget(false);
      setStatus('Медведь продолжает прогулку');
    }
    return;
  }

  if (state.paused) return;

  if (state.mode === 'idle') {
    if (now >= state.idleUntil) chooseTarget(false);
  } else {
    const dx = state.targetX - state.x;
    const dy = state.targetY - state.y;
    const distance = Math.hypot(dx, dy);
    if (distance < 0.12) {
      state.mode = 'idle';
      state.idleUntil = now + 700 + Math.random() * 1500;
      state.modeStarted = now;
      setStatus('Медведь остановился передохнуть');
    } else {
      const fleeing = now < state.fleeUntil;
      const speed = fleeing ? 5.0 : 2.45;
      const step = Math.min(distance, speed * dt);
      state.x += dx / distance * step;
      state.y += dy / distance * step;
      state.direction = dx >= 0 ? 1 : -1;
      const targetYaw = state.direction > 0 ? Math.PI / 2 : -Math.PI / 2;
      let yawDiff = targetYaw - bear.root.rotation.y;
      yawDiff = Math.atan2(Math.sin(yawDiff), Math.cos(yawDiff));
      bear.root.rotation.y += yawDiff * Math.min(1, dt * 7.5);
      if (fleeing) setStatus('Медведь пытается убежать!');
    }
  }

  const running = state.mode === 'run';
  const speedFactor = now < state.fleeUntil ? 1.55 : 1;
  state.phase += dt * (running ? 10.8 * speedFactor : 2.0);
  const gait = running ? 1 : 0.08;
  const bob = running ? Math.abs(Math.sin(state.phase * 2)) * 0.085 : Math.sin(now * 0.0016) * 0.018;
  bear.root.position.set(state.x, state.y + bob, 0);
  bear.root.scale.set(1, 1, 1);

  bear.legs.forEach((limb, index) => {
    const offset = index === 0 ? 0 : Math.PI;
    limb.pivot.rotation.z = Math.sin(state.phase + offset) * 0.58 * gait;
  });
  bear.arms.forEach((limb, index) => {
    const offset = index === 0 ? Math.PI : 0;
    limb.pivot.rotation.z = Math.sin(state.phase + offset) * 0.42 * gait;
  });

  bear.torso.rotation.z = running ? Math.sin(state.phase) * 0.035 : Math.sin(now * 0.0007) * 0.015;
  bear.head.rotation.z = running ? -0.025 + Math.sin(state.phase * 0.5) * 0.025 : Math.sin(now * 0.0009) * 0.02;
  bear.shadow.scale.set(1 + bob * 0.2, 0.34 - bob * 0.1, 1);
}

function resize() {
  const width = window.innerWidth;
  const height = window.innerHeight;
  worldW = WORLD_H * width / height;
  camera.left = -worldW / 2;
  camera.right = worldW / 2;
  camera.top = WORLD_H / 2;
  camera.bottom = -WORLD_H / 2;
  camera.updateProjectionMatrix();
  renderer.setSize(width, height, false);
  if (state.x < -worldW / 2 + 1.1) state.x = -worldW / 2 + 1.1;
  if (state.x > worldW / 2 - 1.1) state.x = worldW / 2 - 1.1;
  state.targetX = THREE.MathUtils.clamp(state.targetX, -worldW / 2 + 1.1, worldW / 2 - 1.1);
}

let lastFrame = performance.now();
function frame(now) {
  requestAnimationFrame(frame);
  const dt = Math.min((now - lastFrame) / 1000, 0.04);
  lastFrame = now;
  if (!state.paused || state.mode === 'caught') updateBear(dt, now);
  renderer.render(scene, camera);
}
resize();
window.addEventListener('resize', resize, { passive:true });
requestAnimationFrame(frame);

document.addEventListener('pointermove', event => {
  state.pointer = { ...screenToWorld(event.clientX, event.clientY), at: performance.now() };
  state.lastMove = performance.now();
}, { passive:true });

document.addEventListener('pointerdown', event => {
  const point = screenToWorld(event.clientX, event.clientY);
  if (pointerDistance(point) < 1.2) catchBear();
}, { passive:true });

pauseButton.addEventListener('click', () => {
  state.paused = !state.paused;
  pauseButton.textContent = state.paused ? 'Продолжить' : 'Пауза';
  setStatus(state.paused ? 'Прогулка на паузе' : 'Медведь снова гуляет', state.paused ? 'paused' : 'ready');
});

jumpButton.addEventListener('click', showJump);
catchButton.addEventListener('click', catchBear);

reducedMotion.addEventListener('change', event => {
  state.paused = event.matches;
  pauseButton.textContent = state.paused ? 'Продолжить' : 'Пауза';
  setStatus(
    state.paused ? 'Включено уменьшение движения — прогулка остановлена' : 'Медведь снова гуляет',
    state.paused ? 'paused' : 'ready'
  );
});

if (reducedMotion.matches) {
  setStatus('Включено уменьшение движения — прогулка остановлена', 'paused');
  state.paused = true;
  pauseButton.textContent = 'Продолжить';
} else {
  setStatus('Медведь уже гуляет. Попробуй его поймать!');
}
