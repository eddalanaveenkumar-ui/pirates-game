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

/**
 * Full-quality forest loading. Every species has its own full-detail geometry
 * and every placement is written once during build(). There are no vegetation
 * LODs, packed fields, nearby reconstruction, or movement-time generation.
 */
export class Vegetation {
  constructor(scene) {
    this.group = new THREE.Group();
    this.treeGroup = new THREE.Group();
    this.group.add(this.treeGroup);
    scene.add(this.group);
    this.settings = { trees: true, grass: true, wind: 1 };
    this.uniforms = { uTime: uniform(0), uWind: uniform(1), uDir: uniform(new THREE.Vector2(1, .35)) };
    this.data = null;
    this.treeGeometries = new Map();
    this.treeMaterials = new Map();
    this.barkTextures = new Map();
    this.leafTextures = new Map();
    this.speciesModels = new Map();
  }

  makeWindMaterial(map, leaf = false) {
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
    const m = new THREE.MeshStandardNodeMaterial({
      vertexColors: !map,
      side: leaf ? THREE.DoubleSide : THREE.FrontSide,
      roughness: leaf ? .72 : .9,
      metalness: 0,
    });
    if (map && leaf) {
      const tex = texture(map, uv());
      m.map = map;
      m.castShadowNode = vec4(tex.rgb, tex.a);
      m.alphaTest = .16;
      m.alphaToCoverage = true;
      m.shadowSide = THREE.DoubleSide;
    } else if (map) m.map = map;
    m.emissive.set(leaf ? 0x071006 : 0x000000);
    m.emissiveIntensity = leaf ? .18 : 0;
    m.positionNode = treePosition();
    return m;
  }

  getSpeciesModel(spec, index) {
    if (!this.speciesModels.has(spec.name)) {
      const base = TREE_MODELS[spec.model];
      this.speciesModels.set(spec.name, { ...base, ...spec, seed: base.seed + index * 97 });
    }
    return this.speciesModels.get(spec.name);
  }

  getTreeGeometry(model, key) {
    if (!this.treeGeometries.has(key)) this.treeGeometries.set(key, buildTreeGeometry(model, 2));
    return this.treeGeometries.get(key);
  }

  getTreeMaterials(spec, index) {
    if (this.treeMaterials.has(spec.name)) return this.treeMaterials.get(spec.name);
    const model = this.getSpeciesModel(spec, index);
    if (!this.barkTextures.has(model.bark)) this.barkTextures.set(model.bark, barkTexture(model.bark));
    const leafKey = model.leafKind;
    if (model.leaf !== null && leafKey && !this.leafTextures.has(leafKey))
      this.leafTextures.set(leafKey, leafTexture(leafKey, NEUTRAL_LEAVES));
    const materials = {
      wood: this.makeWindMaterial(this.barkTextures.get(model.bark), false),
      leaves: model.leaf === null ? null : this.makeWindMaterial(this.leafTextures.get(leafKey), true),
    };
    this.treeMaterials.set(spec.name, materials);
    return materials;
  }

  disposeTreeAssets() {
    for (const geometry of this.treeGeometries.values()) {
      geometry.wood.dispose();
      geometry.leaves?.dispose();
    }
    for (const materials of this.treeMaterials.values()) {
      materials.wood.dispose();
      materials.leaves?.dispose();
    }
    for (const map of this.barkTextures.values()) map.dispose();
    for (const map of this.leafTextures.values()) map.dispose();
    this.treeGeometries.clear();
    this.treeMaterials.clear();
    this.barkTextures.clear();
    this.leafTextures.clear();
    this.speciesModels.clear();
  }

