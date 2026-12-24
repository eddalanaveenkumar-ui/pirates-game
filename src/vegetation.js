import * as THREE from 'three/webgpu';
import {
  attribute, float, uniform, vec3, vec4,
  positionLocal, sin, cos, texture, uv,
} from 'three/tsl';
import { N, HALF, SIZE, clamp, smoothstep, sampleHeight } from './config.js';
import { createNoise, mulberry32 } from './noise.js';

const TAU = Math.PI * 2;
const UP = new THREE.Vector3(0, 1, 0);
const V = (x = 0, y = 0, z = 0) => new THREE.Vector3(x, y, z);

/* --------------------------------------------------------------------------
   Geometry helpers
   The tree reference uses tubes for woody branches and bent cards for leaves.
   Keeping the same attributes also lets the wind move shadows with the leaves.
   -------------------------------------------------------------------------- */
class GeoBuilder {
  constructor() {
    this.p = [];
    this.n = [];
    this.uv = [];
    this.c = [];
    this.w = [];
    this.i = [];
  }

  get count() { return this.p.length / 3; }

  v(p, n, uv, c, wind) {
    this.p.push(p.x, p.y, p.z);
    this.n.push(n.x, n.y, n.z);
    this.uv.push(uv[0], uv[1]);
    this.c.push(c.r, c.g, c.b);
    this.w.push(...wind);
    return this.count - 1;
  }

  grid(start, cols, rows) {
    for (let y = 0; y < rows; y++) for (let x = 0; x < cols; x++) {
      const a = start + y * (cols + 1) + x, b = a + cols + 1;
      this.i.push(a, a + 1, b, a + 1, b + 1, b);
    }
  }

  tube(points, radius, sides, tint, wind, uvScale = 1) {
    const start = this.count;
    const radiusAt = typeof radius === 'function' ? radius : () => radius;
    let length = 0, frame = null;
    for (let i = 0; i < points.length; i++) {
      const t = i / (points.length - 1);
      const tangent = points[Math.min(i + 1, points.length - 1)].clone()
        .sub(points[Math.max(i - 1, 0)]).normalize();
      if (!frame) {
        const ref = Math.abs(tangent.y) > .9 ? V(1, 0, 0) : UP.clone();
        frame = ref.addScaledVector(tangent, -ref.dot(tangent)).normalize();
      } else {
        frame.addScaledVector(tangent, -frame.dot(tangent)).normalize();
      }
      const binormal = tangent.clone().cross(frame).normalize();
      if (i) length += points[i].distanceTo(points[i - 1]);
      for (let j = 0; j <= sides; j++) {
        const a = j / sides * TAU;
        const direction = frame.clone().multiplyScalar(Math.cos(a))
          .addScaledVector(binormal, Math.sin(a));
        const r = radiusAt(t) * (1 + .035 * Math.sin(a * 5 + length * 3));
        const p = points[i].clone().addScaledVector(direction, r);
        this.v(p, direction, [j / sides * uvScale, length * .35], tint, wind(t, p));
      }
    }
    this.grid(start, sides, points.length - 1);
  }

  card(base, axis, width, height, tint, phase, flex, sway, sideHint = null) {
    const ax = axis.clone().normalize();
    let side;
    if (sideHint) {
      side = sideHint.clone().addScaledVector(ax, -sideHint.dot(ax));
    } else {
      const ref = V(Math.sin(phase * 12.3), Math.cos(phase * 7.1), Math.sin(phase * 3.7));
      side = ax.clone().cross(ref);
    }
    if (side.lengthSq() < .0001) side = ax.clone().cross(V(1, 0, 0));
    side.normalize();
    const normal = side.clone().cross(ax).normalize();
    const start = this.count;
    for (let y = 0; y <= 2; y++) for (let x = 0; x <= 2; x++) {
      const px = x / 2 - .5, py = y / 2;
      const p = base.clone().addScaledVector(side, px * width)
        .addScaledVector(ax, py * height)
        .addScaledVector(normal, (px * px * .8 + py * py * .18) * width);
      this.v(p, normal, [x / 2, py], tint,
        [flex * py, py, phase + px, sway * py]);
    }
    this.grid(start, 2, 2);
  }

  leaflet(base, direction, length, width, tint, phase, flex, sway) {
    const ax = direction.clone().normalize();
    let side = ax.clone().cross(UP);
    if (side.lengthSq() < .001) side = V(1, 0, 0);
    side.normalize();
    const normal = side.clone().cross(ax).normalize();
    const start = this.count;
    for (let k = 0; k <= 2; k++) {
      const t = k / 2;
      const center = base.clone().addScaledVector(ax, length * t);
      center.y -= length * .1 * t * t;
      const w = width * Math.max(.04, Math.sin(Math.PI * (.08 + t * .84))) * (1 - t * .2);
      for (const s of [-1, 1]) {
        const p = center.clone().addScaledVector(side, s * w);
        this.v(p, normal, [s < 0 ? 0 : 1, t], tint, [flex * t * t, t, phase, sway * t]);
      }
    }
    this.grid(start, 1, 2);
  }

  geometry() {
    const g = new THREE.BufferGeometry();
    g.setAttribute('position', new THREE.Float32BufferAttribute(this.p, 3));
    g.setAttribute('normal', new THREE.Float32BufferAttribute(this.n, 3));
    g.setAttribute('uv', new THREE.Float32BufferAttribute(this.uv, 2));
    g.setAttribute('color', new THREE.Float32BufferAttribute(this.c, 3));
    g.setAttribute('aWind', new THREE.Float32BufferAttribute(this.w, 4));
    g.setIndex(this.i);
    g.computeBoundingSphere();
    return g;
  }
}

