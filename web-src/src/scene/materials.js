import * as THREE from 'three';

export const FOG = new THREE.Color(0x050714);
// Shared by every chrome material; the scene moves it with the camera's focus
// distance so the far pull-back shot doesn't drown in fog.
export const FOG_RANGE = { value: new THREE.Vector2(16, 48) };

// Iridescent chrome: a fake studio environment reflection plus a thin-film
// colour shift on glancing angles. Cheap (no env map) but reads as liquid metal
// once bloom picks up the bright horizon band.
const vertexShader = /* glsl */ `
  varying vec3 vN;
  varying vec3 vV;
  varying vec3 vW;
  varying vec2 vUv;
  varying vec3 vLocal;
  void main() {
    vec4 w = modelMatrix * vec4(position, 1.0);
    vLocal = position;
    vW = w.xyz;
    vN = normalize(mat3(modelMatrix) * normal);
    vV = normalize(cameraPosition - w.xyz);
    vUv = uv;
    gl_Position = projectionMatrix * viewMatrix * w;
  }
`;

const fragmentShader = /* glsl */ `
  uniform float uTime;
  uniform float uFlash;
  uniform vec3 uFlashColor;
  uniform vec4 uPulses;
  uniform float uPulseOn;
  uniform float uDim;
  uniform vec3 uFog;
  uniform vec2 uFogRange;
  uniform float uRings;
  uniform float uBand;
  uniform vec2 uHit;      // cursor projected onto the lock face (local xy)
  uniform float uRipple;  // 0..1, driven by cursor speed
  varying vec3 vN;
  varying vec3 vV;
  varying vec3 vW;
  varying vec2 vUv;
  varying vec3 vLocal;

  vec3 spectral(float t) { return 0.5 + 0.5 * cos(6.28318 * (t + vec3(0.0, 0.33, 0.67))); }

  void main() {
    vec3 n = normalize(vN);
    if (!gl_FrontFacing) n = -n;
    // Machined concentric grooves: tilt the normal radially so a flat face
    // catches light in rings instead of one blown-out sheet. The grooves drift
    // and wobble slowly, and the cursor drops ripples into them like liquid metal.
    if (uRings > 0.0) {
      float rr = length(vLocal.xy);
      vec2 dir = vLocal.xy / max(rr, 1e-4);
      float wobble = sin(atan(dir.y, dir.x) * 3.0 + uTime * 0.6) * 0.9;
      n = normalize(n + vec3(dir * sin(rr * 42.0 - uTime * 1.4 + wobble) * 0.22 * uRings, 0.0));

      vec2 toHit = vLocal.xy - uHit;
      float hd = length(toHit);
      float wave = sin(hd * 24.0 - uTime * 9.0) * exp(-hd * 1.5) * uRipple;
      n = normalize(n + vec3(toHit / max(hd, 1e-4) * wave * 0.6, 0.0));
    }
    vec3 v = normalize(vV);
    float fres = pow(1.0 - max(dot(n, v), 0.0), 2.4);
    vec3 r = reflect(-v, n);

    float sky = smoothstep(-0.3, 0.9, r.y);
    vec3 env = mix(vec3(0.015, 0.02, 0.06), vec3(0.30, 0.36, 0.62), sky);
    float band = pow(max(0.0, 1.0 - abs(r.y - 0.12) * 5.0), 8.0);
    float side = pow(max(0.0, r.x), 6.0);
    vec3 film = spectral(fres * 1.25 + r.y * 0.35 + uTime * 0.025);

    vec3 col = env * 0.55;
    col += film * (0.15 + fres * 1.15);
    col += vec3(1.0, 0.97, 0.92) * (band * 1.1 + side * 0.35) * uBand;
    col *= uDim;

    if (uPulseOn > 0.5) {
      for (int i = 0; i < 4; i++) {
        float p = uPulses[i];
        if (p >= 0.0) col += vec3(0.55, 0.85, 1.0) * exp(-abs(vUv.x - p) * 260.0) * 2.6;
      }
    }

    col = mix(col, uFlashColor * 2.0, uFlash * (0.35 + fres * 0.65));
    float fog = smoothstep(uFogRange.x, uFogRange.y, length(cameraPosition - vW));
    gl_FragColor = vec4(mix(col, uFog, fog), 1.0);
  }
`;

export function chromeMaterial({ pulses = false, dim = 1, rings = 0, band = 1 } = {}) {
  return new THREE.ShaderMaterial({
    vertexShader,
    fragmentShader,
    side: THREE.DoubleSide,
    uniforms: {
      uTime: { value: 0 },
      uFlash: { value: 0 },
      uFlashColor: { value: new THREE.Color(0xbfe3ff) },
      uPulses: { value: new THREE.Vector4(-1, -1, -1, -1) },
      uPulseOn: { value: pulses ? 1 : 0 },
      uDim: { value: dim },
      uRings: { value: rings },
      uBand: { value: band },
      uHit: { value: new THREE.Vector2(99, 99) },
      uRipple: { value: 0 },
      uFog: { value: FOG },
      uFogRange: FOG_RANGE,
    },
  });
}
