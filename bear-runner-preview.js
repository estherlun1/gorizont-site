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
    powerPreference: 'high-performance',
    premultipliedAlpha: true
  });
} catch (error) {
  console.error('WebGL renderer could not be created:', error);
  fallback.hidden = false;
  statusText.textContent = 'WebGL недоступен';
  statusIndicator.classList.add('error');
  throw error;
}

renderer.setPixelRatio(Math.min(window.devicePixelRatio || 1, 1.7));
renderer.outputColorSpace = THREE.SRGBColorSpace;
renderer.toneMapping = THREE.NoToneMapping;

const scene = new THREE.Scene();
const WORLD_H = 8.6;
let worldW = WORLD_H * window.innerWidth / window.innerHeight;
const camera = new THREE.OrthographicCamera(-worldW / 2, worldW / 2, WORLD_H / 2, -WORLD_H / 2, 0.1, 60);
camera.position.set(0, 0, 18);
camera.lookAt(0, 0, 0);

// A small discrete gradient gives the surfaces cel-shaded colour bands.
const gradientBytes = new Uint8Array([
  104, 104, 104, 255,
  154, 154, 154, 255,
  207, 207, 207, 255,
  255, 255, 255, 255
]);
const gradientMap = new THREE.DataTexture(gradientBytes, 4, 1, THREE.RGBAFormat);
gradientMap.magFilter = THREE.NearestFilter;
gradientMap.minFilter = THREE.NearestFilter;
gradientMap.generateMipmaps = false;
gradientMap.needsUpdate = true;

scene.add(new THREE.HemisphereLight(0xfff4e3, 0x8c715c, 2.0));
const keyLight = new THREE.DirectionalLight(0xfff1dc, 2.5);
keyLight.position.set(-4, 7, 9);
scene.add(keyLight);
const fillLight = new THREE.DirectionalLight(0xffffff, 0.65);
fillLight.position.set(5, 2, 5);
scene.add(fillLight);

const toon = (color) => new THREE.MeshToonMaterial({ color, gradientMap });
const flat = (color) => new THREE.MeshBasicMaterial({ color });
const outline = (color = 0x633b28) => new THREE.MeshBasicMaterial({ color, side: THREE.BackSide });

function makePart(parent, geometry, material, position, scale = [1, 1, 1], options = {}) {
  const mesh = new THREE.Mesh(geometry, material);
  mesh.position.set(...position);
  mesh.scale.set(...scale);
  mesh.castShadow = false;
  mesh.receiveShadow = false;

  if (options.outline !== false) {
    const edge = new THREE.Mesh(geometry, outline(options.outlineColor ?? 0x633b28));
    edge.position.copy(mesh.position);
    edge.rotation.copy(mesh.rotation);
    edge.scale.copy(mesh.scale).multiplyScalar(options.outlineScale ?? 1.045);
    edge.renderOrder = 0;
    mesh.renderOrder = 1;
    parent.add(edge);
  }
  parent.add(mesh);
  return mesh;
}

function sphere(parent, position, scale, color, options = {}) {
  return makePart(
    parent,
    new THREE.SphereGeometry(1, options.segments ?? 28, options.rings ?? 20),
    toon(color),
    position,
    scale,
    options
  );
}

function capsule(parent, position, radius, length, color, rotationZ = 0) {
  const mesh = makePart(
    parent,
    new THREE.CapsuleGeometry(radius, length, 5, 12),
    toon(color),
    position,
    [1, 1, 1],
    { outlineScale: 1.035 }
  );
  mesh.rotation.z = rotationZ;
  const edge = parent.children[parent.children.length - 2];
  edge.rotation.z = rotationZ;
  return mesh;
}

function tube(parent, points, radius, color, options = {}) {
  const curve = new THREE.CatmullRomCurve3(points.map(p => new THREE.Vector3(...p)));
  const geometry = new THREE.TubeGeometry(curve, options.steps ?? 24, radius, 8, false);
  return makePart(parent, geometry, options.flat ? flat(color) : toon(color), [0, 0, 0], [1, 1, 1], {
    outline: options.outline ?? false
  });
}