function path(start, direction, length, segments, gnarl, up, rand) {
  const points = [start.clone()], d = direction.clone().normalize();
  for (let i = 0; i < segments; i++) {
    d.x += (rand() - .5) * gnarl;
    d.z += (rand() - .5) * gnarl;
    d.y += up / segments;
    d.normalize();
    points.push(points[i].clone().addScaledVector(d, length / segments));
  }
  return points;
}

function at(points, t) {
  const f = clamp(t, 0, 1) * (points.length - 1);
  const i = Math.min(Math.floor(f), points.length - 2);
  return {
    p: points[i].clone().lerp(points[i + 1], f - i),
    d: points[i + 1].clone().sub(points[i]).normalize(),
  };
}

function branchDir(direction, angle, azimuth) {
  const axis = direction.clone().cross(Math.abs(direction.y) > .9 ? V(1, 0, 0) : UP).normalize();
  axis.applyAxisAngle(direction, azimuth);
  return direction.clone().applyAxisAngle(axis, angle).normalize();
}

/* --------------------------------------------------------------------------
   Procedural textures from the supplied tree reference
   -------------------------------------------------------------------------- */
function canvasTexture(size, draw, repeat = false) {
  const canvas = document.createElement('canvas');
  canvas.width = canvas.height = size;
  draw(canvas.getContext('2d'), size);
  const t = new THREE.CanvasTexture(canvas);
  t.wrapS = t.wrapT = repeat ? THREE.RepeatWrapping : THREE.ClampToEdgeWrapping;
  t.colorSpace = THREE.SRGBColorSpace;
  t.anisotropy = 4;
  return t;
}

function barkTexture(kind) {
  return canvasTexture(256, (g, s) => {
    const rand = mulberry32(kind.length * 991 + 17);
    const bases = { rough: '#6b5a48', ring: '#8d7c66', smooth: '#918678', birch: '#ddd9cf' };
    g.fillStyle = bases[kind] || bases.rough;
    g.fillRect(0, 0, s, s);
    for (let i = 0; i < 3200; i++) {
      const light = rand() > .5;
      g.fillStyle = light ? 'rgba(210,190,155,.22)' : 'rgba(40,32,24,.18)';
      g.fillRect(rand() * s, rand() * s, 1 + rand() * 3, 2 + rand() * 9);
    }
    if (kind === 'rough' || kind === 'smooth') {
      for (let i = 0; i < 90; i++) {
        let x = rand() * s, y = rand() * s;
        g.beginPath(); g.moveTo(x, y);
        for (let k = 0; k < 5; k++) {
          x += (rand() - .5) * 9; y += 5 + rand() * 13; g.lineTo(x, y);
        }
        g.strokeStyle = 'rgba(25,17,10,.55)'; g.lineWidth = 1 + rand() * 3; g.stroke();
      }
    }
    if (kind === 'ring') {
      for (let y = 0; y < s; y += 22) {
        g.fillStyle = 'rgba(55,42,29,.45)'; g.fillRect(0, y, s, 3);
        g.fillStyle = 'rgba(220,200,155,.25)'; g.fillRect(0, y + 4, s, 2);
      }
    }
    if (kind === 'birch') {
      for (let i = 0; i < 100; i++) {
        g.fillStyle = 'rgba(30,26,22,.7)';
        g.beginPath(); g.ellipse(rand() * s, rand() * s, 3 + rand() * 15, 1 + rand() * 3, 0, 0, TAU); g.fill();
      }
    }
  }, true);
}

function leafTexture(kind, palette) {
  return canvasTexture(256, (g, s) => {
    const rand = mulberry32(kind.length * 1777 + palette.length * 31);
    g.clearRect(0, 0, s, s);
    g.lineCap = 'round';
    g.strokeStyle = '#4a3a22'; g.lineWidth = 4;
    g.beginPath(); g.moveTo(s * .5, s * .98); g.quadraticCurveTo(s * .47, s * .55, s * .5, s * .12); g.stroke();

    const leaf = (x, y, length, width, angle, fill) => {
      g.save(); g.translate(x, y); g.rotate(angle);
      g.fillStyle = fill;
      g.beginPath(); g.moveTo(0, 0);
      g.bezierCurveTo(width, -length * .25, width, -length * .7, 0, -length);
      g.bezierCurveTo(-width, -length * .7, -width, -length * .25, 0, 0);
      g.fill();
      g.strokeStyle = 'rgba(225,235,170,.38)'; g.lineWidth = 1;
      g.beginPath(); g.moveTo(0, 0); g.lineTo(0, -length * .9); g.stroke();
      g.restore();
    };

    const branches = kind === 'needle' ? 22 : 18;
    for (let i = 0; i < branches; i++) {
      const y = s * .9 - i * (s * .72 / branches);
      const side = i % 2 ? 1 : -1;
      const reach = kind === 'needle' ? 35 + rand() * 45 : 25 + rand() * 65;
      const x = s * .5 + side * reach * .45;
      g.strokeStyle = '#4a3a22'; g.lineWidth = kind === 'needle' ? 2 : 3;
      g.beginPath(); g.moveTo(s * .5, y + 10); g.lineTo(x, y); g.stroke();
      if (kind === 'needle') {
        for (let k = 0; k < 9; k++) {
          const t = k / 8, bx = s * .5 + (x - s * .5) * t, by = y + 10 * (1 - t);
          g.strokeStyle = palette[(rand() * palette.length) | 0]; g.lineWidth = 1.2;
          for (const d of [-1, 1]) {
            g.beginPath(); g.moveTo(bx, by);
            g.lineTo(bx + d * (8 + rand() * 15), by - 8 - rand() * 17); g.stroke();
          }
        }
      } else {
        const count = kind === 'tropical' ? 6 : 7;
        for (let k = 0; k < count; k++) {
          const t = k / count;
          const lx = s * .5 + (x - s * .5) * t + (rand() - .5) * 12;
          const ly = y + 10 * (1 - t) + (rand() - .5) * 8;
          const length = (kind === 'tropical' ? 34 : 27) + rand() * 22;
          const width = kind === 'tropical' ? 7 + rand() * 6 : 9 + rand() * 9;
          leaf(lx, ly, length, width, side * (.45 + rand() * .8), palette[(rand() * palette.length) | 0]);
        }
      }
    }
    for (let i = 0; i < 12; i++) {
      const x = s * .5 + (rand() - .5) * 45, y = s * (.15 + rand() * .25);
      if (kind === 'needle') {
        g.strokeStyle = palette[(rand() * palette.length) | 0]; g.lineWidth = 1.5;
        g.beginPath(); g.moveTo(x, y + 20); g.lineTo(x + (rand() - .5) * 25, y - 15); g.stroke();
      } else leaf(x, y, 22 + rand() * 18, 7 + rand() * 7, (rand() - .5) * 2, palette[(rand() * palette.length) | 0]);
    }
  });
}

