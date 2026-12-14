import * as THREE from 'three';
import { FOG, FOG_RANGE } from './materials.js';
import { createSpine } from './spine.js';
import { createGate } from './gate.js';
import { createParticles } from './particles.js';
import { createPost } from './post.js';

// Shaders and colours are authored in display space; skip three's sRGB
// conversion so what's in the GLSL is what lands on screen.
THREE.ColorManagement.enabled = false;

// One camera pose per page section ([data-station] in the DOM, in order).
const STATIONS = [
  { pos: [0, -0.5, 9.5], look: [0, -1, 0] },           // vault gate: ring sits in the upper 60%, type below
  { pos: [-5.0, -6.4, 9.2], look: [-6.2, -7.2, 0] },   // seal: spine sits right of the 58rem panel
  { pos: [6.0, -16.4, 9.0], look: [7.1, -17, 0.5] },   // stream: spine sits left of the 58rem panel
  { pos: [13, -13, 44], look: [13, -14, 0] },          // key: whole spine on the left third, panel on the right
].map((s) => ({ pos: new THREE.Vector3(...s.pos), look: new THREE.Vector3(...s.look) }));

const INTRO_FROM = { pos: new THREE.Vector3(0, 4, 36), look: new THREE.Vector3(0, -2, 0) };
const FLASH = { ok: 0x9ff5d0, fail: 0xff5d7a, key: 0xbfe3ff };

const smoother = (t) => t * t * t * (t * (t * 6 - 15) + 10);
const clamp01 = (t) => Math.min(1, Math.max(0, t));
const easeOutExpo = (t) => (t >= 1 ? 1 : 1 - 2 ** (-10 * t));

// Where the viewport centre sits between section centres, as a float
// station index (1.5 = halfway between stations 1 and 2).
function stationFromDom(sections) {
  if (!sections.length) return 0;
  const mid = innerHeight / 2;
  const centers = sections.map((el) => {
    const r = el.getBoundingClientRect();
    return r.top + r.height / 2;
  });
  if (mid <= centers[0]) return 0;
  for (let i = 0; i < centers.length - 1; i++) {
    if (mid <= centers[i + 1]) return i + (mid - centers[i]) / (centers[i + 1] - centers[i]);
  }
  return centers.length - 1;
}

