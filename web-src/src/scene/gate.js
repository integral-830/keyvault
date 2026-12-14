import * as THREE from 'three';
import { chromeMaterial } from './materials.js';

// Keyhole outline centred on the origin, so the spine (which passes through
// x=0, y=0) threads straight through its round top.
function keyholePath() {
  const r = 0.42;
  const halfNeck = 0.16;
  const join = -Math.sqrt(r * r - halfNeck * halfNeck); // y where the stem meets the circle
  const a0 = Math.atan2(join, halfNeck);
  const a1 = Math.atan2(join, -halfNeck) + Math.PI * 2;
  const p = new THREE.Path();
  p.moveTo(-0.3, -1.15);
  p.lineTo(0.3, -1.15);
  p.lineTo(halfNeck, join);
  p.absarc(0, 0, r, a0, a1, false);
  p.lineTo(-0.3, -1.15);
  return p;
}

const streakVertex = /* glsl */ `
  varying vec2 vUv;
  void main() { vUv = uv; gl_Position = projectionMatrix * modelViewMatrix * vec4(position, 1.0); }
`;
const streakFragment = /* glsl */ `
  uniform float uI;
  varying vec2 vUv;
  void main() {
    float y = abs(vUv.y - 0.5) * 2.0;
    float x = abs(vUv.x - 0.5) * 2.0;
    float a = exp(-y * 9.0) * pow(1.0 - x, 2.0) * uI;
    gl_FragColor = vec4(vec3(0.72, 0.84, 1.0) * a, a);
  }
`;

export function createGate(scene) {
  const group = new THREE.Group();
  scene.add(group);

  const ringMat = chromeMaterial();
  const discMat = chromeMaterial({ dim: 0.7, rings: 1, band: 0.35 });

  const ring = new THREE.Mesh(new THREE.TorusGeometry(2.05, 0.085, 40, 240), ringMat);
  const inner = new THREE.Mesh(new THREE.TorusGeometry(1.74, 0.016, 12, 200), ringMat);

  const shape = new THREE.Shape();
  shape.absarc(0, 0, 1.5, 0, Math.PI * 2, false);
  shape.holes.push(keyholePath());
  const discGeo = new THREE.ExtrudeGeometry(shape, {
    depth: 0.14, bevelEnabled: true, bevelThickness: 0.04, bevelSize: 0.035, bevelSegments: 5, curveSegments: 96,
  });
  discGeo.translate(0, 0, -0.07);
  const disc = new THREE.Mesh(discGeo, discMat);

  group.add(ring, inner, disc);

  const streak = new THREE.Mesh(
    new THREE.PlaneGeometry(16, 0.9),
    new THREE.ShaderMaterial({
      vertexShader: streakVertex,
      fragmentShader: streakFragment,
      uniforms: { uI: { value: 0.55 } },
      transparent: true,
      depthWrite: false,
      blending: THREE.AdditiveBlending,
    }),
  );
  streak.position.set(0.6, -0.4, 0.6);
  streak.rotation.z = -0.1;
  scene.add(streak);

  const flashColor = new THREE.Color();

  // Cursor → point on the lock face, so ripples start where the pointer is.
  const raycaster = new THREE.Raycaster();
  const face = new THREE.Plane();
  const normal = new THREE.Vector3();
  const hit = new THREE.Vector3();
  const ndc = new THREE.Vector2();
  let ripple = 0;

  function update(dt, time, { mouse, flash, pointer, camera }) {
    group.rotation.y += (mouse.x * 0.28 - group.rotation.y) * 0.06;
    group.rotation.x += (-mouse.y * 0.16 + Math.sin(time * 0.5) * 0.03 - group.rotation.x) * 0.06;
    ring.rotation.z = time * 0.05;
    inner.rotation.z = -time * 0.08;
    for (const m of [ringMat, discMat]) {
      m.uniforms.uTime.value = time;
      m.uniforms.uFlash.value = flash.amount;
      m.uniforms.uFlashColor.value = flashColor.set(flash.color);
    }

    group.updateMatrixWorld();
    normal.set(0, 0, 1).applyQuaternion(group.quaternion);
    face.setFromNormalAndCoplanarPoint(normal, group.position);
    raycaster.setFromCamera(ndc.set(pointer.ndcX, pointer.ndcY), camera);
    if (raycaster.ray.intersectPlane(face, hit)) {
      group.worldToLocal(hit);
      discMat.uniforms.uHit.value.lerp(hit, 0.2); // Vector2.lerp reads only x/y
    }
    // Faster cursor → stronger ripple; it settles back to a calm surface in ~1s.
    ripple = Math.min(1, ripple * Math.pow(0.2, dt) + pointer.speed * dt * 2.2);
    discMat.uniforms.uRipple.value = ripple;
    streak.material.uniforms.uI.value = 0.5 + flash.amount * 1.2 + Math.sin(time * 0.7) * 0.06;
  }

  function dispose() {
    for (const m of [ring, inner, disc, streak]) m.geometry.dispose();
    ringMat.dispose();
    discMat.dispose();
    streak.material.dispose();
  }

  return { update, dispose };
}
