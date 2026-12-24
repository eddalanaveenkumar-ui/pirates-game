import * as THREE from 'three/webgpu';
import { uniform, positionLocal, vec3, mix, smoothstep, clamp, max, pow, dot, normalize } from 'three/tsl';

export const sunDirection = new THREE.Vector3(-0.82, 0.42, 0.39).normalize();
export const sunColor = new THREE.Color(0xffc88a);
export const horizonColor = new THREE.Color(0xf0c9a0);

const uHorizon = uniform(horizonColor);
const uZenith = uniform(new THREE.Color(0x3f78b8));
const uSun = uniform(sunDirection);

/** Sky radiance for a world-space direction. The ocean will reflect this too. */
export function skyRadiance(direction) {
  const d = normalize(direction);
  const base = mix(uHorizon, uZenith, pow(clamp(d.y, 0.00001, 1), 0.55));
  const s = max(dot(d, uSun), 0.00001);
  const glow = vec3(1.0, 0.62, 0.28).mul(pow(s, 12).mul(0.25).add(pow(s, 350).mul(0.6)));
  const disc = vec3(1.0, 0.9, 0.7).mul(smoothstep(0.9994, 0.9997, s));
  return base.add(glow).add(disc);
}

export function createSky() {
  const material = new THREE.MeshBasicNodeMaterial({ side: THREE.BackSide, depthWrite: false });
  material.fog = false;
  material.colorNode = skyRadiance(positionLocal);
  const sky = new THREE.Mesh(new THREE.SphereGeometry(8000, 32, 16), material);
  sky.frustumCulled = false;
  sky.renderOrder = -1;
  return sky;
}