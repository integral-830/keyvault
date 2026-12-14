import * as THREE from 'three';
import { chromeMaterial } from './materials.js';

// The spine passes from behind the vault (z < 0) straight through the keyhole
// at the origin, then sways down through space. Camera stations sit along it.
const POINTS = [
  [2.2, 9.5, -9], [0.4, 3.2, -4.5], [0, 0.35, -1.6], [0, 0, 0], [0, -0.35, 1.6],
  [0.5, -3.3, 1.8], [-3, -7, 0], [-0.5, -11.5, -2.2], [3.5, -17, 0.5],
  [1.2, -22, 2.4], [-3, -27, -1], [-1, -32, -3], [2.4, -37, -1], [0, -46, 0],
].map(([x, y, z]) => new THREE.Vector3(x, y, z));

export const SPINE = new THREE.CatmullRomCurve3(POINTS, false, 'catmullrom', 0.5);

const SAMPLES = 1400;
const HEX = '0123456789abcdef';
const CHARS = 'abcdefghijklmnopqrstuvwxyz0123456789·';
const PLAIN = 'lockanyfilekeepthekeyargonaesgcmstreamvaultsealciphernoncesaltderivewrapchunk··'.split('');
const charIndex = (c) => CHARS.indexOf(c);

// Point, normal and binormal lookup along the curve so the per-frame glyph
// update is array reads instead of spline maths.
function buildLookup() {
  const frames = SPINE.computeFrenetFrames(SAMPLES, false);
  const pts = SPINE.getSpacedPoints(SAMPLES);
  return { pts, normals: frames.normals, binormals: frames.binormals };
}

// u along the spine where it crosses the keyhole (closest sample to origin).
function findGate(pts) {
  let best = 0;
  let bestD = Infinity;
  pts.forEach((p, i) => {
    const d = p.lengthSq();
    if (d < bestD) { bestD = d; best = i; }
  });
  return best / SAMPLES;
}

function glyphAtlas() {
  const size = 512;
  const cell = size / 8;
  const canvas = document.createElement('canvas');
  canvas.width = canvas.height = size;
  const ctx = canvas.getContext('2d');
  ctx.fillStyle = '#fff';
  ctx.textAlign = 'center';
  ctx.textBaseline = 'middle';
  ctx.font = `600 ${cell * 0.72}px ui-monospace, "Cascadia Mono", Consolas, monospace`;
  [...CHARS].forEach((c, i) => {
    ctx.fillText(c, (i % 8) * cell + cell / 2, Math.floor(i / 8) * cell + cell / 2 + 2);
  });
  const tex = new THREE.CanvasTexture(canvas);
  tex.minFilter = THREE.LinearMipmapLinearFilter;
  tex.anisotropy = 4;
  return tex;
}

const glyphVertex = /* glsl */ `
  attribute vec3 aCenter;
  attribute float aGlyph;
  attribute vec3 aColor;
  attribute float aAlpha;
  attribute float aScale;
  uniform float uSize;
  uniform float uFar;
  varying vec2 vUv;
  varying vec3 vColor;
  varying float vAlpha;
  void main() {
    vec4 mv = modelViewMatrix * vec4(aCenter, 1.0);
    mv.xy += position.xy * uSize * aScale;
    float col = mod(aGlyph, 8.0);
    float row = floor(aGlyph / 8.0);
    vUv = (vec2(col, 7.0 - row) + uv) / 8.0;
    vColor = aColor;
    vAlpha = aAlpha * smoothstep(uFar, uFar * 0.3, -mv.z);
    gl_Position = projectionMatrix * mv;
  }
`;

const glyphFragment = /* glsl */ `
  uniform sampler2D uAtlas;
  varying vec2 vUv;
  varying vec3 vColor;
  varying float vAlpha;
  void main() {
    float a = texture2D(uAtlas, vUv).a;
    if (a < 0.03) discard;
    gl_FragColor = vec4(vColor, a * vAlpha);
  }
`;

const PLAIN_COLOR = new THREE.Color(0x9fb4ff);
const CIPHER_COLOR = new THREE.Color(0xffd27a);
const FLASH_COLOR = new THREE.Color(0xffffff);

