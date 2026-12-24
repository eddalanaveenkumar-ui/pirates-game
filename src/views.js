import * as THREE from 'three/webgpu';
import { getHeightAt, sites } from './world.js';

export const STYLES = ['Eye level', 'Along the shore', 'From the surf', 'Aerial'];

export function createViews(rig) {
  let beaches = [];
  const state = { beach: 0, style: 0 };

  /** Direction from land to sea, from the terrain gradient. */
  function seaward(x, z, fallback) {
    const n = new THREE.Vector2(
      getHeightAt(x - 15, z) - getHeightAt(x + 15, z),
      getHeightAt(x, z - 15) - getHeightAt(x, z + 15));
    return n.length() > 0.05 ? n.normalize() : fallback;
  }

  function findShore(x, z, dir) {
    for (let i = 0; i < 400; i++, x += dir.x, z += dir.y)
      if (getHeightAt(x, z) < 0) return { x, z, n: seaward(x, z, dir) };
    return null;
  }

  function refresh() {
    beaches = [];
    ['West cove', 'East cove', 'North cove'].forEach((name, i) => {
      const c = sites.coves[i];
      const dir = new THREE.Vector2(c.x - c.beach.x, c.z - c.beach.z).normalize();
      const s = findShore(c.beach.x, c.beach.z, dir);
      if (s) beaches.push({ name, ...s });
    });
    const open = [];
    for (let a = 0; a < Math.PI * 2; a += 0.05) {
      const dir = new THREE.Vector2(Math.cos(a), Math.sin(a));
      let r = 1010;
      while (r > 200 && getHeightAt(dir.x * r, dir.y * r) < 0) r -= 2;
      const x = dir.x * r, z = dir.y * r, n = seaward(x, z, dir);
      const rise = Math.max(...[10, 25, 40].map((d) => getHeightAt(x - n.x * d, z - n.y * d)));
      open.push({ x, z, n, rise });
    }
    open.sort((a, b) => a.rise - b.rise);
    let count = 0;
    for (const s of open) {
      if (count === 2) break;
      if (beaches.some((b) => Math.hypot(b.x - s.x, b.z - s.z) < 350)) continue;
      beaches.push({ name: `Open beach ${++count}`, ...s });
    }
    state.beach %= beaches.length;
  }

  function show() {
    if (!beaches.length) return;
    const b = beaches[state.beach], n = b.n;
    const at = (sea, side, y) => new THREE.Vector3(
      b.x + n.x * sea - n.y * side, y, b.z + n.y * sea + n.x * side);
    const ground = (sea, side, above) => {
      const v = at(sea, side, 0);
      v.y = Math.max(getHeightAt(v.x, v.z), 0) + above;
      return v;
    };
    let pos, target;
    if (state.style === 0) {
      // Open on the forest itself, with the shore just behind the viewer.
      // The other camera styles still provide the ocean and beach showcases.
      pos = ground(-32, -18, 2.8); target = ground(-105, 24, 3.5);
    }
    else if (state.style === 1) { pos = ground(-5, -28, 3); target = at(14, 15, 0.5); }
    else if (state.style === 2) { pos = at(55, 25, 3.5); target = at(0, -8, 1); }
    else { pos = ground(-60, 0, 45); target = at(45, 0, 0); }
    rig.camera.position.copy(pos);
    rig.orbit.target.copy(target);
    rig.orbit.minDistance = 4;
    rig.camera.near = 0.3;
    rig.camera.updateProjectionMatrix();
    rig.orbit.update();
  }

  return { state, refresh, show, list: () => beaches.map((b) => b.name) };
}