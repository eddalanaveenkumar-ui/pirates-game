import * as THREE from 'three/webgpu';
import {
  attribute, float, uniform, vec3, vec4,
  positionLocal, sin, cos, texture, uv,
} from 'three/tsl';
import { N, HALF, SIZE, clamp, smoothstep, sampleHeight } from './config.js';
import { createNoise, mulberry32 } from './noise.js';
import {
  TREE_MODELS, TREE_SPECIES, buildTreeGeometry, barkTexture, leafTexture,
} from './tree-models.js';

const TAU = Math.PI * 2;
const UP = new THREE.Vector3(0, 1, 0);
const V = (x = 0, y = 0, z = 0) => new THREE.Vector3(x, y, z);
const NEUTRAL_LEAVES = ['#ffffff', '#f5f5f5', '#e8e8e8'];
const COLOR_EXCEPTIONS = new Set([
  'Red Maple', 'Cherry Blossom', 'Jacaranda', 'Golden Ginkgo', 'Scarlet Oak', 'Sugar Maple',
  'Japanese Maple', 'Norway Maple', 'Copper Beech', 'Zelkova', 'Quaking Aspen', 'Golden Willow',
  'Weeping Cherry', 'Wisteria Tree', 'White Cherry', 'Pear Blossom', 'Flame Tree', 'Silk Tree',
  'Eucalyptus', 'Juniper Elder', 'Blue Spruce', 'Autumn Larch', 'Bald Cypress',
]);

/* --------------------------------------------------------------------------
   Grass clumps adapted from the supplied grass reference. The high LOD has
   folded blades and seed heads; distant LODs use fewer, wider blades.
   -------------------------------------------------------------------------- */
const GRASS_SPECIES = [
  { name: 'Perennial ryegrass', h: .28, w: .014, n: 18, r: .20, bend: 1, base: '#173b12', tip: '#6f9f35', weight: 1.5, wet: .6 },
  { name: 'Tall fescue', h: .42, w: .015, n: 15, r: .17, bend: .9, base: '#213b0e', tip: '#789f35', weight: 1.1, wet: .5, head: 'spike' },
  { name: 'Bermuda grass', h: .16, w: .012, n: 20, r: .22, bend: 1.5, base: '#33501a', tip: '#91b44a', weight: 1.2, wet: .3 },
  { name: 'Meadow foxtail', h: .56, w: .012, n: 12, r: .14, bend: .7, base: '#2a4a14', tip: '#8cab48', weight: .5, wet: .8, head: 'spike' },
  { name: 'Wild oat', h: .62, w: .011, n: 10, r: .14, bend: .8, base: '#354c18', tip: '#9caf4c', weight: .35, wet: .25, head: 'panicle' },
  { name: 'Sedge', h: .38, w: .015, n: 18, r: .17, bend: 1.5, base: '#17360f', tip: '#6b9430', weight: .8, wet: .95 },
  { name: 'Meadow tussock', h: .32, w: .014, n: 18, r: .20, bend: 1.8, base: '#2c4b18', tip: '#7c9e3c', weight: .8, wet: .1 },
  { name: 'Creeping groundcover', h: .20, w: .018, n: 22, r: .25, bend: 1.2, base: '#24451a', tip: '#659438', weight: 1.4, wet: .9 },
];

// All grass cells are surveyed during the initial load. The compact field is
// shared by the three render LODs; only nearby cells are instantiated.
const GRASS_PRELOAD = {
  spacing: .32, chunkSize: 32, steps: [1, 2, 6],
  radii: [18, 48, 110], inners: [0, 16, 46],
};

