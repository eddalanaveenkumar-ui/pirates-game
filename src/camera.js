import * as THREE from 'three';
import { OrbitControls } from 'three/addons/controls/OrbitControls.js';
import { HALF, MAX_WALK_DEG, clamp } from './config.js';
import { getHeightAt, sites } from './world.js';

const EYE = 1.8;
const MAX_GRADE = Math.tan((MAX_WALK_DEG * Math.PI) / 180);

export class CameraRig {
  constructor(dom) {
    this.camera = new THREE.PerspectiveCamera(55, innerWidth / innerHeight, 1, 14000);
    this.camera.position.set(850, 650, 1250);
    this.orbit = new OrbitControls(this.camera, dom);
    this.orbit.target.set(0, 30, 0);
    this.orbit.enableDamping = true;
    this.orbit.maxPolarAngle = Math.PI * 0.49;
    this.orbit.minDistance = 15;
    this.orbit.maxDistance = 3500;
    this.walking = false;
    this.firstPerson = false;
    this.moving = false;
    this.moveSpeed = 0;
    this.cameraSnap = true;
    this.pos = new THREE.Vector3();
    this.yaw = 0;
    this.pitch = 0;
    this.keys = new Set();
    this.saved = new THREE.Vector3();

    addEventListener('keydown', (e) => this.keys.add(e.code));
    addEventListener('keyup', (e) => this.keys.delete(e.code));
    addEventListener('blur', () => this.keys.clear());
    dom.addEventListener('click', () => { if (this.walking) dom.requestPointerLock(); });
    addEventListener('mousemove', (e) => {
      if (!this.walking) return;
      const dragging = !this.firstPerson && (e.buttons & 1);
      if (document.pointerLockElement !== dom && !dragging) return;
      this.yaw -= e.movementX * 0.0022;
      this.pitch = clamp(this.pitch - e.movementY * 0.0022, -1.45, 1.45);
    });
  }

  setWalk(on) {
    if (on === this.walking || !sites.port) return;
    this.walking = on;
    this.orbit.enabled = !on;
    if (on) {
      this.saved.copy(this.camera.position);
      this.firstPerson = false;
      this.cameraSnap = true;
      this.respawn();
    } else {
      document.exitPointerLock();
      this.camera.position.copy(this.saved);
      this.moving = false;
      this.moveSpeed = 0;
    }
    this.camera.near = on ? 0.15 : 1;
    this.camera.updateProjectionMatrix();
  }

  respawn() {
    const p = sites.port, v = sites.volcano;
    const dx = v.x - p.x, dz = v.z - p.z, length = Math.hypot(dx, dz) || 1;
    // Spawn at the forest edge of the port clearing, not in the bare centre.
    const x = p.x + dx / length * 120, z = p.z + dz / length * 120;
    this.pos.set(x, getHeightAt(x, z), z);
    this.yaw = Math.atan2(p.x - v.x, p.z - v.z);
    this.pitch = 0.08;
  }

  canStep(dx, dz) {
    const len = Math.hypot(dx, dz);
    if (len < 1e-6) return false;
    const h0 = getHeightAt(this.pos.x, this.pos.z);
    const h1 = getHeightAt(this.pos.x + (dx / len) * 0.6, this.pos.z + (dz / len) * 0.6);
    return Math.abs(h1 - h0) / 0.6 <= MAX_GRADE && (h1 > -1.2 || h1 > h0);
  }

  update(dt) {
    if (!this.walking) { this.orbit.update(); this.moving = false; this.moveSpeed = 0; return; }
    const k = (a, b) => (this.keys.has(a) || this.keys.has(b) ? 1 : 0);
    const f = k('KeyW', 'ArrowUp') - k('KeyS', 'ArrowDown');
    const s = k('KeyD', 'ArrowRight') - k('KeyA', 'ArrowLeft');
    const oldX = this.pos.x, oldZ = this.pos.z;
    if (f || s) {
      const speed = (k('ShiftLeft', 'ShiftRight') ? 14 : 4.5) * dt / Math.hypot(f, s);
      const sin = Math.sin(this.yaw), cos = Math.cos(this.yaw);
      let dx = (-sin * f + cos * s) * speed, dz = (-cos * f - sin * s) * speed;
      if (!this.canStep(dx, dz)) {          // try sliding along one axis
        if (this.canStep(dx, 0)) dz = 0;
        else if (this.canStep(0, dz)) dx = 0;
        else dx = dz = 0;
      }
      this.pos.x = clamp(this.pos.x + dx, -HALF + 2, HALF - 2);
      this.pos.z = clamp(this.pos.z + dz, -HALF + 2, HALF - 2);
    }
    this.pos.y = getHeightAt(this.pos.x, this.pos.z);
    this.moveSpeed = dt > 0 ? Math.hypot(this.pos.x - oldX, this.pos.z - oldZ) / dt : 0;
    this.moving = this.moveSpeed > .05;
    if (this.firstPerson) {
      this.camera.position.set(this.pos.x, this.pos.y + EYE, this.pos.z);
      this.camera.rotation.set(this.pitch, this.yaw, 0, 'YXZ');
      this.cameraSnap = true;
      return;
    }

    // Third-person pirate view. The camera follows behind the avatar while
    // preserving the same yaw/pitch controls as first-person walking.
    const forward = new THREE.Vector3(-Math.sin(this.yaw), 0, -Math.cos(this.yaw));
    const target = new THREE.Vector3(this.pos.x, this.pos.y + 1.25, this.pos.z).addScaledVector(forward, 1.2);
    target.y += Math.sin(this.pitch) * 3;
    const desired = new THREE.Vector3(this.pos.x, this.pos.y + 2.5, this.pos.z).addScaledVector(forward, -5.2);
    desired.y += Math.sin(this.pitch) * 1.5;
    desired.y = Math.max(desired.y, getHeightAt(desired.x, desired.z) + .55);
    if (this.cameraSnap) { this.camera.position.copy(desired); this.cameraSnap = false; }
    else this.camera.position.lerp(desired, 1 - Math.exp(-dt * 12));
    this.camera.lookAt(target);
  }

  /** Point and radius that the shadow map should cover. */
  shadowFocus() {
    if (this.walking) return { point: this.pos, radius: 120 };
    const dist = this.camera.position.distanceTo(this.orbit.target);
    return { point: this.orbit.target, radius: clamp(dist * 0.8, 120, 1100) };
  }
}