/* --------------------------------------------------------------------------
   Tree architectures
   -------------------------------------------------------------------------- */
const TREE_SPECIES = [
  { name: 'Coconut palm', kind: 'palm', count: 120, seed: 101, height: 11, frond: 4.8, fronds: 12, bark: 'ring', trunk: .28 },
  { name: 'Coastal oak', kind: 'broad', count: 340, seed: 202, height: 9, spread: 3.1, leafSize: 1.35, trunk: .38, primary: 5, leafCards: 3, bark: 'rough', leafKind: 'broad', palette: ['#3f6f1c', '#588a24', '#2f5a17', '#6e9a2c'] },
  { name: 'Tropical hardwood', kind: 'broad', count: 230, seed: 303, height: 8.5, spread: 3.8, leafSize: 1.55, trunk: .42, primary: 5, leafCards: 4, bark: 'smooth', leafKind: 'tropical', palette: ['#285522', '#3f7628', '#1f451d', '#568536'] },
  { name: 'Island pine', kind: 'conifer', count: 180, seed: 404, height: 12, spread: 3.1, trunk: .3, bark: 'rough', leafKind: 'needle', palette: ['#2f5530', '#46703a', '#254426', '#1d3d25'] },
  { name: 'Coastal shrub', kind: 'shrub', count: 150, seed: 505, height: 4.2, spread: 1.8, leafSize: 1, trunk: .16, primary: 4, leafCards: 3, bark: 'smooth', leafKind: 'broad', palette: ['#4b7028', '#668b32', '#355b25', '#7b9840'] },
];

function buildBroad(wood, leaves, rand, spec) {
  const phase = rand() * 40, height = spec.height;
  const barkColor = new THREE.Color(spec.bark === 'birch' ? 0xddd9cf : 0x8a7258);
  const trunk = path(V(0, -.15, 0), V((rand() - .5) * .08, 1, (rand() - .5) * .08),
    height * .62, 8, .1, .04, rand);
  wood.tube(trunk, (t) => spec.trunk * (1 - .58 * t) + spec.trunk * .35 * Math.exp(-t * 12), 8,
    barkColor, (t, p) => [.025 * t * t, 0, phase, t * .35]);

  function grow(start, direction, length, radius, depth) {
    const points = path(start, direction, length, depth === 0 ? 5 : depth === 1 ? 3 : 2, .16, .08, rand);
    const flex = .25 + depth * .25 + length * .05;
    wood.tube(points, (t) => Math.max(.018, radius * (1 - .72 * t)), depth === 0 ? 6 : depth === 1 ? 5 : 4,
      barkColor, (t, p) => [flex * t * t, 0, phase + depth, Math.min(1, p.y / height) * .8]);
    if (depth < 2) {
      for (let j = 0; j < 2; j++) {
        const b = at(points, .35 + .6 * (j + 1) / 2);
        const d = branchDir(b.d, .55 + rand() * .35, rand() * TAU);
        grow(b.p, d, length * (.52 + rand() * .15), radius * .55, depth + 1);
      }
    }
    if (depth >= 1) {
      const n = depth === 1 ? 2 : spec.leafCards;
      for (let j = 0; j < n; j++) {
        const b = at(points, .25 + .7 * rand());
        const axis = branchDir(b.d, .4 + rand() * .8, rand() * TAU);
        axis.y += .15 + rand() * .25; axis.normalize();
        const size = spec.leafSize * (.75 + rand() * .55);
        const tint = new THREE.Color(spec.palette[(rand() * spec.palette.length) | 0])
          .offsetHSL(0, 0, (rand() - .5) * .12);
        leaves.card(b.p, axis, size, size * (.9 + rand() * .35), tint,
          phase + rand() * 40, flex, .8);
      }
    }
  }

  for (let i = 0; i < spec.primary; i++) {
    const t = .42 + .53 * (i + 1) / (spec.primary + 1);
    const q = at(trunk, t);
    const direction = branchDir(q.d, .72 + rand() * .35, i * 2.39996 + rand() * .5);
    grow(q.p, direction, spec.spread * (.75 + rand() * .35) * (1 - t * .25), spec.trunk * .48, 0);
  }
}

