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

// Four-step light ramp and ink-like silhouette create a graphic 2.5D look.
const gradientBytes = new Uint8Array([
  112, 112, 112, 255,
  164, 164, 164, 255,
  218, 218, 218, 255,
  255, 255, 255, 255
]);
const gradientMap = new THREE.DataTexture(gradientBytes, 4, 1, THREE.RGBAFormat);
gradientMap.magFilter = THREE.NearestFilter;
gradientMap.minFilter = THREE.NearestFilter;
gradientMap.generateMipmaps = false;
gradientMap.needsUpdate = true;

scene.add(new THREE.HemisphereLight(0xfff4e7, 0x806044, 1.9));
const keyLight = new THREE.DirectionalLight(0xfff0d9, 2.2);
keyLight.position.set(-4, 7, 9);
scene.add(keyLight);
const fillLight = new THREE.DirectionalLight(0xffffff, 0.55);
fillLight.position.set(5, 2, 5);
scene.add(fillLight);

const toon = color => new THREE.MeshToonMaterial({ color, gradientMap });
const flat = color => new THREE.MeshBasicMaterial({ color });
const ink = new THREE.MeshBasicMaterial({ color:0x68432f, side:THREE.BackSide });

function makeShape(parent, geometry, material, position, scale, options = {}) {
  const mesh = new THREE.Mesh(geometry, material);
  mesh.position.set(...position);
  mesh.scale.set(...scale);
  mesh.renderOrder = 1;

  if (options.outline !== false) {
    const border = new THREE.Mesh(geometry, ink);
    border.position.copy(mesh.position);
    border.rotation.copy(mesh.rotation);
    border.scale.copy(mesh.scale).multiplyScalar(options.outlineScale ?? 1.035);
    border.renderOrder = 0;
    parent.add(border);
    mesh.userData.outline = border;
  }

  parent.add(mesh);
  return mesh;
}

function ellipsoid(parent, position, scale, color, options = {}) {
  return makeShape(
    parent,
    new THREE.SphereGeometry(1, options.segments ?? 28, options.rings ?? 20),
    options.flat ? flat(color) : toon(color),
    position,
    scale,
    options
  );
}

function limbCapsule(parent, position, radius, length, color) {
  return makeShape(
    parent,
    new THREE.CapsuleGeometry(radius, length, 5, 14),
    toon(color),
    position,
    [1, 1, 1],
    { outlineScale:1.035 }
  );
}

function faceLine(parent, points, radius = 0.012, color = 0x68432f) {
  const curve = new THREE.CatmullRomCurve3(points.map(point => new THREE.Vector3(...point)));
  const mesh = new THREE.Mesh(new THREE.TubeGeometry(curve, 18, radius, 7, false), flat(color));
  mesh.renderOrder = 3;
  parent.add(mesh);
  return mesh;
}