function makeGrassClump(spec, index, lod) {
  const rand = mulberry32(9000 + index * 101 + lod * 17);
  const rr = (a, b) => a + (b - a) * rand();
  const pos = [], nor = [], col = [], data = [], idx = [];
  const base = new THREE.Color(spec.base), tip = new THREE.Color(spec.tip);
  const headColor = new THREE.Color('#8fa34e'), dry = new THREE.Color('#6f8738');
  const blades = lod === 2 ? Math.max(4, Math.ceil(spec.n * .18)) : lod ? Math.ceil(spec.n * .35) : Math.max(12, spec.n);
  const segments = lod === 2 ? 1 : lod ? 2 : 3;
  const across = lod ? [-1, 1] : [-1, 0, 1];
  const widthMul = lod === 2 ? 4.2 : lod ? 3.1 : 1.65;
  const vert = (p, n, c, u, t, phase) => {
    pos.push(p.x, p.y, p.z); nor.push(n.x, n.y, n.z);
    col.push(c.r, c.g, c.b); data.push(t * t, t, phase, 0);
    return pos.length / 3 - 1;
  };
  const spikelet = (p, direction, length, width, phase) => {
    let side = direction.clone().cross(UP);
    if (side.lengthSq() < .0001) side = V(1, 0, 0);
    side.normalize();
    const normal = side.clone().cross(direction).normalize().lerp(UP, .5).normalize();
    const mid = p.clone().addScaledVector(direction, length * .5);
    const a = vert(p, normal, headColor, 0, 1, phase);
    const b = vert(mid.clone().addScaledVector(side, width), normal, headColor, 1, 1, phase);
    const c = vert(p.clone().addScaledVector(direction, length), normal, headColor, 0, 1, phase);
    const d = vert(mid.clone().addScaledVector(side, -width), normal, headColor, -1, 1, phase);
    idx.push(a, b, c, a, c, d);
  };
  const strand = (isStem) => {
    const az = rr(0, TAU), radius = Math.sqrt(rand()) * spec.r;
    const direction = V(Math.cos(az), 0, Math.sin(az));
    const length = isStem ? spec.h * rr(1.15, 1.5) : spec.h * rr(.55, 1.2);
    const lean = isStem ? rr(0, .2) : rr(.05, .55), bend = isStem ? rr(.1, .4) : spec.bend * rr(.5, 1.4);
    const width = (isStem ? spec.w * .3 : spec.w * rr(.75, 1.25)) * widthMul;
    const twist = rr(-1.6, 1.6), phase = rand();
    const dead = !isStem && rand() < .025, shade = rr(.86, 1.14);
    const p = V(direction.x * radius, -.01, direction.z * radius);
    let previous = null; const points = [];
    for (let i = 0; i <= segments; i++) {
      const t = i / segments, theta = lean + bend * Math.pow(t, 1.5);
      const tangent = direction.clone().multiplyScalar(Math.sin(theta)).addScaledVector(UP, Math.cos(theta));
      if (i > 0) p.addScaledVector(tangent, length / segments);
      points.push({ p: p.clone(), tan: tangent });
      const side = V(-direction.z, 0, direction.x).applyAxisAngle(tangent, twist * t);
      const face = side.clone().cross(tangent).normalize();
      const w = width * (isStem ? 1 - t * .5 : (1 - Math.pow(t, 2.2)) * (.6 + .4 * Math.min(1, t * 4)));
      const c = base.clone().lerp(tip, Math.pow(t, .9));
      if (dead) c.lerp(dry, .65);
      c.multiplyScalar(shade * (.58 + .42 * Math.min(1, t * 1.8)));
      const ring = across.map((u) => {
        const v = p.clone().addScaledVector(side, u * w);
        if (u === 0) v.addScaledVector(face, -w * .5);
        const n = face.clone().addScaledVector(side, u * .6).lerp(UP, .35).normalize();
        return vert(v, n, c, u, t, phase);
      });
      if (previous) for (let k = 0; k < ring.length - 1; k++)
        idx.push(previous[k], previous[k + 1], ring[k], previous[k + 1], ring[k + 1], ring[k]);
      previous = ring;
    }
    if (!isStem || !spec.head) return;
    const end = points[points.length - 1], count = lod ? 3 : 8;
    for (let i = 0; i < count; i++) {
      const f = i / count, q = end.p.clone().addScaledVector(end.tan, -f * length * .18);
      const d = V(rr(-1, 1), rr(-.2, 1), rr(-1, 1)).normalize().lerp(end.tan, .5).normalize();
      spikelet(q, d, .018 + spec.h * .025, .0025, phase);
    }
  };
  for (let i = 0; i < blades; i++) strand(false);
  if (spec.head && lod < 2) for (let i = 0; i < (lod ? 1 : 2); i++) strand(true);
  const g = new THREE.BufferGeometry();
  g.setAttribute('position', new THREE.Float32BufferAttribute(pos, 3));
  g.setAttribute('normal', new THREE.Float32BufferAttribute(nor, 3));
  g.setAttribute('color', new THREE.Float32BufferAttribute(col, 3));
  g.setAttribute('aWind', new THREE.Float32BufferAttribute(data, 4));
  g.setIndex(idx); g.computeBoundingSphere();
  return g;
}

function cellRandom(i, j, k, salt) {
  let h = Math.imul(i, 374761393) + Math.imul(j, 668265263) + Math.imul(k + 1, 1274126177) + salt;
  h = Math.imul(h ^ (h >>> 13), 1274126177);
  return ((h ^ (h >>> 16)) >>> 0) / 4294967296;
}

/* --------------------------------------------------------------------------
   Vegetation system: shared model geometries, three tree LODs, camera-aware
   instancing, and world-aligned grass LODs.
   -------------------------------------------------------------------------- */
export class Vegetation {
  constructor(scene) {
    this.group = new THREE.Group(); this.treeGroup = new THREE.Group(); this.grassGroup = new THREE.Group();
    this.group.add(this.treeGroup, this.grassGroup); scene.add(this.group);
    this.settings = { trees: true, grass: true, density: 1, wind: 1 };
    this.uniforms = { uTime: uniform(0), uWind: uniform(1), uDir: uniform(new THREE.Vector2(1, .35)) };
    this.data = null; this.grassCenter = new THREE.Vector2(Infinity, Infinity); this.treeCenter = new THREE.Vector2(Infinity, Infinity);
    this.treeGeometries = new Map(); this.treeMaterials = new Map(); this.barkTextures = new Map(); this.leafTextures = new Map();
    this.grassGeometries = GRASS_SPECIES.map((s, i) => [0, 1, 2].map((lod) => makeGrassClump(s, i, lod)));
    this.grassMeshes = new Map();
    this.grassItemPool = [0, 1, 2].map(() => GRASS_SPECIES.map(() => []));
    this.grassMaterial = this.makeGrassMaterial();
    this.solidLeafMaterial = this.makeWindMaterial(null, 'tree', true);
  }