  async build(data, camera, focus, onProgress) {
    this.treeGroup.visible = false;
    for (const meshes of this.treeMeshes || []) {
      meshes.wood?.dispose?.();
      meshes.leaves?.dispose?.();
    }
    this.treeGroup.clear();
    this.disposeTreeAssets();
    this.data = data;
    this.heights = data.heights;
    this.layout = data.layout;
    this.routeTex = data.routeTex;
    this.seed = data.params.seed;
    this.rand = mulberry32(this.seed ^ 0x7e57);
    this.noise = createNoise(this.seed + 71);

    onProgress?.('Placing the full-quality forest…');
    this.placeTrees();
    await new Promise((resolve) => setTimeout(resolve, 0));
    onProgress?.('Loading every tree model and texture…');
    this.createTreeMeshes();
    await new Promise((resolve) => setTimeout(resolve, 0));
    onProgress?.('Full-island grass ground cover ready');
    onProgress?.('Startup load complete');
    // Do not render the full forest during the loading awaits. The main loop
    // marks the world ready immediately after this method resolves.
    this.treeGroup.visible = this.settings.trees;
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
    this.batches = TREE_SPECIES.map((spec, index) => ({ spec, index }));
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
      const h = sampleHeight(this.heights, x, z), spec = TREE_SPECIES[index];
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
      const crownBoost = spec.kind === 'broad' || spec.kind === 'shrub' ? 1.35 : 1.1;
      quaternion.setFromAxisAngle(UP, this.rand() * TAU);
      scale.set(s * crownBoost * (.9 + this.rand() * .2), s * (.9 + this.rand() * .2), s * crownBoost * (.9 + this.rand() * .2));
      matrix.compose(V(x, h - .12, z), quaternion, scale);
      const palette = spec.palette || TREE_MODELS[spec.model].palette || ['#3f6f1c'];
      const tint = new THREE.Color(palette[(this.rand() * palette.length) | 0]).offsetHSL((this.rand() - .5) * .025, (this.rand() - .5) * .08, (this.rand() - .5) * .08);
      this.placements[index].push({ matrix: matrix.clone(), tint, species: index }); placedBySpecies[index]++;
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
    this.treeStats = { species: TREE_SPECIES.length, models: new Set(TREE_SPECIES.map((s) => s.model)).size, instances: this.placements.reduce((n, p) => n + p.length, 0) };
  }


  createTreeMeshes() {
    const makeBatch = (geometry, material, name, list, colored = false) => {
      const batch = new THREE.BatchedMesh(
        list.length, geometry.attributes.position.count,
        geometry.index?.count || geometry.attributes.position.count, material,
      );
      batch.name = name;
      batch.sortObjects = false;
      batch.perObjectFrustumCulled = true;
      batch.frustumCulled = true;
      batch.castShadow = batch.receiveShadow = true;
      const geometryId = batch.addGeometry(geometry);
      list.forEach((item, index) => {
        const instanceId = batch.addInstance(geometryId);
        batch.setMatrixAt(instanceId, item.matrix);
        if (colored) batch.setColorAt(instanceId, item.tint);
      });
      batch.computeBoundingBox();
      batch.computeBoundingSphere();
      this.treeGroup.add(batch);
      return batch;
    };

    this.treeMeshes = this.placements.map((list, speciesIndex) => {
      if (!list.length) return [];
      const spec = TREE_SPECIES[speciesIndex];
      const model = this.getSpeciesModel(spec, speciesIndex);
      const geometry = this.getTreeGeometry(model, spec.name);
      const materials = this.getTreeMaterials(spec, speciesIndex);
      const wood = makeBatch(geometry.wood, materials.wood, `${spec.name} wood`, list);
      const leaves = geometry.leaves && materials.leaves
        ? makeBatch(geometry.leaves, materials.leaves, `${spec.name} leaves`, list, true)
        : null;
      return { wood, leaves, species: spec.name };
    });
  }

  update(camera, dt) {
    const time = this.uniforms.uTime.value + dt;
    this.uniforms.uTime.value = time;
    const angle = .25 + .55 * Math.sin(time * .07) + .25 * Math.sin(time * .19 + 2);
    this.uniforms.uDir.value.set(Math.cos(angle), Math.sin(angle));
    this.uniforms.uWind.value = this.settings.wind;
    this.treeGroup.visible = this.settings.trees;
  }
}