function createBear() {
  const root = new THREE.Group();
  root.name = 'GorizontBear_Toon';
  const character = new THREE.Group();
  root.add(character);

  const fur = 0xa95f2d;
  const furLight = 0xc27b43;
  const furShadow = 0x874a29;
  const cream = 0xffe6ae;
  const dark = 0x3e261c;
  const blue = 0x147fc1;
  const blueLight = 0x38a4dc;
  const orange = 0xf18a32;
  const yellow = 0xffd52f;
  const pink = 0xf18c83;

  // Backpack sits behind the body so its silhouette remains visible at the side.
  const backpack = new THREE.Group();
  backpack.position.set(0.62, 1.48, -0.28);
  character.add(backpack);
  sphere(backpack, [0, 0, 0], [0.48, 0.72, 0.29], blue, { outlineColor: 0x12517e, outlineScale: 1.06 });
  sphere(backpack, [0.02, 0.08, 0.255], [0.39, 0.54, 0.095], blueLight, { outlineColor: 0x12517e, outlineScale: 1.035 });
  sphere(backpack, [0.02, -0.34, 0.31], [0.32, 0.17, 0.045], blue, { outlineColor: 0x12517e, outlineScale: 1.025 });
  const packTop = new THREE.Mesh(new THREE.CylinderGeometry(0.17, 0.17, 0.95, 28), toon(yellow));
  packTop.rotation.z = Math.PI / 2;
  packTop.position.set(0.02, 0.72, -0.02);
  backpack.add(packTop);
  sphere(backpack, [-0.46, 0.72, -0.02], [0.17, 0.18, 0.18], 0xffe65c, { outlineColor: 0x966d21 });
  sphere(backpack, [0.50, 0.72, -0.02], [0.17, 0.18, 0.18], 0xffe65c, { outlineColor: 0x966d21 });
  sphere(backpack, [0.49, 0.10, 0.27], [0.09, 0.19, 0.075], orange, { outlineColor: 0x9b572d });
  sphere(backpack, [0.49, -0.32, 0.27], [0.09, 0.19, 0.075], orange, { outlineColor: 0x9b572d });

  const torso = new THREE.Group();
  character.add(torso);
  sphere(torso, [0, 1.18, 0], [0.65, 0.92, 0.45], fur, { outlineScale: 1.045 });
  sphere(torso, [0, 1.18, 0.405], [0.40, 0.69, 0.105], cream, { outlineColor: 0x98633e, outlineScale: 1.025 });

  // The blue shoulder strap is part of the recognizable camp backpack silhouette.
  tube(torso, [[0.38, 2.02, 0.31], [0.50, 1.78, 0.39], [0.54, 1.48, 0.43], [0.42, 1.20, 0.48]], 0.075, blue, { steps: 24, outline: true });

  // Soft fur tufts around the cheeks, kept graphic rather than realistic.
  for (const side of [-1, 1]) {
    const tuft = new THREE.ConeGeometry(0.14, 0.34, 7);
    const cheekTuft = makePart(torso, tuft, toon(furLight), [side * 0.52, 2.12, 0.13], [1, 1, 0.45], { outlineScale: 1.035 });
    cheekTuft.rotation.z = side * -0.82;
  }

  const head = new THREE.Group();
  head.position.set(0, 2.42, 0.035);
  torso.add(head);
  sphere(head, [0, 0, 0], [0.68, 0.62, 0.51], fur, { outlineScale: 1.045 });

  for (const side of [-1, 1]) {
    sphere(head, [side * 0.48, 0.42, 0.02], [0.235, 0.25, 0.17], furLight, { outlineScale: 1.06 });
    sphere(head, [side * 0.48, 0.43, 0.16], [0.135, 0.15, 0.055], 0xf1ad78, { outlineColor: 0x915c39, outlineScale: 1.035 });

    sphere(head, [side * 0.245, 0.075, 0.438], [0.145, 0.18, 0.075], 0xfffaf0, { outlineColor: dark, outlineScale: 1.035 });
  }

  const pupils = [];
  for (const side of [-1, 1]) {
    const eye = new THREE.Group();
    eye.position.set(side * 0.245, 0.075, 0.505);
    head.add(eye);
    sphere(eye, [0, 0, 0], [0.075, 0.105, 0.055], dark, { outline: false });
    sphere(eye, [-0.02, 0.035, 0.045], [0.024, 0.03, 0.016], 0xffffff, { outline: false });
    pupils.push(eye);
    sphere(head, [side * 0.46, -0.13, 0.39], [0.15, 0.105, 0.045], pink, { outline: false });
  }

  sphere(head, [0, -0.18, 0.48], [0.34, 0.245, 0.18], cream, { outlineColor: 0xa4744d, outlineScale: 1.025 });
  sphere(head, [0, -0.105, 0.635], [0.13, 0.09, 0.07], dark, { outline: false });
  tube(head, [[0, -0.18, 0.64], [0, -0.27, 0.65], [-0.09, -0.31, 0.62]], 0.014, dark, { flat: true });
  tube(head, [[0, -0.27, 0.65], [0.09, -0.31, 0.62]], 0.014, dark, { flat: true });

  // Forelock like the small tuft visible on the camp mascot.
  const hair = new THREE.Group();
  head.add(hair);
  const hairPiece1 = makePart(hair, new THREE.ConeGeometry(0.12, 0.40, 7), toon(0xb86c32), [-0.12, 0.59, 0.01], [0.7, 1, 0.45], { outlineColor: 0x633b28 });
  hairPiece1.rotation.z = -0.28;
  const hairPiece2 = makePart(hair, new THREE.ConeGeometry(0.10, 0.31, 7), toon(0xb86c32), [0.03, 0.61, 0.01], [0.7, 1, 0.45], { outlineColor: 0x633b28 });
  hairPiece2.rotation.z = 0.1;

  // Arms and paws. The compass arm is held outward, like in the reference illustration.
  const arms = [];
  const leftArm = new THREE.Group();
  leftArm.position.set(-0.54, 1.77, 0.02);
  torso.add(leftArm);
  const leftUpper = capsule(leftArm, [-0.04, -0.20, 0.03], 0.17, 0.34, furLight, 0.3);
  sphere(leftArm, [-0.24, -0.38, 0.19], [0.20, 0.17, 0.18], furLight, { outlineScale: 1.04 });
  arms.push({ pivot: leftArm, side: -1, fixed: true });

  const rightArm = new THREE.Group();
  rightArm.position.set(0.54, 1.78, 0.0);
  torso.add(rightArm);
  capsule(rightArm, [0.02, -0.24, 0.05], 0.17, 0.37, furLight, -0.18);
  sphere(rightArm, [0.08, -0.46, 0.18], [0.19, 0.17, 0.16], furLight);
  arms.push({ pivot: rightArm, side: 1, fixed: false });

  // Teal compass held in the left paw.
  const compass = new THREE.Group();
  compass.position.set(-1.04, 1.58, 0.50);
  character.add(compass);
  const ring = new THREE.Mesh(new THREE.TorusGeometry(0.235, 0.045, 10, 32), toon(0x1aa797));
  compass.add(ring);
  const dial = new THREE.Mesh(new THREE.CircleGeometry(0.205, 36), toon(0xfff0cc));
  dial.position.z = 0.018;
  compass.add(dial);
  const compassNeedle = new THREE.Group();
  compassNeedle.position.z = 0.03;
  compass.add(compassNeedle);
  const north = new THREE.Mesh(new THREE.ConeGeometry(0.045, 0.25, 4), flat(0xe65b50));
  north.position.y = 0.065;
  compassNeedle.add(north);
  const south = new THREE.Mesh(new THREE.ConeGeometry(0.045, 0.25, 4), flat(0x4c9d9c));
  south.rotation.z = Math.PI;
  south.position.y = -0.065;
  compassNeedle.add(south);
  const loop = new THREE.Mesh(new THREE.TorusGeometry(0.075, 0.022, 8, 24), toon(0x1aa797));
  loop.position.set(0, 0.30, 0);
  compass.add(loop);

  const legs = [];
  for (const side of [-1, 1]) {
    const leg = new THREE.Group();
    leg.position.set(side * 0.25, 0.55, 0.02);
    torso.add(leg);
    capsule(leg, [0, -0.18, 0], 0.18, 0.30, fur, 0);
    sphere(leg, [0, -0.40, 0.12], [0.22, 0.14, 0.29], furLight, { outlineScale: 1.035 });
    legs.push({ pivot: leg, side });
  }

  sphere(torso, [0.12, 0.91, -0.48], [0.18, 0.19, 0.18], furLight, { outlineScale: 1.04 });

  const shadow = new THREE.Mesh(
    new THREE.CircleGeometry(0.9, 48),
    new THREE.MeshBasicMaterial({ color:0x496c57, transparent:true, opacity:0.14, depthWrite:false })
  );
  shadow.position.set(0, 0.015, -0.72);
  shadow.scale.set(1.25, 0.26, 1);
  character.add(shadow);

  return { root, character, torso, head, arms, legs, pupils, shadow, compassNeedle };
}