  makeWindMaterial(map, kind, leaf = false) {
    const treePosition = () => {
      const a = attribute('aWind', 'vec4'), p = positionLocal, { uTime, uWind, uDir } = this.uniforms;
      const phase = a.z.add(p.x.mul(.37)).add(p.z.mul(.21));
      const gust = sin(p.x.mul(.06).sub(uTime.mul(.45))).mul(.5).add(.5);
      const s = uWind.mul(gust.mul(.8).add(.2));
      const osc = sin(uTime.mul(1.1).add(phase)).mul(.65).add(sin(uTime.mul(2.7).add(phase.mul(2.1))).mul(.35));
      const direction = vec3(uDir.x, 0, uDir.y), side = vec3(uDir.y.negate(), 0, uDir.x);
      const global = direction.mul(a.w.mul(a.w)).mul(s).mul(float(.24).add(sin(uTime.mul(1.25).add(p.x).add(p.z)).mul(.09)));
      const branch = direction.mul(a.x).mul(s).mul(float(.24).add(osc.mul(.22)));
      const flutter = vec3(sin(uTime.mul(7).add(phase).add(p.y.mul(3))), sin(uTime.mul(9.3).add(p.x.mul(4)).add(phase)), sin(uTime.mul(8.1).add(p.z.mul(4))))
        .mul(a.y).mul(s).mul(.05);
      return p.add(global).add(branch).add(side.mul(a.x).mul(s).mul(osc).mul(.13)).add(flutter);
    };
    const grassPosition = () => {
      const a = attribute('aWind', 'vec4'), p = positionLocal, { uTime, uWind, uDir } = this.uniforms;
      const phase = a.z, k = a.x;
      const gust = sin(p.x.mul(.12).add(p.z.mul(.08)).sub(uTime.mul(1.4))).mul(.5).add(.5);
      const sway = sin(uTime.mul(2.2).add(phase.mul(TAU)).add(p.x.mul(.8))).mul(.18);
      const direction = vec3(uDir.x, 0, uDir.y);
      const offset = direction.mul(k).mul(uWind).mul(gust.add(sway)).mul(.16);
      const flutter = vec3(sin(uTime.mul(7).add(phase.mul(40))), 0, cos(uTime.mul(6).add(phase.mul(23)))).mul(k).mul(uWind).mul(.008);
      return p.add(offset).add(flutter);
    };
    const m = new THREE.MeshStandardNodeMaterial({
      // A neutral leaf texture is multiplied by the actual vertex/instance palette.
      // Mapped foliage is tinted by instance colour; multiplying the neutral
      // geometry colour as well makes the canopy needlessly dark.
      vertexColors: !map, side: leaf ? THREE.DoubleSide : THREE.FrontSide,
      roughness: leaf ? .72 : .9, metalness: 0,
    });
    if (map && leaf) {
      const tex = texture(map, uv()); m.map = map; m.castShadowNode = vec4(tex.rgb, tex.a);
      m.alphaTest = .16; m.alphaToCoverage = true; m.shadowSide = THREE.DoubleSide;
    } else if (map) m.map = map;
    m.emissive.set(kind === 'grass' ? 0x0a1204 : leaf ? 0x071006 : 0x000000);
    m.emissiveIntensity = leaf || kind === 'grass' ? .18 : 0;
    m.positionNode = kind === 'grass' ? grassPosition() : treePosition();
    return m;
  }

  makeGrassMaterial() { return this.makeWindMaterial(null, 'grass', true); }

  getTreeGeometry(model, detail, modelKey) {
    const key = `${modelKey || model.kind}:${detail}`;
    if (!this.treeGeometries.has(key)) this.treeGeometries.set(key, buildTreeGeometry(model, detail));
    return this.treeGeometries.get(key);
  }

  getTreeMaterials(batch) {
    const model = TREE_MODELS[batch.model], key = `${batch.model}:${batch.leafKind}:${model.bark}`;
    if (this.treeMaterials.has(key)) return this.treeMaterials.get(key);
    if (!this.barkTextures.has(model.bark)) this.barkTextures.set(model.bark, barkTexture(model.bark));
    const leafKey = `${batch.leafKind}`;
    if (model.leaf !== null && batch.leafKind && !this.leafTextures.has(leafKey))
      this.leafTextures.set(leafKey, leafTexture(batch.leafKind, NEUTRAL_LEAVES));
    const materials = {
      wood: this.makeWindMaterial(this.barkTextures.get(model.bark), 'tree'),
      leaves: model.leaf === null ? null : this.makeWindMaterial(this.leafTextures.get(leafKey), 'tree', true),
    };
    this.treeMaterials.set(key, materials); return materials;
  }

  clearGroup(group) {
    for (const child of group.children) child.dispose?.();
    group.clear();
  }

  async build(data, camera, focus, onProgress) {
    this.treeGroup.visible = false; this.grassGroup.visible = false;
    this.clearGroup(this.treeGroup); this.clearGroup(this.grassGroup);
    this.grassMeshes.clear();
    this.grassItemPool = [0, 1, 2].map(() => GRASS_SPECIES.map(() => []));
    this.data = data; this.heights = data.heights; this.layout = data.layout; this.routeTex = data.routeTex;
    this.seed = data.params.seed; this.rand = mulberry32(this.seed ^ 0x7e57); this.noise = createNoise(this.seed + 71);
    this.grassCenter.set(Infinity, Infinity); this.treeCenter.set(Infinity, Infinity);
    this.grassField = null;
    this.placeTrees(); this.createTreeMeshes();
    await this.preloadGrass(onProgress);
    const f = focus || camera?.position || V();
    const grassFocus = camera && camera.position.y < 80 ? camera.position : f;
    this.refreshTrees(f);
    this.treeGroup.visible = this.settings.trees;
    if (camera && this.settings.grass) this.rebuildGrass(grassFocus.x, grassFocus.z);
  }