function buildPalm(wood, leaves, rand, spec) {
  const phase = rand() * 40, height = spec.height;
  const bend = (rand() - .5) * 2.4;
  const curve = new THREE.CatmullRomCurve3([
    V(0, -.2, 0), V(bend * .08, height * .25, 0), V(bend * .4, height * .55, .1),
    V(bend * .8, height * .8, .1), V(bend, height, 0),
  ]);
  const points = curve.getPoints(16), top = points[points.length - 1];
  wood.tube(points, (t) => spec.trunk * (1 - .5 * t) + spec.trunk * .65 * Math.exp(-t * 18), 10,
    new THREE.Color(0x8d7c66), (t) => [0, 0, phase, t * .7]);

  for (let f = 0; f < spec.fronds; f++) {
    const az = f * 2.39996 + rand() * .2;
    const out = V(Math.cos(az), 0, Math.sin(az));
    const elevation = 1.15 - f / spec.fronds * .75 + (rand() - .5) * .2;
    const length = spec.frond * (.8 + rand() * .35);
    const rp = [top.clone()];
    for (let k = 1; k <= 7; k++) {
      const t = k / 7, a = elevation - 1.25 * t * t;
      const d = out.clone().multiplyScalar(Math.cos(a)); d.y = Math.sin(a);
      rp.push(rp[k - 1].clone().addScaledVector(d, length / 7));
    }
    const tint = new THREE.Color(f % 3 === 0 ? 0x6b9138 : 0x4f821c)
      .offsetHSL(0, 0, (rand() - .5) * .08);
    leaves.tube(rp, (t) => .035 * (1 - t) + .006, 5, tint,
      (t, p) => [t * t * .8, t, phase + f, .8]);
    for (const side of [-1, 1]) for (let k = 0; k < 11; k++) {
      const t = .12 + .82 * k / 10, q = at(rp, t);
      let sideDir = q.d.clone().cross(UP);
      if (sideDir.lengthSq() < .001) sideDir = V(1, 0, 0);
      sideDir.normalize();
      const leafUp = sideDir.clone().cross(q.d).normalize();
      const angle = .9 + rand() * .35;
      const d = sideDir.multiplyScalar(side * Math.sin(angle))
        .addScaledVector(q.d, Math.cos(angle)).addScaledVector(leafUp, .12 + rand() * .2).normalize();
      const ll = length * .27 * Math.sin(Math.PI * (t * .85 + .1)) * (.8 + rand() * .35);
      leaves.leaflet(q.p, d, ll, .045 + rand() * .025, tint, phase + f, .5 + t, .8);
    }
  }
}

function buildConifer(wood, leaves, rand, spec) {
  const phase = rand() * 40, height = spec.height;
  const trunk = path(V(0, -.15, 0), V(0, 1, 0), height, 14, .008, .2, rand);
  wood.tube(trunk, (t) => spec.trunk * (1 - t * .96) + spec.trunk * .6 * Math.exp(-t * 18), 8,
    new THREE.Color(0x74503a), (t, p) => [0, 0, phase, p.y / height * .5]);
  for (let i = 0; i < 13; i++) {
    const t = .16 + .8 * i / 13, q = at(trunk, t);
    const profile = Math.pow(1 - t, .8) + .12;
    for (let b = 0; b < 3; b++) {
      const az = i * 2.4 + b * 2.094 + rand() * .2;
      const direction = V(Math.cos(az) * .98, .12 + rand() * .15, Math.sin(az) * .98).normalize();
      const length = spec.spread * profile * (.75 + rand() * .35);
      const points = path(q.p, direction, length, 3, .08, -.05, rand);
      wood.tube(points, (u) => .018 + spec.trunk * .16 * (1 - t) * (1 - u), 4,
        new THREE.Color(0x74503a), (u, p) => [u * u * length * .08, 0, phase + b, p.y / height * .5]);
      for (let card = 0; card < 2; card++) {
        const axis = direction.clone(); axis.y += card ? .28 : .08; axis.normalize();
        const tint = new THREE.Color(spec.palette[(rand() * spec.palette.length) | 0])
          .offsetHSL(0, 0, (rand() - .5) * .1);
        leaves.card(points[1], axis, length * .48, length * (.72 + card * .15), tint,
          phase + i + card, .5 + length * .08, .6,
          card ? V(-direction.z, 0, direction.x) : null);
      }
    }
  }
  const tip = at(trunk, 1).p;
  for (let k = 0; k < 3; k++) {
    leaves.card(tip.clone().add(V(0, -rand() * .5, 0)), V((rand() - .5) * .3, 1, (rand() - .5) * .3),
      .7, 1.4, new THREE.Color(spec.palette[k % spec.palette.length]), phase + k, .3, .5);
  }
}

function buildTreeGeometry(spec) {
  const rand = mulberry32(spec.seed), wood = new GeoBuilder(), leaves = new GeoBuilder();
  if (spec.kind === 'palm') buildPalm(wood, leaves, rand, spec);
  else if (spec.kind === 'conifer') buildConifer(wood, leaves, rand, spec);
  else buildBroad(wood, leaves, rand, spec);
  return { wood: wood.geometry(), leaves: leaves.geometry() };
}