export function createScene(canvas, { onStation } = {}) {
  const reduced = matchMedia('(prefers-reduced-motion: reduce)').matches;
  const small = matchMedia('(max-width: 820px)').matches;

  const renderer = new THREE.WebGLRenderer({ canvas, antialias: false, powerPreference: 'high-performance' });
  renderer.outputColorSpace = THREE.LinearSRGBColorSpace;
  renderer.toneMapping = THREE.NoToneMapping;

  const scene = new THREE.Scene();
  scene.background = FOG;
  const camera = new THREE.PerspectiveCamera(45, 1, 0.1, 120);

  const spine = createSpine(scene, { glyphCount: small ? 320 : 560 });
  const gate = createGate(scene);
  const particles = createParticles(scene, { count: small ? 1200 : 2600 });
  const post = createPost(renderer, scene, camera);

  let dpr = 1;
  let pixel = 600;
  function resize() {
    dpr = Math.min(devicePixelRatio || 1, small ? 1.5 : 1.75);
    const w = innerWidth;
    const h = innerHeight;
    renderer.setPixelRatio(dpr);
    renderer.setSize(w, h, false);
    camera.aspect = w / h;
    camera.updateProjectionMatrix();
    post.setSize(w, h, dpr);
    pixel = (h * dpr) / (2 * Math.tan(THREE.MathUtils.degToRad(camera.fov / 2)));
  }
  resize();
  addEventListener('resize', resize);

  // mouse: eased NDC for camera parallax. pointer: raw position + velocity
  // (px/ms) that drives the liquid flowmap and the lock's ripples.
  const mouse = { x: 0, y: 0, tx: 0, ty: 0 };
  const pointer = { u: 0.5, v: 0.5, ndcX: 0, ndcY: 0, vx: 0, vy: 0, tvx: 0, tvy: 0, speed: 0, px: 0, py: 0, last: 0 };
  const onMove = (e) => {
    mouse.tx = (e.clientX / innerWidth) * 2 - 1;
    mouse.ty = -((e.clientY / innerHeight) * 2 - 1);
    const now = performance.now();
    if (pointer.last) {
      const ms = Math.max(8, now - pointer.last); // floor: bursts of events can't spike the speed
      pointer.tvx = (e.clientX - pointer.px) / ms;
      pointer.tvy = -(e.clientY - pointer.py) / ms; // flowmap uv has y pointing up
    }
    pointer.px = e.clientX;
    pointer.py = e.clientY;
    pointer.last = now;
    pointer.u = e.clientX / innerWidth;
    pointer.v = 1 - e.clientY / innerHeight;
    pointer.ndcX = mouse.tx;
    pointer.ndcY = mouse.ty;
  };
  addEventListener('pointermove', onMove, { passive: true });

  const state = {
    dir: 1,
    boost: 0,
    flash: { amount: 0, color: FLASH.key },
    pulses: [-1, -1, -1, -1],
    pulseSlot: 0,
    intro: reduced ? 1 : 0,
    introStarted: reduced,
    station: -1,
    lastScroll: scrollY,
    focus: 9.5,
  };

  const camPos = INTRO_FROM.pos.clone();
  const camLook = INTRO_FROM.look.clone();
  const goalPos = new THREE.Vector3();
  const goalLook = new THREE.Vector3();
  const sections = () => [...document.querySelectorAll('[data-station]')];

  const timer = new THREE.Timer();
  timer.connect(document); // zero delta while the tab is hidden
  let raf = 0;

  function frame() {
    timer.update();
    const dt = Math.min(timer.getDelta(), 1 / 20);
    const time = timer.getElapsed();

    // Scroll → station pose, with a rest plateau at each station.
    const f = stationFromDom(sections());
    const seg = Math.min(STATIONS.length - 2, Math.floor(f));
    const t = smoother(clamp01((f - seg - 0.12) / 0.76));
    goalPos.lerpVectors(STATIONS[seg].pos, STATIONS[seg + 1].pos, t);
    goalLook.lerpVectors(STATIONS[seg].look, STATIONS[seg + 1].look, t);

    const nearest = Math.round(f);
    if (nearest !== state.station) {
      state.station = nearest;
      onStation?.(nearest);
    }

    if (state.introStarted && state.intro < 1) state.intro = Math.min(1, state.intro + dt / 2.6);
    const intro = easeOutExpo(state.intro);
    goalPos.lerpVectors(INTRO_FROM.pos, goalPos, intro);
    goalLook.lerpVectors(INTRO_FROM.look, goalLook, intro);

    mouse.x += (mouse.tx - mouse.x) * 0.05;
    mouse.y += (mouse.ty - mouse.y) * 0.05;
    goalPos.x += mouse.x * 0.55;
    goalPos.y += mouse.y * 0.32;

    const follow = reduced ? 1 : 0.07;
    camPos.lerp(goalPos, follow);
    camLook.lerp(goalLook, follow);
    camera.position.copy(camPos);
    camera.lookAt(camLook);
    state.focus = camPos.distanceTo(camLook);
    FOG_RANGE.value.set(state.focus + 7, state.focus + 38);

    // Scrolling and chunk events both speed up the byte stream.
    const scrolled = Math.abs(scrollY - state.lastScroll);
    state.lastScroll = scrollY;
    state.boost = Math.min(4, state.boost * Math.pow(0.18, dt) + scrolled * 0.004);
    state.flash.amount *= Math.pow(0.06, dt);

    for (let i = 0; i < 4; i++) {
      if (state.pulses[i] < 0) continue;
      state.pulses[i] += dt * 0.42 * state.dir;
      if (state.pulses[i] > 1 || state.pulses[i] < 0) state.pulses[i] = -1;
    }
    spine.wire.material.uniforms.uPulses.value.fromArray(state.pulses);

    // Pointer velocity eases toward the latest reading, and back to zero once
    // the cursor has been still for a moment, so the liquid settles.
    if (performance.now() - pointer.last > 40) pointer.tvx = pointer.tvy = 0;
    const k = pointer.tvx || pointer.tvy ? 0.5 : 0.1;
    pointer.vx += (pointer.tvx - pointer.vx) * k;
    pointer.vy += (pointer.tvy - pointer.vy) * k;
    const speed = Math.hypot(pointer.vx, pointer.vy);
    if (speed > 3) { pointer.vx *= 3 / speed; pointer.vy *= 3 / speed; } // cap flicks
    pointer.speed = Math.min(3, speed);

    spine.update(dt, time, state);
    gate.update(dt, time, { mouse, flash: state.flash, pointer, camera });
    particles.update(time, state.focus, pixel);
    // Full liquid on the hero lock, a subtler wake on the other stations.
    const liquid = reduced ? 0 : 1 - 0.7 * clamp01(f);
    post.render(time, 0.012 + state.boost * 0.004, { pointer, liquid, dt });

    if (!reduced) raf = requestAnimationFrame(frame);
  }
  frame();

  // Reduced motion: no render loop, just redraw the still frame on scroll.
  const onScroll = () => { cancelAnimationFrame(raf); raf = requestAnimationFrame(frame); };
  if (reduced) addEventListener('scroll', onScroll, { passive: true });

  return {
    startIntro() { state.introStarted = true; },
    setMode(mode) { state.dir = mode === 'decrypt' ? -1 : 1; },
    // One chunk authenticated: a light pulse races down the spine from the gate.
    pulse() {
      state.pulses[state.pulseSlot] = spine.gateU;
      state.pulseSlot = (state.pulseSlot + 1) % 4;
      state.boost = Math.min(4, state.boost + 0.5);
      if (reduced) frame();
    },
    flash(kind) {
      state.flash.color = FLASH[kind] ?? FLASH.key;
      state.flash.amount = 1;
      if (reduced) frame();
    },
    dispose() {
      cancelAnimationFrame(raf);
      removeEventListener('resize', resize);
      removeEventListener('pointermove', onMove);
      removeEventListener('scroll', onScroll);
      timer.dispose();
      spine.dispose();
      gate.dispose();
      particles.dispose();
      post.dispose();
      renderer.dispose();
    },
  };
}