  routeDistance(x, z, channel) {
    if (!this.routeTex) return Infinity;
    const i = clamp(Math.round(x + HALF), 0, N - 1), j = clamp(Math.round(z + HALF), 0, N - 1);
    return this.routeTex[(j * N + i) * 4 + channel] / 255 * 8;
  }
  routeClear(x, z, tree = false) {
    const limits = tree ? [7, 4.5, 3, 3] : [1.4, 1.2, 1, 1];
    for (let channel = 0; channel < 4; channel++) if (this.routeDistance(x, z, channel) < limits[channel]) return false;
    return true;
  }
  siteClear(x, z, scale = 1, margin = 0) {
    for (const key of ['port', 'fort', 'camp']) {
      const p = this.layout?.[key];
      if (p && Math.hypot(x - p.x, z - p.z) < p.r * scale + margin) return false;
    }
    return true;
  }
  cameraClear(x, z) {
    if (this.playerSpawn && Math.hypot(x - this.playerSpawn.x, z - this.playerSpawn.z) < 18) return true;
    for (const c of this.cameraClearings || []) {
      if (Math.hypot(x - c.p.x, z - c.p.z) < 13) return true;
      const dx = c.t.x - c.p.x, dz = c.t.z - c.p.z, length2 = dx * dx + dz * dz || 1;
      const u = clamp(((x - c.p.x) * dx + (z - c.p.z) * dz) / length2, 0, 1);
      if (u < .35 && Math.hypot(x - (c.p.x + dx * u), z - (c.p.z + dz * u)) < 8) return true;
    }
    return false;
  }
  slopeAt(x, z, reach = 2) {
    return Math.hypot(sampleHeight(this.heights, x + reach, z) - sampleHeight(this.heights, x - reach, z),
      sampleHeight(this.heights, x, z + reach) - sampleHeight(this.heights, x, z - reach)) / (2 * reach);
  }