/* --------------------------------------------------------------------------
   Grass clumps adapted from the supplied 20-species grass reference
   -------------------------------------------------------------------------- */
const GRASS_SPECIES = [
  { name: 'Perennial ryegrass', h: .26, w: .012, n: 16, r: .18, bend: 1, base: '#24420f', tip: '#7fa83a', weight: 1.6, wet: .6 },
  { name: 'Tall fescue', h: .4, w: .014, n: 14, r: .15, bend: .9, base: '#213b0e', tip: '#789f35', weight: 1.1, wet: .5, head: 'spike' },
  { name: 'Bermuda grass', h: .14, w: .01, n: 18, r: .19, bend: 1.5, base: '#33501a', tip: '#91b44a', weight: 1, wet: .3 },
  { name: 'Meadow foxtail', h: .54, w: .011, n: 11, r: .12, bend: .7, base: '#2a4a14', tip: '#8cab48', weight: .45, wet: .8, head: 'spike' },
  { name: 'Wild oat', h: .65, w: .01, n: 9, r: .12, bend: .8, base: '#5a5a24', tip: '#c2ad62', weight: .3, wet: .25, head: 'panicle' },
  { name: 'Sedge', h: .36, w: .013, n: 17, r: .14, bend: 1.5, base: '#17360f', tip: '#6b9430', weight: .7, wet: .95 },
  { name: 'Dry straw tussock', h: .3, w: .008, n: 16, r: .16, bend: 1.8, base: '#665329', tip: '#c7ab68', weight: .4, wet: .1 },
];

function makeGrassClump(spec, index, lod) {
  const rand = mulberry32(9000 + index * 101 + lod * 17);
  const rr = (a, b) => a + (b - a) * rand();
  const pos = [], nor = [], col = [], data = [], idx = [];
  const base = new THREE.Color(spec.base), tip = new THREE.Color(spec.tip);
  const headColor = new THREE.Color('#b9a66a'), dry = new THREE.Color('#9a8448');
  const blades = lod ? Math.ceil(spec.n * .45) : spec.n;
  const segments = lod ? 2 : 3;
  const across = lod ? [-1, 1] : [-1, 0, 1];
  const widthMul = lod ? 2.1 : 1;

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
    const lean = isStem ? rr(0, .2) : rr(.05, .55);
    const bend = isStem ? rr(.1, .4) : spec.bend * rr(.5, 1.4);
    const width = (isStem ? spec.w * .3 : spec.w * rr(.75, 1.25)) * widthMul;
    const twist = rr(-1.6, 1.6), phase = rand();
    const dead = !isStem && rand() < .08, shade = rr(.82, 1.15);
    const p = V(direction.x * radius, -.01, direction.z * radius);
    let previous = null;
    const points = [];
    for (let i = 0; i <= segments; i++) {
      const t = i / segments, theta = lean + bend * Math.pow(t, 1.5);
      const tangent = direction.clone().multiplyScalar(Math.sin(theta)).addScaledVector(UP, Math.cos(theta));
      if (i > 0) p.addScaledVector(tangent, length / segments);
      points.push({ p: p.clone(), tan: tangent });
      const side = V(-direction.z, 0, direction.x).applyAxisAngle(tangent, twist * t);
      const face = side.clone().cross(tangent).normalize();
      const w = width * (isStem ? 1 - t * .5 : (1 - Math.pow(t, 2.2)) * (.6 + .4 * Math.min(1, t * 4)));
      const c = base.clone().lerp(tip, Math.pow(t, .9));
      if (dead) c.lerp(dry, .8);
      c.multiplyScalar(shade * (.55 + .45 * Math.min(1, t * 1.8)));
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
    const end = points[points.length - 1], count = lod ? 4 : 9;
    for (let i = 0; i < count; i++) {
      const f = i / count, q = end.p.clone().addScaledVector(end.tan, -f * length * .18);
      const d = V(rr(-1, 1), rr(-.2, 1), rr(-1, 1)).normalize().lerp(end.tan, .5).normalize();
      spikelet(q, d, .018 + spec.h * .025, .0025, phase);
    }
  };

  for (let i = 0; i < blades; i++) strand(false);
  if (spec.head) for (let i = 0; i < (lod ? 1 : 2); i++) strand(true);
  const g = new THREE.BufferGeometry();
  g.setAttribute('position', new THREE.Float32BufferAttribute(pos, 3));
  g.setAttribute('normal', new THREE.Float32BufferAttribute(nor, 3));
  g.setAttribute('color', new THREE.Float32BufferAttribute(col, 3));
  g.setAttribute('aWind', new THREE.Float32BufferAttribute(data, 4));
  g.setIndex(idx);
  g.computeBoundingSphere();
  return g;
}

/* --------------------------------------------------------------------------
   Small deterministic hash for stable, world-aligned grass placement
   -------------------------------------------------------------------------- */
function cellRandom(i, j, k, salt) {
  let h = Math.imul(i, 374761393) + Math.imul(j, 668265263) + Math.imul(k + 1, 1274126177) + salt;
  h = Math.imul(h ^ (h >>> 13), 1274126177);
  return ((h ^ (h >>> 16)) >>> 0) / 4294967296;
}

/* --------------------------------------------------------------------------
   Vegetation system
   -------------------------------------------------------------------------- */
