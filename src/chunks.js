import * as THREE from 'three';
import { N, HALF, CHUNK, CHUNKS, clamp } from './config.js';

const LOD_STEP = [1, 2, 4, 8, 16];
const LOD_DIST = [180, 380, 720, 1300];
const lodFor = (d) => { let l = 0; while (l < 4 && d > LOD_DIST[l]) l++; return l; };

export class TerrainChunks {
  constructor(scene, material) {
    this.group = new THREE.Group();
    scene.add(this.group);
    this.material = material;
    this.chunks = [];
    this.indices = new Map();
    this.triangles = 0;
  }

  build(heights) {
    this.dispose();
    this.H = heights;
    for (let cz = 0; cz < CHUNKS; cz++) for (let cx = 0; cx < CHUNKS; cx++) {
      let min = Infinity, max = -Infinity;
      for (let j = 0; j <= CHUNK; j++) for (let i = 0; i <= CHUNK; i++) {
        const h = heights[(cz * CHUNK + j) * N + cx * CHUNK + i];
        if (h < min) min = h;
        if (h > max) max = h;
      }
      const x = cx * CHUNK - HALF, z = cz * CHUNK - HALF;
      const box = new THREE.Box3(new THREE.Vector3(x, min, z), new THREE.Vector3(x + CHUNK, max, z + CHUNK));
      const mesh = new THREE.Mesh(new THREE.BufferGeometry(), this.material);
      mesh.castShadow = mesh.receiveShadow = true;
      mesh.matrixAutoUpdate = false;
      mesh.visible = false;
      this.group.add(mesh);
      this.chunks.push({ cx, cz, box, mesh, lod: -1, want: 0, mask: -1 });
    }
  }

  /** Index buffer per (lod, mask). Mask bits: -x, +x, -z, +z neighbour is coarser. */
  index(lod, mask) {
    const key = lod * 16 + mask;
    if (this.indices.has(key)) return this.indices.get(key);
    const n = CHUNK / LOD_STEP[lod], out = [];
    const v = (i, j) => {
      if (j & 1 && ((i === 0 && mask & 1) || (i === n && mask & 2))) j--;
      if (i & 1 && ((j === 0 && mask & 4) || (j === n && mask & 8))) i--;
      return j * (n + 1) + i;
    };
    for (let j = 0; j < n; j++) for (let i = 0; i < n; i++) {
      const a = v(i, j), b = v(i + 1, j), c = v(i, j + 1), d = v(i + 1, j + 1);
      out.push(a, c, b, b, c, d);
    }
    const attr = new THREE.BufferAttribute(new Uint16Array(out), 1);
    this.indices.set(key, attr);
    return attr;
  }

  geometry(c, lod, mask) {
    const step = LOD_STEP[lod], n = CHUNK / step, H = this.H;
    const pos = new Float32Array((n + 1) ** 2 * 3), nor = new Float32Array(pos.length);
    const at = (i, j) => H[clamp(j, 0, N - 1) * N + clamp(i, 0, N - 1)];
    let k = 0;
    for (let j = 0; j <= n; j++) for (let i = 0; i <= n; i++, k += 3) {
      const gx = c.cx * CHUNK + i * step, gz = c.cz * CHUNK + j * step;
      pos[k] = gx - HALF;
      pos[k + 1] = at(gx, gz);
      pos[k + 2] = gz - HALF;
      const nx = (at(gx - 1, gz) - at(gx + 1, gz)) / 2, nz = (at(gx, gz - 1) - at(gx, gz + 1)) / 2;
      const len = Math.hypot(nx, 1, nz);
      nor[k] = nx / len; nor[k + 1] = 1 / len; nor[k + 2] = nz / len;
    }
    const g = new THREE.BufferGeometry();
    g.setAttribute('position', new THREE.BufferAttribute(pos, 3));
    g.setAttribute('normal', new THREE.BufferAttribute(nor, 3));
    g.setIndex(this.index(lod, mask));
    g.boundingBox = c.box.clone();
    g.boundingSphere = c.box.getBoundingSphere(new THREE.Sphere());
    return g;
  }

  release(geometry) {
    geometry.setIndex(null); // index buffers are shared, so keep them alive
    geometry.dispose();
  }

  update(camera) {
    if (!this.chunks.length) return;
    for (const c of this.chunks) {
      const d = c.box.distanceToPoint(camera.position);
      let l = lodFor(d);
      if (c.lod >= 0 && l > c.lod && lodFor(d * 0.9) <= c.lod) l = c.lod; // hysteresis
      c.want = l;
    }
    // Neighbours may differ by at most one level
    const get = (x, z) => (x < 0 || z < 0 || x >= CHUNKS || z >= CHUNKS ? null : this.chunks[z * CHUNKS + x]);
    const around = [[-1, 0], [1, 0], [0, -1], [0, 1]];
    for (let changed = true; changed;) {
      changed = false;
      for (const c of this.chunks) for (const [dx, dz] of around) {
        const o = get(c.cx + dx, c.cz + dz);
        if (o && c.want > o.want + 1) { c.want = o.want + 1; changed = true; }
      }
    }
    this.triangles = 0;
    for (const c of this.chunks) {
      let mask = 0;
      around.forEach(([dx, dz], bit) => {
        const o = get(c.cx + dx, c.cz + dz);
        if (o && o.want > c.want) mask |= 1 << bit;
      });
      if (c.want !== c.lod || mask !== c.mask) {
        const old = c.mesh.geometry;
        c.mesh.geometry = this.geometry(c, c.want, mask);
        c.mesh.visible = true;
        this.release(old);
        c.lod = c.want;
        c.mask = mask;
      }
      this.triangles += 2 * (CHUNK / LOD_STEP[c.lod]) ** 2;
    }
  }

  dispose() {
    for (const c of this.chunks) this.release(c.mesh.geometry);
    this.group.clear();
    this.chunks = [];
  }
}