function createBear() {
  const root = new THREE.Group();
  root.name = 'SimpleCartoonBear';
  const posePivot = new THREE.Group();
  posePivot.position.y = 1.42;
  root.add(posePivot);
  const character = new THREE.Group();
  character.position.y = -1.42;
  posePivot.add(character);

  const fur = 0xa96d43;
  const furLight = 0xc08452;
  const furDark = 0x895333;
  const bellyColor = 0xf0d4a9;
  const muzzleColor = 0xf4d9b2;
  const cheekColor = 0xe58d7c;
  const dark = 0x35231b;

  // Rounded pear-shaped body: one clear silhouette, no equipment or decorative props.
  const torso = new THREE.Group();
  character.add(torso);
  ellipsoid(torso, [0, 1.22, 0], [0.60, 0.81, 0.39], fur, { outlineScale:1.04 });
  // The broader belly is slightly forward and up, leaving space for the legs below.
  ellipsoid(torso, [0, 1.20, 0.36], [0.47, 0.68, 0.082], bellyColor, {
    outlineColor:0x896044, outlineScale:1.022, outline:true
  });

  // Legs are pushed slightly outward and forward so thighs, knees and shins read as separate shapes.
  const legs = [];
  for (const side of [-1, 1]) {
    const hip = new THREE.Group();
    hip.position.set(side * 0.36, 0.77, 0.20);
    torso.add(hip);

    limbCapsule(hip, [0, -0.16, 0], 0.16, 0.26, fur);
    const knee = new THREE.Group();
    knee.position.set(0, -0.34, 0.055);
    hip.add(knee);
    ellipsoid(knee, [0, 0, 0.015], [0.17, 0.16, 0.16], furLight, { outlineScale:1.035 });

    const shin = new THREE.Group();
    shin.position.set(0, -0.035, 0.035);
    knee.add(shin);
    limbCapsule(shin, [0, -0.15, 0.02], 0.13, 0.22, furDark);
    ellipsoid(shin, [side * 0.025, -0.29, 0.15], [0.22, 0.13, 0.27], furLight, { outlineScale:1.035 });

    legs.push({ pivot:hip, knee, shin, side });
  }

  // The shoulders flare away from the ribs; the upper arms angle out,
  // then the forearms bend back inward so the hands do not hang on top of the legs.
  const arms = [];
  for (const side of [-1, 1]) {
    const shoulder = new THREE.Group();
    shoulder.position.set(side * 0.50, 1.82, 0.38);
    torso.add(shoulder);
    ellipsoid(shoulder, [0, 0, 0.015], [0.18, 0.17, 0.15], furLight, { outlineScale:1.025 });

    const upperArm = limbCapsule(shoulder, [side * 0.10, -0.16, 0.035], 0.145, 0.27, furLight);
    upperArm.rotation.z = side * 0.58;
    if (upperArm.userData.outline) upperArm.userData.outline.rotation.z = side * 0.58;

    const elbow = new THREE.Group();
    elbow.position.set(side * 0.23, -0.31, 0.08);
    shoulder.add(elbow);
    ellipsoid(elbow, [0, 0, 0], [0.145, 0.145, 0.14], furLight, { outlineScale:1.025 });

    const forearm = new THREE.Group();
    forearm.position.set(0, -0.035, 0.035);
    elbow.add(forearm);
    const lowerArm = limbCapsule(forearm, [-side * 0.035, -0.145, 0.025], 0.125, 0.22, furLight);
    lowerArm.rotation.z = -side * 0.20;
    if (lowerArm.userData.outline) lowerArm.userData.outline.rotation.z = -side * 0.20;
    ellipsoid(forearm, [-side * 0.065, -0.30, 0.12], [0.17, 0.16, 0.16], fur, { outlineScale:1.035 });

    arms.push({ pivot:shoulder, elbow, forearm, side });
  }

  // Tiny tail peeks from behind; a soft shadow anchors the character.
  ellipsoid(torso, [0.51, 0.76, -0.34], [0.17, 0.17, 0.16], furLight, { outlineScale:1.04 });
  const shadow = new THREE.Mesh(
    new THREE.CircleGeometry(0.82, 48),
    new THREE.MeshBasicMaterial({ color:0x516f5b, transparent:true, opacity:0.14, depthWrite:false })
  );
  shadow.position.set(0, 0.014, -0.55);
  shadow.scale.set(1.2, 0.25, 1);
  character.add(shadow);

  // Oversized round head with small ears: the head is the main recognizable feature.
  const head = new THREE.Group();
  head.position.set(0, 2.42, 0.04);
  torso.add(head);
  ellipsoid(head, [0, 0.03, 0], [0.70, 0.66, 0.48], fur, { outlineScale:1.04 });

  for (const side of [-1, 1]) {
    ellipsoid(head, [side * 0.49, 0.48, 0.015], [0.225, 0.235, 0.15], fur, { outlineScale:1.055 });
    ellipsoid(head, [side * 0.49, 0.48, 0.145], [0.12, 0.13, 0.035], 0xe6b18a, {
      outline:false, flat:true
    });
  }

  // Eye whites, pupils and tiny highlights remain visible when the head turns.
  const pupils = [];
  for (const side of [-1, 1]) {
    ellipsoid(head, [side * 0.245, 0.065, 0.405], [0.14, 0.165, 0.075], 0xfff8eb, {
      outline:false, flat:true
    });
    const pupil = new THREE.Group();
    pupil.position.set(side * 0.245, 0.065, 0.465);
    head.add(pupil);
    ellipsoid(pupil, [0, 0, 0], [0.075, 0.105, 0.052], dark, { outline:false, flat:true });
    ellipsoid(pupil, [-0.022, 0.036, 0.044], [0.023, 0.028, 0.012], 0xffffff, { outline:false, flat:true });
    pupils.push(pupil);
    ellipsoid(head, [side * 0.46, -0.15, 0.365], [0.14, 0.085, 0.035], cheekColor, {
      outline:false, flat:true
    });
  }

  // Simple muzzle pads and a soft, graphic nose.
  ellipsoid(head, [0, -0.19, 0.41], [0.32, 0.22, 0.14], muzzleColor, {
    outlineColor:0x966847, outlineScale:1.025
  });
  ellipsoid(head, [0, -0.105, 0.535], [0.12, 0.085, 0.055], dark, {
    outline:false, flat:true
  });
  faceLine(head, [[0, -0.17, 0.56], [0, -0.25, 0.57], [-0.075, -0.29, 0.54]]);
  faceLine(head, [[0, -0.25, 0.57], [0.075, -0.29, 0.54]]);

  // Two subtle brows add expression without making the face busy.
  faceLine(head, [[-0.34, 0.26, 0.43], [-0.25, 0.30, 0.45], [-0.17, 0.27, 0.44]], 0.018, 0x70472f);
  faceLine(head, [[0.17, 0.27, 0.44], [0.25, 0.30, 0.45], [0.34, 0.26, 0.43]], 0.018, 0x70472f);

  return { root, posePivot, character, torso, head, arms, legs, pupils, shadow };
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
  actionStarted: 0,
  nextPlayfulAt: performance.now() + 8500,
  actionSide: 1,
  facing: 1
};