  placeTrees() {
    const batchMap = new Map(); this.batches = [];
    TREE_SPECIES.forEach((spec) => {
      const model = TREE_MODELS[spec.model], leafKind = spec.leafKind || model.leafKind, bark = spec.bark || model.bark;
      const key = `${spec.model}:${leafKind}:${bark}`;
      if (!batchMap.has(key)) { batchMap.set(key, this.batches.length); this.batches.push({ model: spec.model, leafKind, bark }); }
      spec.batch = batchMap.get(key);
    });
    this.placements = this.batches.map(() => []);
    const placedBySpecies = new Array(TREE_SPECIES.length).fill(0), occupied = new Set();
    const port = this.layout?.port, volcano = this.layout?.volcano;
    if (port && volcano) {
      const dx = volcano.x - port.x, dz = volcano.z - port.z, length = Math.hypot(dx, dz) || 1;
      this.playerSpawn = { x: port.x + dx / length * 120, z: port.z + dz / length * 120 };
    }
    this.cameraClearings = (this.layout?.coves || []).map((cove) => {
      const dx = cove.x - cove.beach.x, dz = cove.z - cove.beach.z, length = Math.hypot(dx, dz) || 1;
      const dirX = dx / length, dirZ = dz / length;
      let x = cove.beach.x, z = cove.beach.z, shore = null;
      for (let i = 0; i < 400; i++) {
        if (sampleHeight(this.heights, x, z) < 0) { shore = { x, z }; break; }
        x += dirX; z += dirZ;
      }
      if (!shore) return null;
      let nx = sampleHeight(this.heights, shore.x - 15, shore.z) - sampleHeight(this.heights, shore.x + 15, shore.z);
      let nz = sampleHeight(this.heights, shore.x, shore.z - 15) - sampleHeight(this.heights, shore.x, shore.z + 15);
      const gradientLength = Math.hypot(nx, nz);
      if (gradientLength > .05) { nx /= gradientLength; nz /= gradientLength; }
      else { nx = dirX; nz = dirZ; }
      const at = (sea, side) => ({ x: shore.x + nx * sea - nz * side, z: shore.z + nz * sea + nx * side });
      return { p: at(-32, -18), t: at(-105, 24) };
    }).filter(Boolean);
    const matrix = new THREE.Matrix4(), quaternion = new THREE.Quaternion(), scale = V();
    const add = (index, x, z, force = false) => {
      if (Math.abs(x) > HALF - 20 || Math.abs(z) > HALF - 20) return false;
      const h = sampleHeight(this.heights, x, z), spec = TREE_SPECIES[index], model = TREE_MODELS[spec.model];
      if (this.cameraClear(x, z)) return false;
      if (!force) {
        const minHeight = spec.kind === 'palm' ? .45 : spec.kind === 'shrub' ? .6 : 2.8;
        const maxHeight = spec.kind === 'palm' ? 38 : spec.kind === 'conifer' ? 300 : spec.kind === 'shrub' ? 260 : 280;
        const maxSlope = spec.kind === 'conifer' ? 1.8 : spec.kind === 'palm' ? .8 : spec.kind === 'shrub' ? 1.9 : 1.45;
        if (h < minHeight || h > maxHeight || this.slopeAt(x, z) > maxSlope) return false;
        if (!this.routeClear(x, z, true) || !this.siteClear(x, z, 1, 8)) return false;
        const cell = `${Math.floor(x / 2.5)},${Math.floor(z / 2.5)}`;
        if (spec.kind !== 'shrub' && occupied.has(cell)) return false;
        occupied.add(cell);
      }
      const s = (.8 + this.rand() * .42) * (spec.kind === 'shrub' ? .9 : 1);
      const heightRatio = spec.height / model.height, spreadRatio = spec.spread ? spec.spread / model.spread : 1;
      const crownBoost = spec.kind === 'broad' || spec.kind === 'shrub' ? 1.35 : 1.1;
      quaternion.setFromAxisAngle(UP, this.rand() * TAU);
      scale.set(s * spreadRatio * crownBoost * (.9 + this.rand() * .2), s * heightRatio, s * spreadRatio * crownBoost * (.9 + this.rand() * .2));
      matrix.compose(V(x, h - .12, z), quaternion, scale);
      const palette = spec.palette || model.palette || ['#3f6f1c'];
      const tint = new THREE.Color(palette[(this.rand() * palette.length) | 0]).offsetHSL((this.rand() - .5) * .025, (this.rand() - .5) * .08, (this.rand() - .5) * .08);
      this.placements[spec.batch].push({ matrix: matrix.clone(), tint, species: index }); placedBySpecies[index]++;
      return true;
    };

    TREE_SPECIES.forEach((spec, index) => {
      const target = COLOR_EXCEPTIONS.has(spec.name) ? 1 : Math.max(1, Math.round(spec.count * (spec.kind === 'shrub' ? 3.2 : 2.6)));
      let placed = 0, attempts = 0; const maxAttempts = Math.max(120, target * 45);
      while (placed < target && attempts++ < maxAttempts) {
        const x = this.rand() * SIZE - HALF, z = this.rand() * SIZE - HALF, h = sampleHeight(this.heights, x, z);
        const forest = .5 + .5 * this.noise.fbm(x * .006 + 13, z * .006 - 8, 3);
        const lowland = 1 - smoothstep(100, 260, h) * .55;
        const chance = spec.kind === 'palm' ? (h < 18 ? .82 : .18)
          : (smoothstep(.18, .68, forest) * .98 + .02) * lowland;
        if (this.rand() > chance || !add(index, x, z)) continue;
        placed++;
      }
    });

    const forestIndices = TREE_SPECIES.map((s, i) => i).filter((i) => {
      const s = TREE_SPECIES[i]; return s.kind !== 'palm' && s.kind !== 'dead' && !COLOR_EXCEPTIONS.has(s.name);
    });
    const palmIndices = TREE_SPECIES.map((s, i) => i).filter((i) => TREE_SPECIES[i].kind === 'palm' && !COLOR_EXCEPTIONS.has(TREE_SPECIES[i].name));

    // Dense inland belts around the coves make the forest visible from the
    // eye-level cameras instead of leaving only isolated random specimens.
    for (const cove of this.layout?.coves || []) {
      const dx = cove.x - cove.beach.x, dz = cove.z - cove.beach.z, length = Math.hypot(dx, dz) || 1;
      const nx = dx / length, nz = dz / length, sx = -nz, sz = nx;
      for (let i = 0; i < 420; i++) {
        const inland = 18 + this.rand() * 210, side = (this.rand() - .5) * 240;
        const x = cove.beach.x - nx * inland + sx * side, z = cove.beach.z - nz * inland + sz * side;
        const h = sampleHeight(this.heights, x, z);
        const candidates = TREE_SPECIES.map((s, i) => i).filter((i) => {
          const s = TREE_SPECIES[i]; if (s.kind === 'palm') return h < 30 && this.rand() < .18;
          if (COLOR_EXCEPTIONS.has(s.name)) return this.rand() < .01;
          return s.kind !== 'dead' && h > 2.5 && h < 170;
        });
        if (candidates.length) add(candidates[(this.rand() * candidates.length) | 0], x, z);
      }
      // A jittered grid closes the canopy gaps in the inland belts. It is
      // still subject to the same slope, route and reserved-site checks.
      for (let side = -192; side <= 192; side += 4.8) for (let inland = 20; inland <= 284; inland += 4.8) {
        if (this.rand() < .06) continue;
        const x = cove.beach.x - nx * (inland + (this.rand() - .5) * 1.8) + sx * (side + (this.rand() - .5) * 1.8);
        const z = cove.beach.z - nz * (inland + (this.rand() - .5) * 1.8) + sz * (side + (this.rand() - .5) * 1.8);
        const h = sampleHeight(this.heights, x, z);
        if (h < 2.5 || h > 280 || !forestIndices.length) continue;
        const usePalm = h < 25 && this.rand() < .1 && palmIndices.length;
        const index = usePalm ? palmIndices[(this.rand() * palmIndices.length) | 0] : forestIndices[(this.rand() * forestIndices.length) | 0];
        add(index, x, z);
      }
      // A handful of recognisable palms remain along the shore.
      for (const [seaward, side] of [[8, 14], [12, -16], [18, 22], [5, -10], [22, 10], [26, -8], [30, 18]])
        add(0, cove.beach.x + nx * seaward + sx * side, cove.beach.z + nz * seaward + sz * side);
    }

    // Ensure even the rarest named variety has a specimen in the forest.
    TREE_SPECIES.forEach((spec, index) => {
      if (placedBySpecies[index]) return;
      const cove = this.layout?.coves?.[index % (this.layout?.coves?.length || 1)];
      if (!cove) return;
      const dx = cove.x - cove.beach.x, dz = cove.z - cove.beach.z, length = Math.hypot(dx, dz) || 1;
      for (let k = 0; k < 80; k++) {
        const x = cove.beach.x - dx / length * (25 + this.rand() * 80) + (this.rand() - .5) * 45;
        const z = cove.beach.z - dz / length * (25 + this.rand() * 80) + (this.rand() - .5) * 45;
        if (sampleHeight(this.heights, x, z) > 1 && add(index, x, z, true)) return;
      }
    });
    this.treeStats = { species: TREE_SPECIES.length, models: this.batches.length, instances: this.placements.reduce((n, p) => n + p.length, 0) };
  }

