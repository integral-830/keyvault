import * as THREE from 'three';

// Bokeh field: points grow and fade with distance from the camera's focus
// plane (a cheap depth-of-field), with a brighter rim like real lens bokeh.
const vertexShader = /* glsl */ `
  attribute float aSize;
  attribute float aSeed;
  attribute vec3 aColor;
  uniform float uTime;
  uniform float uFocus;
  uniform float uPixel;
  varying vec3 vColor;
  varying float vAlpha;
  void main() {
    vec3 p = position;
    p.y += sin(uTime * 0.18 + aSeed * 6.2831) * 0.6;
    p.x += cos(uTime * 0.13 + aSeed * 12.0) * 0.4;
    vec4 mv = modelViewMatrix * vec4(p, 1.0);
    float depth = -mv.z;
    float coc = abs(depth - uFocus);
    gl_PointSize = aSize * (1.0 + coc * 0.32) * uPixel / max(depth, 0.1);
    vAlpha = clamp(1.25 / (1.0 + coc * 0.5), 0.05, 1.0) * smoothstep(64.0, 22.0, depth) * smoothstep(0.4, 2.0, depth);
    vColor = aColor;
    gl_Position = projectionMatrix * mv;
  }
`;

const fragmentShader = /* glsl */ `
  varying vec3 vColor;
  varying float vAlpha;
  void main() {
    float d = length(gl_PointCoord - 0.5);
    if (d > 0.5) discard;
    float disc = smoothstep(0.5, 0.4, d);
    float rim = smoothstep(0.28, 0.47, d) * 0.6 + 0.55;
    gl_FragColor = vec4(vColor * rim, disc * vAlpha);
  }
`;

const BLUES = [0x4f7dff, 0x7fb0ff, 0xb8d4ff].map((c) => new THREE.Color(c));
const GOLDS = [0xffd27a, 0xffb347, 0xfff1c4].map((c) => new THREE.Color(c));

export function createParticles(scene, { count = 2600 } = {}) {
  const pos = new Float32Array(count * 3);
  const size = new Float32Array(count);
  const seed = new Float32Array(count);
  const color = new Float32Array(count * 3);
  const c = new THREE.Color();

  for (let i = 0; i < count; i++) {
    const x = (Math.random() - 0.5) * 34;
    pos[i * 3] = x;
    pos[i * 3 + 1] = 14 - Math.random() * 66;
    pos[i * 3 + 2] = (Math.random() - 0.6) * 30;
    size[i] = 0.03 + Math.random() ** 3 * 0.16;
    seed[i] = Math.random();
    // Cool on the left, warm on the right, with a soft cross-over band.
    const warm = Math.random() < THREE.MathUtils.smoothstep(x, -6, 6);
    const pool = warm ? GOLDS : BLUES;
    c.copy(pool[(Math.random() * pool.length) | 0]);
    if (Math.random() < 0.08) c.set(0xffffff);
    color[i * 3] = c.r;
    color[i * 3 + 1] = c.g;
    color[i * 3 + 2] = c.b;
  }

  const geo = new THREE.BufferGeometry();
  geo.setAttribute('position', new THREE.BufferAttribute(pos, 3));
  geo.setAttribute('aSize', new THREE.BufferAttribute(size, 1));
  geo.setAttribute('aSeed', new THREE.BufferAttribute(seed, 1));
  geo.setAttribute('aColor', new THREE.BufferAttribute(color, 3));

  const material = new THREE.ShaderMaterial({
    vertexShader,
    fragmentShader,
    uniforms: { uTime: { value: 0 }, uFocus: { value: 9 }, uPixel: { value: 600 } },
    transparent: true,
    depthWrite: false,
    blending: THREE.AdditiveBlending,
  });
  const points = new THREE.Points(geo, material);
  points.frustumCulled = false;
  scene.add(points);

  return {
    update(time, focus, pixel) {
      material.uniforms.uTime.value = time;
      material.uniforms.uFocus.value = focus;
      material.uniforms.uPixel.value = pixel;
    },
    dispose() { geo.dispose(); material.dispose(); },
  };
}