const MODEL_WIDTH = 2.58;
const MODEL_HEIGHT = 3.72;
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
  return { width:MODEL_WIDTH * scale, height:MODEL_HEIGHT * scale };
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
    return { minX:-worldW * 0.25, maxX:worldW * 0.25, minY, maxY };
  }
  return {
    minX:Math.max(-worldW / 2 + width / 2 + 0.15, minX),
    maxX:Math.max(minX + 0.4, maxX),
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
    const dy = state.y + 2.38 * modelScale - awayFrom.y;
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
    x:(clientX / window.innerWidth - 0.5) * worldW,
    y:(0.5 - clientY / window.innerHeight) * WORLD_H
  };
}

function getPointerOffset() {
  if (!state.pointer) return {x:0,y:0};
  const faceX = state.x;
  const faceY = state.y + 2.42 * modelScale;
  return {
    x:THREE.MathUtils.clamp((state.pointer.x - faceX) / 2.3, -0.65, 0.65),
    y:THREE.MathUtils.clamp((state.pointer.y - faceY) / 2.3, -0.38, 0.38)
  };
}

function catchBear() {
  if (state.mode === 'caught') return;
  // A catch can interrupt a sit or tumble, so return the character to its neutral rig first.
  bear.posePivot.rotation.z = 0;
  bear.character.position.y = -1.42;
  bear.torso.rotation.z = 0;
  bear.legs.forEach(l => { l.pivot.rotation.z = 0; l.knee.rotation.z = 0; l.shin.rotation.z = 0; });
  bear.arms.forEach(a => { a.pivot.rotation.z = 0; a.elbow.rotation.z = 0; a.forearm.rotation.z = 0; });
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
    bear.root.rotation.z = -0.38 * wobble;
    bear.root.scale.set(modelScale * (1 + 0.06 * wobble), modelScale * (1 - 0.09 * wobble), modelScale);
    bear.torso.rotation.z = 0.07 * wobble;
    bear.arms[0].pivot.rotation.z = -0.62 * wobble;
    bear.arms[1].pivot.rotation.z = 0.62 * wobble;
    bear.arms.forEach(a => { a.elbow.rotation.z = -0.25 * wobble; a.forearm.rotation.z = -a.side * 0.12 * wobble; });
    bear.legs.forEach(l => {
      l.pivot.rotation.z = 0.25 * wobble;
      l.knee.rotation.z = -0.45 * wobble;
      l.shin.rotation.z = -0.25 * wobble;
    });
    if (p >= 1) {
      bear.root.rotation.z = 0;
      bear.root.scale.setScalar(modelScale);
      bear.torso.rotation.z = 0;
      bear.arms.forEach(a => { a.pivot.rotation.z = 0; a.elbow.rotation.z = 0; a.forearm.rotation.z = 0; });
      bear.legs.forEach(l => { l.pivot.rotation.z = 0; l.knee.rotation.z = 0; l.shin.rotation.z = 0; });
      hintPill.classList.remove('is-caught');
      chooseTarget();
      setStatus('Медведь снова отправился гулять');
    }
    bear.root.position.set(state.x, state.y + Math.sin(p * Math.PI) * 0.16, 0);
    return;
  }

  if (state.mode === 'jump') {
    const p = THREE.MathUtils.clamp((now - state.jumpStarted) / 760, 0, 1);
    const arc = Math.sin(Math.PI * p);
    bear.root.position.set(state.x, state.y + arc * 1.05, 0);
    bear.root.scale.set(modelScale * (1 + 0.08 * arc), modelScale * (1 - 0.07 * arc), modelScale);
    bear.legs[0].pivot.rotation.z = -0.55 * arc;
    bear.legs[1].pivot.rotation.z = 0.55 * arc;
    bear.legs.forEach(l => {
      l.knee.rotation.z = 0.72 * arc;
      l.shin.rotation.z = -0.25 * arc;
    });
    bear.arms[0].pivot.rotation.z = -0.48 * arc;
    bear.arms[1].pivot.rotation.z = 0.48 * arc;
    bear.arms.forEach(a => { a.elbow.rotation.z = -0.32 * arc; a.forearm.rotation.z = -a.side * 0.14 * arc; });
    if (p >= 1) {
      bear.root.scale.setScalar(modelScale);
      bear.legs.forEach(l => { l.pivot.rotation.z = 0; l.knee.rotation.z = 0; l.shin.rotation.z = 0; });
      bear.arms.forEach(a => { a.pivot.rotation.z = 0; a.elbow.rotation.z = 0; a.forearm.rotation.z = 0; });
      state.y = THREE.MathUtils.clamp(state.y, bounds.minY, bounds.maxY);
      bear.root.position.set(state.x, state.y, 0);
      chooseTarget();
      setStatus('Медведь продолжает прогулку');
    }
    return;
  }

  if (state.paused) return;

  if (state.mode === 'sit') {
    const p = THREE.MathUtils.clamp((now - state.actionStarted) / 3000, 0, 1);
    const sit = p < 0.24
      ? THREE.MathUtils.smoothstep(p, 0, 0.24)
      : p > 0.78 ? 1 - THREE.MathUtils.smoothstep(p, 0.78, 1) : 1;

    bear.root.position.set(state.x, state.y - sit * 0.08, 0);
    bear.torso.rotation.z = -0.06 * sit;
    bear.head.rotation.x = 0.035 * sit;
    bear.legs.forEach(l => {
      l.pivot.rotation.z = -0.72 * sit;
      l.knee.rotation.z = 1.12 * sit;
      l.shin.rotation.z = -0.34 * sit;
    });
    bear.arms.forEach(a => {
      a.pivot.rotation.z = a.side * 0.25 * sit;
      a.elbow.rotation.z = -0.68 * sit;
      a.forearm.rotation.z = -a.side * 0.16 * sit;
    });

    if (p >= 1) {
      bear.torso.rotation.z = 0;
      bear.head.rotation.x = 0;
      bear.legs.forEach(l => { l.pivot.rotation.z = 0; l.knee.rotation.z = 0; l.shin.rotation.z = 0; });
      bear.arms.forEach(a => { a.pivot.rotation.z = 0; a.elbow.rotation.z = 0; a.forearm.rotation.z = 0; });
      bear.root.position.set(state.x, state.y, 0);
      state.mode = 'idle';
      state.idleStarted = now;
      state.nextPlayfulAt = now + 11000 + Math.random() * 7000;
    }
    return;
  }

  if (state.mode === 'roll') {
    const p = THREE.MathUtils.clamp((now - state.actionStarted) / 1900, 0, 1);
    const arc = Math.sin(Math.PI * p);
    bear.posePivot.rotation.z = state.actionSide * Math.PI * 2 * p;
    bear.root.position.set(state.x, state.y + arc * 0.16, 0);
    bear.legs.forEach((l, index) => {
      l.pivot.rotation.z = Math.sin(p * Math.PI * 4 + index * Math.PI) * 0.7 * arc;
      l.knee.rotation.z = 0.65 * arc;
      l.shin.rotation.z = -0.28 * arc;
    });
    bear.arms.forEach((a, index) => {
      a.pivot.rotation.z = Math.sin(p * Math.PI * 4 + index * Math.PI) * 0.6 * arc;
      a.elbow.rotation.z = -0.4 * arc;
      a.forearm.rotation.z = -a.side * 0.15 * arc;
    });

    if (p >= 1) {
      bear.posePivot.rotation.z = 0;
      bear.torso.rotation.z = 0;
      bear.legs.forEach(l => { l.pivot.rotation.z = 0; l.knee.rotation.z = 0; l.shin.rotation.z = 0; });
      bear.arms.forEach(a => { a.pivot.rotation.z = 0; a.elbow.rotation.z = 0; a.forearm.rotation.z = 0; });
      bear.root.position.set(state.x, state.y, 0);
      state.mode = 'idle';
      state.idleStarted = now;
      state.nextPlayfulAt = now + 12000 + Math.random() * 8000;
      setStatus('Медведь перекувыркнулся и снова гуляет');
    }
    return;
  }

  if (state.pointer && now - state.pointer.at < 280 && state.mode !== 'look') {
    const facePoint = {x:state.x, y:state.y + 2.38 * modelScale};
    if (Math.hypot(state.pointer.x - facePoint.x, state.pointer.y - facePoint.y) < 1.55 && now - state.lastNotice > 1300) {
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
    if (now - state.idleStarted > 1500) {
      if (now >= state.nextPlayfulAt) {
        state.actionStarted = now;
        state.actionSide = Math.random() < 0.5 ? -1 : 1;
        state.mode = Math.random() < 0.58 ? 'sit' : 'roll';
        setStatus(state.mode === 'sit' ? 'Медведь решил немного отдохнуть' : 'Ух ты! Медведь кувыркается!');
      } else {
        chooseTarget();
      }
    }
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
      const speed = fleeing ? 4.6 : 0.86;
      const step = Math.min(distance, speed * dt);
      state.x += dx / distance * step;
      state.y += dy / distance * step;
      state.facing = dx >= 0 ? 1 : -1;
      if (fleeing) setStatus('Медведь пытается убежать!');
    }
  }

  const running = state.mode === 'run';
  const pointerOffset = getPointerOffset();
  const idleYaw = THREE.MathUtils.clamp(pointerOffset.x * 0.72, -0.55, 0.55);
  const runYaw = running ? state.facing * 1.22 : idleYaw;
  bear.root.rotation.y = THREE.MathUtils.damp(bear.root.rotation.y, runYaw, 5.8, dt);
  bear.root.rotation.z = 0;
  bear.head.rotation.y = THREE.MathUtils.damp(bear.head.rotation.y, pointerOffset.x * 0.25, 6, dt);
  bear.head.rotation.x = THREE.MathUtils.damp(bear.head.rotation.x, -pointerOffset.y * 0.20, 6, dt);

  for (const pupil of bear.pupils) {
    pupil.position.x = THREE.MathUtils.damp(pupil.position.x, (pupil === bear.pupils[0] ? -0.245 : 0.245) + pointerOffset.x * 0.045, 7, dt);
    pupil.position.y = THREE.MathUtils.damp(pupil.position.y, 0.065 + pointerOffset.y * 0.035, 7, dt);
  }

  const fleeing = now < state.fleeUntil;
  state.phase += dt * (running ? (fleeing ? 10.5 : 4.4) : 1.6);
  const bounce = running ? Math.abs(Math.sin(state.phase * 2)) * (fleeing ? 0.055 : 0.026) : Math.sin(now * 0.0012) * 0.010;
  bear.root.position.set(state.x, state.y + bounce, 0);
  bear.torso.rotation.z = running ? Math.sin(state.phase) * (fleeing ? 0.035 : 0.018) : Math.sin(now * 0.0007) * 0.008;
  bear.legs.forEach((limb, index) => {
    const stride = Math.sin(state.phase + (index ? Math.PI : 0));
    const gait = running ? 1 : 0.015;
    limb.pivot.rotation.z = stride * (fleeing ? 0.66 : 0.48) * gait;
    limb.knee.rotation.z = Math.max(0, -stride) * (fleeing ? 0.82 : 0.68) * gait;
    limb.shin.rotation.z = Math.max(0, -stride) * -0.28 * gait;
  });
  bear.arms.forEach((limb, index) => {
    const swing = Math.sin(state.phase + (index ? 0 : Math.PI));
    const gait = running ? 1 : 0.015;
    limb.pivot.rotation.z = swing * (fleeing ? 0.50 : 0.34) * gait;
    limb.elbow.rotation.z = Math.max(0, swing) * 0.34 * gait;
    limb.forearm.rotation.z = -limb.side * Math.max(0, swing) * 0.14 * gait;
  });
  bear.shadow.scale.x = 1.2 + bounce * 0.28;
  bear.shadow.scale.y = 0.25 - bounce * 0.07;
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
  const dy = point.y - (state.y + height * 0.48);
  if (Math.abs(dx) < width * 0.60 && Math.abs(dy) < height * 0.55) catchBear();
}, { passive:true });

pauseButton.addEventListener('click', () => {
  state.paused = !state.paused;
  pauseButton.textContent = state.paused ? 'Продолжить' : 'Пауза';
  if (state.paused) {
    state.mode = 'idle';
    state.idleStarted = performance.now();
    bear.posePivot.rotation.z = 0;
    bear.character.position.y = -1.42;
    bear.torso.rotation.z = 0;
    bear.legs.forEach(l => { l.pivot.rotation.z = 0; l.knee.rotation.z = 0; l.shin.rotation.z = 0; });
    bear.arms.forEach(a => { a.pivot.rotation.z = 0; a.elbow.rotation.z = 0; a.forearm.rotation.z = 0; });
    bear.root.position.set(state.x, state.y, 0);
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