  async preloadGrass(onProgress) {
    const { spacing, chunkSize, steps } = GRASS_PRELOAD;
    const fields = [new Map(), new Map(), new Map()];
    const cols = steps.map((step) => Math.ceil(chunkSize / (spacing * step)));
    const weightTables = Array.from({ length: 32 }, (_, level) => {
      const h = level / 31 * 195, moisture = clamp(.65 - h * .003, 0, 1);
      const weights = GRASS_SPECIES.map((sp) => sp.weight * (.35 + .65 * Math.max(0, 1 - Math.abs(moisture - sp.wet) * 1.5)));
      return { weights, total: weights.reduce((a, b) => a + b, 0) };
    });
    const getBuilder = (lod, ci, cj) => {
      const key = `${ci},${cj}`;
      let builder = fields[lod].get(key);
      if (!builder) {
        builder = {
          i0: ci * cols[lod], j0: cj * cols[lod], cols: cols[lod], rows: cols[lod],
          step: steps[lod], data: new Uint32Array(256), count: 0,
        };
        fields[lod].set(key, builder);
      }
      return builder;
    };
    const add = (lod, i, j, heightCode, species) => {
      const step = steps[lod], li = i / step, lj = j / step;
      const ci = Math.floor(li / cols[lod]), cj = Math.floor(lj / cols[lod]);
      const lx = li - ci * cols[lod], lz = lj - cj * cols[lod];
      const local = lz * cols[lod] + lx, builder = getBuilder(lod, ci, cj);
      if (builder.count === builder.data.length) {
        const next = new Uint32Array(builder.data.length * 2);
        next.set(builder.data); builder.data = next;
      }
      // 14 bits for the local cell, 3 for species, and 15 for height.
      builder.data[builder.count++] = ((local & 0x3fff) << 18) | (species << 15) | heightCode;
    };

    const minI = Math.floor(-HALF / spacing), maxI = Math.ceil(HALF / spacing);
    const minJ = Math.floor(-HALF / spacing), maxJ = Math.ceil(HALF / spacing);
    const rowCount = maxJ - minJ + 1;
    let row = 0;
    for (let j = minJ; j <= maxJ; j++, row++) {
      for (let i = minI; i <= maxI; i++) {
        const px = (i + .5 + (cellRandom(i, j, 0, this.seed) - .5) * .9) * spacing;
        const pz = (j + .5 + (cellRandom(i, j, 1, this.seed) - .5) * .9) * spacing;
        if (Math.abs(px) > HALF - 1 || Math.abs(pz) > HALF - 1) continue;
        const h = sampleHeight(this.heights, px, pz);
        if (h < .15 || h > 195) continue;
        if (this.slopeAt(px, pz, 1) > 1.5 || !this.routeClear(px, pz) || !this.siteClear(px, pz, .72, 0)) continue;
        const heightCode = Math.round(clamp(h / 220, 0, 1) * 32767);
        const table = weightTables[Math.min(31, Math.floor(h / 195 * 31))];
        let random = cellRandom(i, j, 4, this.seed + 313) * table.total, species = 0;
        for (let k = 0; k < table.weights.length; k++) {
          if ((random -= table.weights[k]) <= 0) { species = k; break; }
        }
        add(0, i, j, heightCode, species);
        if (i % 2 === 0 && j % 2 === 0) add(1, i, j, heightCode, species);
        if (i % 6 === 0 && j % 6 === 0) add(2, i, j, heightCode, species);
      }
      if (row % 64 === 0) {
        onProgress?.(`Preloading grass… ${Math.round((row + 1) / rowCount * 100)}%`);
        await new Promise((resolve) => setTimeout(resolve, 0));
      }
    }
    for (const field of fields) for (const [key, builder] of field) {
      builder.data = builder.data.slice(0, builder.count);
      builder.count = builder.data.length;
      if (!builder.count) field.delete(key);
    }
    this.grassField = fields;
    onProgress?.('Preloading grass… complete');
  }