const bear = createBear();
scene.add(bear.root);

const state = {
  x: worldW * 0.27,
  y: -2.65,
  targetX: worldW * 0.28,
  targetY: -2.15,
  mode: 'run',
  paused: reducedMotion.matches,
  caught: 0,
  phase: 0,
  pointer: null,
  lastNotice: 0,
  lookUntil: 0,
  lookPoint: null,
  fleeUntil: 0,
  jumpStarted: 0,
  catchStarted: 0,
  yaw: 0
};

const MODEL_WIDTH = 2.7;
const MODEL_HEIGHT = 3.35;
const modelScale = Math.min(0.94, (WORLD_H * 0.24) / MODEL_HEIGHT);
bear.root.scale.setScalar(modelScale);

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

function getCharacterDimensions() {
  const scale = bear.root.scale.x;
  return { width: MODEL_WIDTH * scale, height: MODEL_HEIGHT * scale };
}

function getBounds() {
  const card = document.querySelector('.intro-card').getBoundingClientRect();
  const {width,height} = getCharacterDimensions();
  const screenMargin = 25;
  const minX = ((card.right + width / WORLD_H * window.innerHeight / 2 + 28) / window.innerWidth - 0.5) * worldW;
  const maxX = worldW / 2 - width / 2 - screenMargin / window.innerWidth * worldW;
  const minY = -WORLD_H / 2 + 0.12;
  let maxY = WORLD_H / 2 - height - 0.2;

  if (window.innerWidth <= 700) {
    const safeTop = card.bottom + 18;
    maxY = (0.5 - (safeTop + height / WORLD_H * window.innerHeight) / window.innerHeight) * WORLD_H;
    maxY = Math.max(minY + 0.14, maxY);
    return {
      minX: -worldW * 0.25,
      maxX: worldW * 0.25,
      minY,
      maxY
    };
  }
  return {
    minX: Math.max(-worldW / 2 + width / 2 + 0.15, minX),
    maxX: Math.max(minX + 0.4, maxX),
    minY,
    maxY
  };
}