export class Vegetation {
  constructor(scene) {
    this.group = new THREE.Group();
    this.treeGroup = new THREE.Group();
    this.grassGroup = new THREE.Group();
    this.group.add(this.treeGroup, this.grassGroup);
    scene.add(this.group);
    this.settings = { trees: true, grass: true, density: 1, wind: 1 };
    this.uniforms = {
      uTime: uniform(0), uWind: uniform(1), uDir: uniform(new THREE.Vector2(1, .35)),
    };
    this.data = null;
    this.grassCenter = new THREE.Vector2(Infinity, Infinity);
    this.treeGeometries = TREE_SPECIES.map(buildTreeGeometry);
    this.grassGeometries = GRASS_SPECIES.map((s, i) => [makeGrassClump(s, i, 0), makeGrassClump(s, i, 1)]);
    this.materials = this.makeMaterials();
  }

  makeMaterials() {
    const treePosition = () => {
      const a = attribute('aWind', 'vec4'), p = positionLocal;
      const { uTime, uWind, uDir } = this.uniforms;
      const phase = a.z.add(p.x.mul(.37)).add(p.z.mul(.21));
      const gust = sin(p.x.mul(.06).sub(uTime.mul(.45))).mul(.5).add(.5);
      const s = uWind.mul(gust.mul(.8).add(.2));
      const osc = sin(uTime.mul(1.1).add(phase)).mul(.65)
        .add(sin(uTime.mul(2.7).add(phase.mul(2.1))).mul(.35));
      const direction = vec3(uDir.x, 0, uDir.y);
      const side = vec3(uDir.y.negate(), 0, uDir.x);
      const global = direction.mul(a.w.mul(a.w)).mul(s)
        .mul(float(.24).add(sin(uTime.mul(1.25).add(p.x).add(p.z)).mul(.09)));
      const branch = direction.mul(a.x).mul(s).mul(float(.24).add(osc.mul(.22)));
      const flutter = vec3(
        sin(uTime.mul(7).add(phase).add(p.y.mul(3))),
        sin(uTime.mul(9.3).add(p.x.mul(4)).add(phase)),
        sin(uTime.mul(8.1).add(p.z.mul(4))),
      ).mul(a.y).mul(s).mul(.05);
      return p.add(global).add(branch).add(side.mul(a.x).mul(s).mul(osc).mul(.13)).add(flutter);
    };
    const grassPosition = () => {
      const a = attribute('aWind', 'vec4'), p = positionLocal;
      const { uTime, uWind, uDir } = this.uniforms;
      const phase = a.z, k = a.x;
      const gust = sin(p.x.mul(.12).add(p.z.mul(.08)).sub(uTime.mul(1.4))).mul(.5).add(.5);
      const sway = sin(uTime.mul(2.2).add(phase.mul(TAU)).add(p.x.mul(.8))).mul(.18);
      const direction = vec3(uDir.x, 0, uDir.y);
      const offset = direction.mul(k).mul(uWind).mul(gust.add(sway)).mul(.16);
      const flutter = vec3(sin(uTime.mul(7).add(phase.mul(40))), 0,
        cos(uTime.mul(6).add(phase.mul(23)))).mul(k).mul(uWind).mul(.008);
      return p.add(offset).add(flutter);
    };
    const material = (map, kind, leaf = false) => {
      const m = new THREE.MeshStandardNodeMaterial({
        vertexColors: !map, side: leaf ? THREE.DoubleSide : THREE.FrontSide,
        roughness: leaf ? .72 : .9, metalness: 0,
      });
      if (map && leaf) {
        // Keep the standard colour path for the visible leaves, and provide
        // the same textured alpha to the shadow pass explicitly.
        const tex = texture(map, uv());
        m.map = map;
        m.castShadowNode = vec4(tex.rgb, tex.a);
        m.alphaTest = .22;
        m.alphaToCoverage = true;
        m.shadowSide = THREE.DoubleSide;
      } else if (map) m.map = map;
      m.emissive.set(kind === 'grass' ? 0x0a1204 : leaf ? 0x071006 : 0x000000);
      m.emissiveIntensity = leaf || kind === 'grass' ? .22 : 0;
      m.positionNode = kind === 'grass' ? grassPosition() : treePosition();
      return m;
    };
    return {
      trees: TREE_SPECIES.map((spec) => ({
        wood: material(barkTexture(spec.bark), 'tree'),
        leaves: material(spec.kind === 'palm' ? null : leafTexture(spec.leafKind, spec.palette), 'tree', true),
      })),
      grass: material(null, 'grass', true),
    };
  }

  clearGroup(group) {
    for (const child of group.children) child.dispose?.();
    group.clear();
  }

  build(data, camera) {
    this.clearGroup(this.treeGroup);
    this.clearGroup(this.grassGroup);
    this.data = data;
    this.heights = data.heights;
    this.layout = data.layout;
    this.routeTex = data.routeTex;
    this.seed = data.params.seed;
    this.rand = mulberry32(this.seed ^ 0x7e57);
    this.noise = createNoise(this.seed + 71);
    this.grassCenter.set(Infinity, Infinity);
    this.placeTrees();
    if (camera && this.settings.grass) this.rebuildGrass(camera.position.x, camera.position.z);
  }

  routeDistance(x, z, channel) {
    if (!this.routeTex) return Infinity;
    const i = clamp(Math.round(x + HALF), 0, N - 1), j = clamp(Math.round(z + HALF), 0, N - 1);
    return this.routeTex[(j * N + i) * 4 + channel] / 255 * 8;
  }

