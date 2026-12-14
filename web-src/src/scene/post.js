import * as THREE from 'three';
import { EffectComposer } from 'three/addons/postprocessing/EffectComposer.js';
import { RenderPass } from 'three/addons/postprocessing/RenderPass.js';
import { UnrealBloomPass } from 'three/addons/postprocessing/UnrealBloomPass.js';
import { ShaderPass } from 'three/addons/postprocessing/ShaderPass.js';
import { FullScreenQuad } from 'three/addons/postprocessing/Pass.js';

const fullscreenVertex = /* glsl */ `
  varying vec2 vUv;
  void main() { vUv = uv; gl_Position = projectionMatrix * modelViewMatrix * vec4(position, 1.0); }
`;

// Flowmap: a small texture that remembers where the cursor moved and how fast
// (rg = velocity, b = strength). Each frame it fades, drifts along its own
// velocity (so the trail swirls like liquid) and gets a fresh stamp at the cursor.
const flowFragment = /* glsl */ `
  uniform sampler2D tMap;
  uniform vec2 uMouse;
  uniform vec2 uVelocity;
  uniform float uAspect;
  uniform float uFalloff;
  uniform float uDissipation;
  varying vec2 vUv;
  void main() {
    vec2 drift = texture2D(tMap, vUv).rg * 0.012;
    vec3 color = texture2D(tMap, vUv - drift).rgb * uDissipation;
    vec2 cursor = vUv - uMouse;
    cursor.x *= uAspect;
    vec3 stamp = vec3(uVelocity, 1.0 - pow(1.0 - min(1.0, length(uVelocity)), 3.0));
    color = mix(color, stamp, smoothstep(uFalloff, 0.0, length(cursor)));
    gl_FragColor = vec4(color, 1.0);
  }
`;

function createFlowmap(renderer, size = 128) {
  // Half-float so velocities can be negative; linear filtering smooths the 128px grid.
  const options = { type: THREE.HalfFloatType, depthBuffer: false, minFilter: THREE.LinearFilter, magFilter: THREE.LinearFilter };
  let read = new THREE.WebGLRenderTarget(size, size, options);
  let write = new THREE.WebGLRenderTarget(size, size, options);
  const material = new THREE.ShaderMaterial({
    vertexShader: fullscreenVertex,
    fragmentShader: flowFragment,
    uniforms: {
      tMap: { value: null },
      uMouse: { value: new THREE.Vector2(0.5, 0.5) },
      uVelocity: { value: new THREE.Vector2() },
      uAspect: { value: 1 },
      uFalloff: { value: 0.16 },
      uDissipation: { value: 0.96 },
    },
    depthTest: false,
    depthWrite: false,
  });
  const quad = new FullScreenQuad(material);

  // Start both targets at zero velocity (render targets begin undefined).
  const prevColor = renderer.getClearColor(new THREE.Color());
  const prevAlpha = renderer.getClearAlpha();
  renderer.setClearColor(0x000000, 1);
  for (const target of [read, write]) {
    renderer.setRenderTarget(target);
    renderer.clear();
  }
  renderer.setRenderTarget(null);
  renderer.setClearColor(prevColor, prevAlpha);

  return {
    get texture() { return read.texture; },
    update({ u, v, vx, vy, aspect, dt }) {
      const uni = material.uniforms;
      uni.tMap.value = read.texture;
      uni.uMouse.value.set(u, v);
      uni.uVelocity.value.set(vx, vy);
      uni.uAspect.value = aspect;
      uni.uDissipation.value = Math.pow(0.96, dt * 60); // same fade at 60 or 144 Hz
      renderer.setRenderTarget(write);
      quad.render(renderer);
      renderer.setRenderTarget(null);
      [read, write] = [write, read];
    },
    dispose() { read.dispose(); write.dispose(); material.dispose(); quad.dispose(); },
  };
}

const FinishShader = {
  uniforms: {
    tDiffuse: { value: null },
    tFlow: { value: null },
    uTime: { value: 0 },
    uRes: { value: new THREE.Vector2(1, 1) },
    uAberr: { value: 0.012 },
    uLiquid: { value: 1 },
  },
  vertexShader: fullscreenVertex,
  fragmentShader: /* glsl */ `
    uniform sampler2D tDiffuse;
    uniform sampler2D tFlow;
    uniform float uTime;
    uniform vec2 uRes;
    uniform float uAberr;
    uniform float uLiquid;
    varying vec2 vUv;
    float hash(vec2 p) { return fract(sin(dot(p, vec2(12.9898, 78.233))) * 43758.5453); }
    void main() {
      // Liquid: push the image along the cursor's trail...
      vec3 flow = texture2D(tFlow, vUv).rgb;
      vec2 disp = flow.rg * flow.b * 0.045 * uLiquid;
      vec2 uv = vUv - disp;

      // ...and split colour along it, like light refracting through moving glass.
      vec2 c = uv - 0.5;
      float d = length(c);
      vec2 off = c * d * uAberr + disp * 0.22;
      vec3 col = vec3(
        texture2D(tDiffuse, uv + off).r,
        texture2D(tDiffuse, uv).g,
        texture2D(tDiffuse, uv - off).b
      );

      // Faint iridescent sheen where the liquid is moving.
      float m = clamp(length(disp) * 16.0, 0.0, 1.0);
      col += (0.5 + 0.5 * cos(6.28318 * (m * 0.8 + uTime * 0.05 + vec3(0.0, 0.33, 0.67)))) * m * 0.06;

      col *= smoothstep(1.05, 0.22, length(vUv - 0.5));
      col += (hash(vUv * uRes + fract(uTime * 7.0)) - 0.5) * 0.045;
      gl_FragColor = vec4(col, 1.0);
    }
  `,
};

export function createPost(renderer, scene, camera) {
  const composer = new EffectComposer(renderer);
  composer.addPass(new RenderPass(scene, camera));
  const bloom = new UnrealBloomPass(new THREE.Vector2(1, 1), 0.72, 0.5, 0.3);
  composer.addPass(bloom);
  const finish = new ShaderPass(FinishShader);
  composer.addPass(finish);
  const flow = createFlowmap(renderer);

  return {
    setSize(w, h, dpr) {
      composer.setPixelRatio(dpr);
      composer.setSize(w, h);
      bloom.setSize(w * dpr * 0.5, h * dpr * 0.5);
      finish.uniforms.uRes.value.set(w * dpr, h * dpr);
    },
    // pointer: { u, v } in 0..1 (v up), { vx, vy } in px/ms; liquid: 0 = off, 1 = full.
    render(time, aberration, { pointer, liquid = 0, dt = 1 / 60 } = {}) {
      if (pointer && liquid > 0) flow.update({ ...pointer, aspect: innerWidth / innerHeight, dt });
      finish.uniforms.tFlow.value = flow.texture;
      finish.uniforms.uLiquid.value = liquid;
      finish.uniforms.uTime.value = time;
      finish.uniforms.uAberr.value = aberration;
      composer.render();
    },
    dispose() { composer.dispose(); bloom.dispose(); flow.dispose(); },
  };
}