function chooseTarget(awayFrom = null) {
  const bounds = getBounds();
  let x = bounds.minX + Math.random() * Math.max(0.2, bounds.maxX - bounds.minX);
  let y = bounds.minY + Math.random() * Math.max(0.2, bounds.maxY - bounds.minY);

  if (awayFrom) {
    const dx = state.x - awayFrom.x;
    const dy = state.y + 2.1 * modelScale - awayFrom.y;
    const length = Math.hypot(dx, dy) || 1;
    x = THREE.MathUtils.clamp(state.x + dx / length * 4.0, bounds.minX, bounds.maxX);
    y = THREE.MathUtils.clamp(state.y + dy / length * 1.7, bounds.minY, bounds.maxY);
    if (Math.hypot(x - state.x, y - state.y) < 0.75) {
      x = state.x < (bounds.minX + bounds.maxX) / 2 ? bounds.maxX : bounds.minX;
    }
  }
  state.targetX = x;
  state.targetY = y;
  state.mode = 'run';
}

function screenToWorld(clientX, clientY) {
  return {
    x: (clientX / window.innerWidth - 0.5) * worldW,
    y: (0.5 - clientY / window.innerHeight) * WORLD_H
  };
}

function getPointerOffset() {
  if (!state.pointer) return {x:0,y:0};
  const faceX = state.x;
  const faceY = state.y + 2.35 * modelScale;
  return {
    x: THREE.MathUtils.clamp((state.pointer.x - faceX) / 2.5, -0.55, 0.55),
    y: THREE.MathUtils.clamp((state.pointer.y - faceY) / 2.5, -0.32, 0.32)
  };
}

function catchBear() {
  if (state.mode === 'caught') return;
  state.mode = 'caught';
  state.catchStarted = performance.now();
  state.caught += 1;
  catchCountEl.textContent = String(state.caught);
  hintPill.classList.add('is-caught');
  setStatus('Поймал! Медведь удивлён 😊');
}