  createTreeMeshes() {
    this.treeMeshes = this.batches.map((batch, batchIndex) => {
      const count = this.placements[batchIndex].length;
      if (!count) return [];
      const model = TREE_MODELS[batch.model], materials = this.getTreeMaterials(batch);
      return [0, 1, 2].map((detail) => {
        const geometry = this.getTreeGeometry(model, detail, batch.model), wood = new THREE.InstancedMesh(geometry.wood, materials.wood, count);
        wood.count = 0; wood.frustumCulled = false; wood.receiveShadow = true; wood.castShadow = detail === 2;
        wood.instanceMatrix.setUsage(THREE.DynamicDrawUsage); this.treeGroup.add(wood);
        let leaves = null;
        const leafMaterial = detail === 0 ? this.solidLeafMaterial : materials.leaves;
        if (geometry.leaves && leafMaterial) {
          leaves = new THREE.InstancedMesh(geometry.leaves, leafMaterial, count);
          leaves.count = 0; leaves.frustumCulled = false; leaves.receiveShadow = true; leaves.castShadow = detail === 2;
          leaves.instanceMatrix.setUsage(THREE.DynamicDrawUsage);
          leaves.instanceColor = new THREE.InstancedBufferAttribute(new Float32Array(count * 3).fill(1), 3);
          leaves.instanceColor.setUsage(THREE.DynamicDrawUsage);
          this.treeGroup.add(leaves);
        }
        return { wood, leaves, detail };
      });
    });
  }

  refreshTrees(focus) {
    if (!this.treeMeshes) return;
    const p = focus || V(), counts = this.batches.map(() => [0, 0, 0]);
    this.placements.forEach((list, batchIndex) => list.forEach((item) => {
      const dx = item.matrix.elements[12] - p.x, dz = item.matrix.elements[14] - p.z, d2 = dx * dx + dz * dz;
      const lod = d2 < 65 * 65 ? 2 : d2 < 160 * 160 ? 1 : 0, index = counts[batchIndex][lod]++;
      const meshes = this.treeMeshes[batchIndex][lod]; if (!meshes) return;
      meshes.wood.setMatrixAt(index, item.matrix);
      if (meshes.leaves) { meshes.leaves.setMatrixAt(index, item.matrix); meshes.leaves.setColorAt(index, item.tint); }
    }));
    this.treeMeshes.forEach((levels, batchIndex) => levels.forEach((meshes) => {
      const count = counts[batchIndex][meshes.detail];
      for (const mesh of [meshes.wood, meshes.leaves]) if (mesh) {
        mesh.count = count; mesh.visible = count > 0; mesh.instanceMatrix.needsUpdate = true;
        if (mesh.instanceColor) mesh.instanceColor.needsUpdate = true;
      }
    }));
    this.treeCenter.set(p.x, p.z);
  }

  validGrass(x, z, i, j) {
    if (Math.abs(x) > HALF - 1 || Math.abs(z) > HALF - 1) return -1;
    const h = sampleHeight(this.heights, x, z);
    if (h < .15 || h > 195 || this.slopeAt(x, z, 1) > 1.5) return -1;
    if (!this.routeClear(x, z) || !this.siteClear(x, z, .72, 0)) return -1;
    return h;
  }
  pickGrassSpecies(x, z, h, i, j) {
    const moisture = clamp(.5 + .5 * this.noise.fbm(x * .025 + 50, z * .025 + 20, 3) - h * .012, 0, 1);
    const scores = GRASS_SPECIES.map((sp, index) => {
      const patch = .5 + .5 * this.noise.simplex(x * .17 + index * 31.7, z * .17 + index * 17.3);
      return sp.weight * Math.exp(-((moisture - sp.wet) ** 2) * 7) * (.15 + patch * patch * patch);
    });
    let total = scores.reduce((a, b) => a + b, 0), r = cellRandom(i, j, 4, this.seed + 313) * total;
    for (let i = 0; i < scores.length; i++) if ((r -= scores[i]) <= 0) return i;
    return 0;
  }