  routeClear(x, z, tree = false) {
    const limits = tree ? [7, 4.5, 3, 3] : [4.5, 2.8, 2, 2];
    for (let channel = 0; channel < 4; channel++)
      if (this.routeDistance(x, z, channel) < limits[channel]) return false;
    return true;
  }

  siteClear(x, z, scale = 1, margin = 0) {
    for (const key of ['port', 'fort', 'camp']) {
      const p = this.layout?.[key];
      if (p && Math.hypot(x - p.x, z - p.z) < p.r * scale + margin) return false;
    }
    return true;
  }

  slopeAt(x, z, reach = 2) {
    return Math.hypot(
      sampleHeight(this.heights, x + reach, z) - sampleHeight(this.heights, x - reach, z),
      sampleHeight(this.heights, x, z + reach) - sampleHeight(this.heights, x, z - reach),
    ) / (2 * reach);
  }

  placeTrees() {
    const placements = TREE_SPECIES.map(() => []);
    const matrix = new THREE.Matrix4(), quaternion = new THREE.Quaternion(), scale = V();
    const add = (index, x, z) => {
      if (Math.abs(x) > HALF - 20 || Math.abs(z) > HALF - 20) return false;
      const h = sampleHeight(this.heights, x, z), spec = TREE_SPECIES[index];
      const minHeight = spec.kind === 'palm' ? .45 : 3.8;
      const maxHeight = spec.kind === 'palm' ? 38 : spec.kind === 'conifer' ? 180 : 150;
      const maxSlope = spec.kind === 'conifer' ? .85 : spec.kind === 'palm' ? .65 : .62;
      if (h < minHeight || h > maxHeight || this.slopeAt(x, z) > maxSlope) return false;
      if (!this.routeClear(x, z, true) || !this.siteClear(x, z, 1, 8)) return false;
      const s = (.78 + this.rand() * .48) * (spec.kind === 'shrub' ? .9 : 1);
      quaternion.setFromAxisAngle(UP, this.rand() * TAU);
      scale.set(s * (.9 + this.rand() * .2), s, s * (.9 + this.rand() * .2));
      matrix.compose(V(x, h - .12, z), quaternion, scale);
      const tint = new THREE.Color(0xffffff).offsetHSL((this.rand() - .5) * .035,
        (this.rand() - .5) * .12, (this.rand() - .5) * .16);
      placements[index].push({ matrix: matrix.clone(), tint });
      return true;
    };

    TREE_SPECIES.forEach((spec, index) => {
      let placed = 0, attempts = 0;
      const maxAttempts = spec.count * 100;
      while (placed < spec.count && attempts++ < maxAttempts) {
        const x = this.rand() * SIZE - HALF, z = this.rand() * SIZE - HALF;
        const h = sampleHeight(this.heights, x, z);
        if (spec.kind === 'palm' ? h < .45 || h > 38 : h < 3.8 || h > (spec.kind === 'conifer' ? 180 : 150)) continue;
        const forest = .5 + .5 * this.noise.fbm(x * .006 + 13, z * .006 - 8, 3);
        const lowland = 1 - smoothstep(70, 160, h) * .75;
        const chance = spec.kind === 'palm'
          ? (h < 18 ? .68 : .15)
          : (smoothstep(.25, .7, forest) * .95 + .06) * lowland;
        if (this.rand() > chance || !add(index, x, z)) continue;
        placed++;
      }
    });

    // Guarantee recognisable palms around the coves used by the cameras.
    for (const cove of this.layout?.coves || []) {
      const dx = cove.x - cove.beach.x, dz = cove.z - cove.beach.z;
      const length = Math.hypot(dx, dz) || 1, nx = dx / length, nz = dz / length;
      const sx = -nz, sz = nx;
      // A few shoreline specimens sit in the eye-level camera's field of view.
      for (const [seaward, side] of [[8, 14], [12, -16], [18, 22], [5, -10], [22, 10], [26, -8], [30, 18]])
        add(0, cove.beach.x + nx * seaward + sx * side, cove.beach.z + nz * seaward + sz * side);
      for (let i = 0; i < 36; i++) {
        const x = cove.beach.x + (this.rand() - .5) * 110;
        const z = cove.beach.z + (this.rand() - .5) * 110;
        add(0, x, z);
      }
    }

    placements.forEach((list, index) => {
      if (!list.length) return;
      const geometry = this.treeGeometries[index], materials = this.materials.trees[index];
      const wood = new THREE.InstancedMesh(geometry.wood, materials.wood, list.length);
      const leaves = new THREE.InstancedMesh(geometry.leaves, materials.leaves, list.length);
      list.forEach((item, i) => {
        wood.setMatrixAt(i, item.matrix); leaves.setMatrixAt(i, item.matrix); leaves.setColorAt(i, item.tint);
      });
      for (const mesh of [wood, leaves]) {
        mesh.instanceMatrix.needsUpdate = true;
        mesh.castShadow = mesh.receiveShadow = true;
        mesh.computeBoundingSphere();
        this.treeGroup.add(mesh);
      }
      if (leaves.instanceColor) leaves.instanceColor.needsUpdate = true;
    });
  }