export function createSpine(scene, { glyphCount = 560 } = {}) {
  const lut = buildLookup();
  const gateU = findGate(lut.pts);

  const wire = new THREE.Mesh(new THREE.TubeGeometry(SPINE, 1100, 0.07, 14, false), chromeMaterial({ pulses: true }));
  scene.add(wire);

  // A thinner strand twisting around the main wire: reads as a braided cable.
  const twist = [];
  for (let i = 0; i <= 700; i++) {
    const k = Math.round((i / 700) * SAMPLES);
    const a = (i / 700) * Math.PI * 46;
    twist.push(lut.pts[k].clone()
      .addScaledVector(lut.normals[k], Math.cos(a) * 0.2)
      .addScaledVector(lut.binormals[k], Math.sin(a) * 0.2));
  }
  const strand = new THREE.Mesh(
    new THREE.TubeGeometry(new THREE.CatmullRomCurve3(twist), 2400, 0.018, 6, false),
    chromeMaterial({ dim: 0.7 }),
  );
  scene.add(strand);

  // Glyph stream: instanced billboards orbiting the wire.
  const base = new THREE.PlaneGeometry(1, 1);
  const geo = new THREE.InstancedBufferGeometry();
  geo.index = base.index;
  geo.setAttribute('position', base.getAttribute('position'));
  geo.setAttribute('uv', base.getAttribute('uv'));
  geo.instanceCount = glyphCount;

  const center = new Float32Array(glyphCount * 3);
  const glyph = new Float32Array(glyphCount);
  const color = new Float32Array(glyphCount * 3);
  const alpha = new Float32Array(glyphCount);
  const scale = new Float32Array(glyphCount);
  const attr = (arr, n) => new THREE.InstancedBufferAttribute(arr, n).setUsage(THREE.DynamicDrawUsage);
  geo.setAttribute('aCenter', attr(center, 3));
  geo.setAttribute('aGlyph', attr(glyph, 1));
  geo.setAttribute('aColor', attr(color, 3));
  geo.setAttribute('aAlpha', attr(alpha, 1));
  geo.setAttribute('aScale', attr(scale, 1));

  const glyphs = Array.from({ length: glyphCount }, () => ({
    u: Math.random(),
    angle: Math.random() * Math.PI * 2,
    radius: 0.16 + Math.random() * 0.42,
    spin: (Math.random() - 0.5) * 0.8,
    speed: 0.006 + Math.random() * 0.01,
    plain: charIndex(PLAIN[(Math.random() * PLAIN.length) | 0]),
    hex: charIndex(HEX[(Math.random() * 16) | 0]),
    side: null,
    flash: 0,
  }));

  const material = new THREE.ShaderMaterial({
    vertexShader: glyphVertex,
    fragmentShader: glyphFragment,
    uniforms: { uAtlas: { value: glyphAtlas() }, uSize: { value: 0.16 }, uFar: { value: 40 } },
    transparent: true,
    depthWrite: false,
    blending: THREE.AdditiveBlending,
  });
  const stream = new THREE.Mesh(geo, material);
  stream.frustumCulled = false;
  scene.add(stream);

  const tmp = new THREE.Vector3();
  const tmpColor = new THREE.Color();

  // dir: +1 encrypt (plaintext → cipher downstream), -1 decrypt (reverse).
  function update(dt, time, { dir, boost, focus }) {
    material.uniforms.uFar.value = focus + 32;
    // Glyphs scale up with distance so the far shot still reads as a stream.
    material.uniforms.uSize.value = 0.16 * Math.max(1, focus / 10);
    for (let i = 0; i < glyphCount; i++) {
      const g = glyphs[i];
      g.u += dir * g.speed * dt * (1 + boost);
      if (g.u > 1) g.u -= 1;
      if (g.u < 0) g.u += 1;
      g.angle += g.spin * dt;

      // Funnel into the keyhole: orbit radius collapses near the gate.
      const near = Math.min(1, Math.abs(g.u - gateU) / 0.035);
      const r = g.radius * (0.12 + 0.88 * near * near);
      const k = Math.min(SAMPLES, Math.round(g.u * SAMPLES));
      tmp.copy(lut.pts[k])
        .addScaledVector(lut.normals[k], Math.cos(g.angle) * r)
        .addScaledVector(lut.binormals[k], Math.sin(g.angle) * r);
      center[i * 3] = tmp.x;
      center[i * 3 + 1] = tmp.y;
      center[i * 3 + 2] = tmp.z;

      const downstream = dir > 0 ? g.u > gateU : g.u < gateU;
      if (g.side !== null && g.side !== downstream) g.flash = 1;
      g.side = downstream;
      g.flash = Math.max(0, g.flash - dt * 2.2);

      // Downstream of the gate in encrypt mode = ciphertext, and vice versa.
      const cipher = downstream === dir > 0;
      if (Math.random() < 0.006) g.hex = charIndex(HEX[(Math.random() * 16) | 0]);
      glyph[i] = cipher ? g.hex : g.plain;

      tmpColor.copy(cipher ? CIPHER_COLOR : PLAIN_COLOR).lerp(FLASH_COLOR, g.flash);
      color[i * 3] = tmpColor.r;
      color[i * 3 + 1] = tmpColor.g;
      color[i * 3 + 2] = tmpColor.b;
      alpha[i] = (cipher ? 0.95 : 0.55) + g.flash * 0.6 + boost * 0.12;
      scale[i] = 1 + g.flash * 1.4 + Math.sin(time * 3 + i) * 0.06;
    }
    for (const name of ['aCenter', 'aGlyph', 'aColor', 'aAlpha', 'aScale']) geo.getAttribute(name).needsUpdate = true;
    wire.material.uniforms.uTime.value = time;
    strand.material.uniforms.uTime.value = time;
  }

  function dispose() {
    for (const m of [wire, strand, stream]) {
      m.geometry.dispose();
      m.material.dispose();
    }
    material.uniforms.uAtlas.value.dispose();
    base.dispose();
  }

  return { update, dispose, wire, gateU };
}