  populatePreloadedGrass(x, z, lod, buckets) {
    const field = this.grassField?.[lod];
    if (!field) return;
    const { spacing, steps, radii, inners } = GRASS_PRELOAD;
    const radius = radii[lod], inner = inners[lod], step = steps[lod];
    const matrix = new THREE.Matrix4(), q = new THREE.Quaternion(), qy = new THREE.Quaternion(), qt = new THREE.Quaternion();
    const p = V(), s = V(), normal = V(), margin = spacing * step * 2;
    for (const chunk of field.values()) {
      const minX = chunk.i0 * step * spacing, maxX = (chunk.i0 + chunk.cols) * step * spacing;
      const minZ = chunk.j0 * step * spacing, maxZ = (chunk.j0 + chunk.rows) * step * spacing;
      if (maxX < x - radius - margin || minX > x + radius + margin
        || maxZ < z - radius - margin || minZ > z + radius + margin) continue;
      for (let k = 0; k < chunk.data.length; k++) {
        const packed = chunk.data[k], local = packed >>> 18;
        const h = (packed & 32767) / 32767 * 220;
        const lx = local % chunk.cols, lz = Math.floor(local / chunk.cols);
        const i = (chunk.i0 + lx) * step, j = (chunk.j0 + lz) * step;
        const px = (i + .5 + (cellRandom(i, j, 0, this.seed) - .5) * .9) * spacing;
        const pz = (j + .5 + (cellRandom(i, j, 1, this.seed) - .5) * .9) * spacing;
        const dx = px - x, dz = pz - z, distance2 = dx * dx + dz * dz;
        if (distance2 < inner * inner || distance2 > radius * radius) continue;
        if (cellRandom(i, j, 5, this.seed + 77) > this.settings.density) continue;
        const distance = Math.sqrt(distance2);
        let edge = 1 - smoothstep(radius - 4, radius, distance);
        if (inner) edge *= smoothstep(inner, inner + 3, distance);
        if (edge < .015) continue;
        const id = (packed >>> 15) & 7;
        normal.set(sampleHeight(this.heights, px - .35, pz) - sampleHeight(this.heights, px + .35, pz), .7,
          sampleHeight(this.heights, px, pz - .35) - sampleHeight(this.heights, px, pz + .35)).normalize().lerp(UP, .55).normalize();
        qt.setFromUnitVectors(UP, normal); qy.setFromAxisAngle(UP, cellRandom(i, j, 6, this.seed) * TAU); q.multiplyQuaternions(qt, qy);
        const patch = cellRandom(Math.floor(i / 8), Math.floor(j / 8), 13, this.seed);
        const scale = (.95 + cellRandom(i, j, 7, this.seed) * .55)
          * (.9 + .55 * (.5 + .5 * patch)) * edge;
        s.set(scale * (.9 + cellRandom(i, j, 8, this.seed) * .35), scale * (.85 + cellRandom(i, j, 9, this.seed) * .4), scale);
        matrix.compose(p.set(px, h - .025, pz), q, s);
        const list = buckets[id], index = list.length;
        let item = this.grassItemPool[lod][id][index];
        if (!item) {
          item = { matrix: new THREE.Matrix4(), tint: new THREE.Color() };
          this.grassItemPool[lod][id][index] = item;
        }
        item.matrix.copy(matrix);
        item.tint.set(0xffffff).offsetHSL((cellRandom(i, j, 10, this.seed) - .5) * .025,
          (cellRandom(i, j, 11, this.seed) - .5) * .12, (cellRandom(i, j, 12, this.seed) - .5) * .16);
        list.push(item);
      }
    }
  }

  rebuildGrass(x, z) {
    if (!this.data || !this.grassField) return;
    const detail = GRASS_SPECIES.map(() => []), mid = GRASS_SPECIES.map(() => []), far = GRASS_SPECIES.map(() => []);
    this.populatePreloadedGrass(x, z, 0, detail);
    this.populatePreloadedGrass(x, z, 1, mid);
    this.populatePreloadedGrass(x, z, 2, far);
    [[detail, 0], [mid, 1], [far, 2]].forEach(([buckets, lod]) => buckets.forEach((list, id) => {
      const key = `${lod}:${id}`, old = this.grassMeshes.get(key);
      if (!list.length) {
        if (old) { old.count = 0; old.visible = false; }
        return;
      }
      let mesh = old;
      if (!mesh || mesh.instanceMatrix.count < list.length) {
        const capacity = Math.max(list.length, old?.instanceMatrix.count || 0, 256);
        if (old) this.grassGroup.remove(old);
        old?.dispose();
        mesh = new THREE.InstancedMesh(this.grassGeometries[id][lod], this.grassMaterial, capacity);
        mesh.instanceMatrix.setUsage(THREE.DynamicDrawUsage);
        mesh.frustumCulled = false;
        mesh.receiveShadow = true; mesh.castShadow = false;
        this.grassGroup.add(mesh); this.grassMeshes.set(key, mesh);
      }
      mesh.count = list.length; mesh.visible = true;
      list.forEach((item, i) => { mesh.setMatrixAt(i, item.matrix); mesh.setColorAt(i, item.tint); });
      mesh.instanceMatrix.needsUpdate = true; if (mesh.instanceColor) mesh.instanceColor.needsUpdate = true;
    }));
    this.grassCenter.set(x, z); this.grassGroup.visible = this.settings.grass;
  }
  refreshGrass(camera, focus) {
    if (!camera) return;
    const f = focus || camera.position, g = camera.position.y < 80 ? camera.position : f;
    this.rebuildGrass(g.x, g.z);
  }

  update(camera, dt, focus) {
    const time = this.uniforms.uTime.value + dt; this.uniforms.uTime.value = time;
    const angle = .25 + .55 * Math.sin(time * .07) + .25 * Math.sin(time * .19 + 2);
    this.uniforms.uDir.value.set(Math.cos(angle), Math.sin(angle)); this.uniforms.uWind.value = this.settings.wind;
    this.treeGroup.visible = this.settings.trees; this.grassGroup.visible = this.settings.grass;
    const f = focus || camera.position;
    if (this.data && this.settings.trees) {
      const dx = f.x - this.treeCenter.x, dz = f.z - this.treeCenter.y;
      if (dx * dx + dz * dz > 50 * 50) this.refreshTrees(f);
    }
    if (this.data && this.settings.grass) {
      const g = camera.position.y < 80 ? camera.position : f;
      const dx = g.x - this.grassCenter.x, dz = g.z - this.grassCenter.y;
      if (dx * dx + dz * dz > 40 * 40) this.rebuildGrass(g.x, g.z);
    }
  }
}