  validGrass(x, z, i, j) {
    if (Math.abs(x) > HALF - 1 || Math.abs(z) > HALF - 1) return -1;
    const h = sampleHeight(this.heights, x, z);
    if (h < .35 || h > 195 || this.slopeAt(x, z, 1) > 1.35) return -1;
    if (!this.routeClear(x, z) || !this.siteClear(x, z, .72, 0)) return -1;
    const dune = smoothstep(.35, 3.5, h);
    if (cellRandom(i, j, 3, this.seed + 991) > dune) return -1;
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

  populateGrass(x, z, radius, spacing, mode, buckets) {
    const i0 = Math.floor((x - radius) / spacing), i1 = Math.ceil((x + radius) / spacing);
    const j0 = Math.floor((z - radius) / spacing), j1 = Math.ceil((z + radius) / spacing);
    const matrix = new THREE.Matrix4(), q = new THREE.Quaternion(), qy = new THREE.Quaternion(), qt = new THREE.Quaternion();
    const p = V(), s = V(), normal = V();
    for (let i = i0; i <= i1; i++) for (let j = j0; j <= j1; j++) {
      const px = (i + .5 + (cellRandom(i, j, 0, this.seed) - .5) * .9) * spacing;
      const pz = (j + .5 + (cellRandom(i, j, 1, this.seed) - .5) * .9) * spacing;
      const distance = Math.hypot(px - x, pz - z);
      if (mode === 'detail' ? distance > radius
        : mode === 'mid' ? distance < 10 || distance > radius
          : distance < 34 || distance > radius) continue;
      if (cellRandom(i, j, 5, this.seed + 77) > this.settings.density) continue;
      const h = this.validGrass(px, pz, i, j);
      if (h < 0) continue;
      let edge = 1;
      if (mode === 'detail') edge = 1 - smoothstep(radius - 3, radius, distance);
      else if (mode === 'mid') edge = smoothstep(10, 14, distance) * (1 - smoothstep(radius - 6, radius, distance));
      else edge = smoothstep(34, 42, distance) * (1 - smoothstep(radius - 10, radius, distance));
      if (edge < .015) continue;
      const id = this.pickGrassSpecies(px, pz, h, i, j);
      normal.set(
        sampleHeight(this.heights, px - .35, pz) - sampleHeight(this.heights, px + .35, pz), .7,
        sampleHeight(this.heights, px, pz - .35) - sampleHeight(this.heights, px, pz + .35),
      ).normalize().lerp(UP, .55).normalize();
      qt.setFromUnitVectors(UP, normal);
      qy.setFromAxisAngle(UP, cellRandom(i, j, 6, this.seed) * TAU);
      q.multiplyQuaternions(qt, qy);
      const scale = (.78 + cellRandom(i, j, 7, this.seed) * .48)
        * (.78 + .5 * (.5 + .5 * this.noise.simplex(px * .5, pz * .5))) * edge;
      s.set(scale * (.85 + cellRandom(i, j, 8, this.seed) * .3),
        scale * (.8 + cellRandom(i, j, 9, this.seed) * .4), scale);
      matrix.compose(p.set(px, h - .025, pz), q, s);
      const tint = new THREE.Color(0xffffff).offsetHSL((cellRandom(i, j, 10, this.seed) - .5) * .04,
        (cellRandom(i, j, 11, this.seed) - .5) * .18, (cellRandom(i, j, 12, this.seed) - .5) * .2);
      buckets[id].push({ matrix: matrix.clone(), tint });
    }
  }

  rebuildGrass(x, z) {
    if (!this.data) return;
    this.clearGroup(this.grassGroup);
    const detail = GRASS_SPECIES.map(() => []), mid = GRASS_SPECIES.map(() => []), far = GRASS_SPECIES.map(() => []);
    this.populateGrass(x, z, 12, .34, 'detail', detail);
    this.populateGrass(x, z, 36, .62, 'mid', mid);
    this.populateGrass(x, z, 80, 1.25, 'far', far);
    [[detail, 0], [mid, 1], [far, 1]].forEach(([buckets, lod]) => buckets.forEach((list, id) => {
      if (!list.length) return;
      const mesh = new THREE.InstancedMesh(this.grassGeometries[id][lod], this.materials.grass, list.length);
      list.forEach((item, i) => { mesh.setMatrixAt(i, item.matrix); mesh.setColorAt(i, item.tint); });
      mesh.instanceMatrix.needsUpdate = true;
      if (mesh.instanceColor) mesh.instanceColor.needsUpdate = true;
      mesh.receiveShadow = true;
      mesh.castShadow = false;
      mesh.computeBoundingSphere();
      this.grassGroup.add(mesh);
    }));
    this.grassCenter.set(x, z);
    this.grassGroup.visible = this.settings.grass;
  }

  refreshGrass(camera) {
    if (camera) this.rebuildGrass(camera.position.x, camera.position.z);
  }

  update(camera, dt) {
    const time = this.uniforms.uTime.value + dt;
    this.uniforms.uTime.value = time;
    const angle = .25 + .55 * Math.sin(time * .07) + .25 * Math.sin(time * .19 + 2);
    this.uniforms.uDir.value.set(Math.cos(angle), Math.sin(angle));
    this.uniforms.uWind.value = this.settings.wind;
    this.treeGroup.visible = this.settings.trees;
    this.grassGroup.visible = this.settings.grass;
    if (this.data && this.settings.grass) {
      const dx = camera.position.x - this.grassCenter.x, dz = camera.position.z - this.grassCenter.y;
      if (dx * dx + dz * dz > 144) this.rebuildGrass(camera.position.x, camera.position.z);
    }
  }
}