function showJump() {
  if (state.paused || state.mode === 'caught') return;
  state.mode = 'jump';
  state.jumpStarted = performance.now();
  setStatus('Медведь подпрыгивает!');
}

function updateBear(dt, now) {
  const bounds = getBounds();

  if (state.mode === 'caught') {
    const p = THREE.MathUtils.clamp((now - state.catchStarted) / 1150, 0, 1);
    const wobble = Math.sin(p * Math.PI);
    bear.root.rotation.z = -0.45 * wobble;
    bear.root.scale.set(modelScale * (1 + 0.06 * wobble), modelScale * (1 - 0.10 * wobble), modelScale);
    bear.torso.rotation.z = 0.08 * wobble;
    bear.arms[0].pivot.rotation.z = -0.5 * wobble;
    bear.arms[1].pivot.rotation.z = 0.6 * wobble;
    if (p >= 1) {
      bear.root.rotation.z = 0;
      bear.root.scale.setScalar(modelScale);
      bear.torso.rotation.z = 0;
      bear.arms.forEach(a => a.pivot.rotation.z = 0);
      hintPill.classList.remove('is-caught');
      chooseTarget();
      setStatus('Медведь снова отправился гулять');
    }
    bear.root.position.set(state.x, state.y + Math.sin(p * Math.PI) * 0.18, 0);
    return;
  }

  if (state.mode === 'jump') {
    const p = THREE.MathUtils.clamp((now - state.jumpStarted) / 760, 0, 1);
    const arc = Math.sin(Math.PI * p);
    bear.root.position.set(state.x, state.y + arc * 1.08, 0);
    bear.root.scale.set(modelScale * (1 + 0.08 * arc), modelScale * (1 - 0.07 * arc), modelScale);
    bear.legs[0].pivot.rotation.z = -0.45 * arc;
    bear.legs[1].pivot.rotation.z = 0.45 * arc;
    bear.arms[0].pivot.rotation.z = -0.25 * arc;
    bear.arms[1].pivot.rotation.z = 0.5 * arc;
    if (p >= 1) {
      bear.root.scale.setScalar(modelScale);
      bear.legs.forEach(l => l.pivot.rotation.z = 0);
      bear.arms.forEach(a => a.pivot.rotation.z = 0);
      state.y = THREE.MathUtils.clamp(state.y, bounds.minY, bounds.maxY);
      bear.root.position.set(state.x, state.y, 0);
      chooseTarget();
      setStatus('Медведь продолжает прогулку');
    }
    return;
  }

  if (state.paused) return;

  if (state.pointer && now - state.pointer.at < 280 && state.mode !== 'look') {
    const facePoint = {x:state.x, y:state.y + 2.15 * modelScale};
    if (Math.hypot(state.pointer.x - facePoint.x, state.pointer.y - facePoint.y) < 1.65 && now - state.lastNotice > 1300) {
      state.lastNotice = now;
      state.mode = 'look';
      state.lookUntil = now + 650;
      state.lookPoint = {...state.pointer};
      setStatus('Медведь заметил тебя!');
    }
  }

  if (state.mode === 'look') {
    if (now >= state.lookUntil) {
      state.fleeUntil = now + 1250;
      chooseTarget(state.lookPoint || state.pointer || {x:state.x, y:state.y});
      setStatus('Ой! Медведь пытается убежать!');
    }
  } else if (state.mode === 'idle') {
    if (now - state.idleStarted > 900 + Math.random() * 900) chooseTarget();
  } else if (state.mode === 'run') {
    const dx = state.targetX - state.x;
    const dy = state.targetY - state.y;
    const distance = Math.hypot(dx, dy);
    if (distance < 0.13) {
      state.mode = 'idle';
      state.idleStarted = now;
      setStatus('Медведь остановился передохнуть');
    } else {
      const fleeing = now < state.fleeUntil;
      const speed = fleeing ? 5.2 : 2.4;
      const step = Math.min(distance, speed * dt);
      state.x += dx / distance * step;
      state.y += dy / distance * step;
      state.facing = dx >= 0 ? 1 : -1;
      if (fleeing) setStatus('Медведь пытается убежать!');
    }
  }

  const running = state.mode === 'run';
  const pointerOffset = getPointerOffset();
  const faceYaw = THREE.MathUtils.clamp(pointerOffset.x * 0.60, -0.36, 0.36);
  const runYaw = running ? (state.facing > 0 ? 0.25 : -0.25) : 0;
  bear.root.rotation.y = THREE.MathUtils.damp(bear.root.rotation.y, running ? runYaw : faceYaw, 5.5, dt);
  bear.root.rotation.z = 0;
  bear.head.rotation.y = THREE.MathUtils.damp(bear.head.rotation.y, pointerOffset.x * 0.25, 6, dt);
  bear.head.rotation.x = THREE.MathUtils.damp(bear.head.rotation.x, -pointerOffset.y * 0.24, 6, dt);

  for (const pupil of bear.pupils) {
    pupil.position.x = THREE.MathUtils.damp(pupil.position.x, (pupil === bear.pupils[0] ? -0.245 : 0.245) + pointerOffset.x * 0.045, 7, dt);
    pupil.position.y = THREE.MathUtils.damp(pupil.position.y, 0.075 + pointerOffset.y * 0.04, 7, dt);
  }

  state.phase += dt * (running ? (now < state.fleeUntil ? 13 : 10) : 2.4);
  const gait = running ? 1 : 0;
  const bounce = running ? Math.abs(Math.sin(state.phase * 2)) * 0.085 : Math.sin(now * 0.0016) * 0.015;
  bear.root.position.set(state.x, state.y + bounce, 0);
  bear.torso.rotation.z = running ? Math.sin(state.phase) * 0.035 : Math.sin(now * 0.0007) * 0.012;
  bear.legs.forEach((limb, index) => {
    limb.pivot.rotation.z = Math.sin(state.phase + (index ? Math.PI : 0)) * 0.58 * gait;
  });
  bear.arms.forEach((limb, index) => {
    if (limb.fixed) {
      limb.pivot.rotation.z = Math.sin(state.phase + Math.PI) * 0.10 * gait;
    } else {
      limb.pivot.rotation.z = Math.sin(state.phase) * 0.40 * gait;
    }
  });
  bear.shadow.scale.x = 1.25 + bounce * 0.3;
  bear.shadow.scale.y = 0.26 - bounce * 0.08;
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
  const bounds = getBounds();
  state.x = THREE.MathUtils.clamp(state.x, bounds.minX, bounds.maxX);
  state.y = THREE.MathUtils.clamp(state.y, bounds.minY, bounds.maxY);
  state.targetX = THREE.MathUtils.clamp(state.targetX, bounds.minX, bounds.maxX);
  state.targetY = THREE.MathUtils.clamp(state.targetY, bounds.minY, bounds.maxY);
}

let lastFrame = performance.now();
function frame(now) {
  requestAnimationFrame(frame);
  const dt = Math.min((now - lastFrame) / 1000, 0.04);
  lastFrame = now;
  updateBear(dt, now);
  renderer.render(scene, camera);
}

document.addEventListener('pointermove', event => {
  state.pointer = { ...screenToWorld(event.clientX, event.clientY), at: performance.now() };
}, { passive:true });

document.addEventListener('pointerdown', event => {
  const point = screenToWorld(event.clientX, event.clientY);
  const {width,height} = getCharacterDimensions();
  const dx = point.x - state.x;
  const dy = point.y - (state.y + height * 0.5);
  if (Math.abs(dx) < width * 0.58 && Math.abs(dy) < height * 0.55) catchBear();
}, { passive:true });

pauseButton.addEventListener('click', () => {
  state.paused = !state.paused;
  pauseButton.textContent = state.paused ? 'Продолжить' : 'Пауза';
  if (state.paused) {
    state.mode = 'idle';
    state.idleStarted = performance.now();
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
    state.mode = 'idle';
    state.idleStarted = performance.now();
    setStatus('Включено уменьшение движения — прогулка остановлена', 'paused');
  } else {
    chooseTarget();
    setStatus('Медведь снова гуляет');
  }
});

window.addEventListener('resize', resize, { passive:true });
resize();
if (state.paused) {
  pauseButton.textContent = 'Продолжить';
  state.mode = 'idle';
  state.idleStarted = performance.now();
  setStatus('Включено уменьшение движения — прогулка остановлена', 'paused');
} else {
  state.facing = 1;
  chooseTarget();
  setStatus('Медведь уже гуляет. Попробуй его поймать!');
}
requestAnimationFrame(frame);