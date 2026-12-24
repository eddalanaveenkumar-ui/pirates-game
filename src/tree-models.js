import * as THREE from 'three/webgpu';
import { clamp } from './config.js';
import { mulberry32 } from './noise.js';

const TAU = Math.PI * 2;
const UP = new THREE.Vector3(0, 1, 0);
export const V = (x = 0, y = 0, z = 0) => new THREE.Vector3(x, y, z);

/* Geometry is generated once per model and LOD, then shared by all instances. */
class GeoBuilder {
  constructor(detail = 2) {
    this.detail = detail;
    this.p = []; this.n = []; this.uv = []; this.c = []; this.w = []; this.i = [];
  }
  get count() { return this.p.length / 3; }
  v(p, n, uv, c, wind) {
    this.p.push(p.x, p.y, p.z); this.n.push(n.x, n.y, n.z);
    this.uv.push(uv[0], uv[1]); this.c.push(c.r, c.g, c.b); this.w.push(...wind);
    return this.count - 1;
  }
  grid(start, cols, rows) {
    for (let y = 0; y < rows; y++) for (let x = 0; x < cols; x++) {
      const a = start + y * (cols + 1) + x, b = a + cols + 1;
      this.i.push(a, a + 1, b, a + 1, b + 1, b);
    }
  }
  tube(points, radius, sides, tint, wind, uvScale = 1) {
    if (this.detail < 2 && points.length > 5) {
      const stride = this.detail === 0 ? 3 : 2;
      points = points.filter((_, i) => i % stride === 0 || i === points.length - 1);
    }
    sides = this.detail === 0 ? Math.min(sides, 4) : this.detail === 1 ? Math.min(sides, 6) : sides;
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
      } else frame.addScaledVector(tangent, -frame.dot(tangent)).normalize();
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
    if (sideHint) side = sideHint.clone().addScaledVector(ax, -sideHint.dot(ax));
    else {
      const ref = V(Math.sin(phase * 12.3), Math.cos(phase * 7.1), Math.sin(phase * 3.7));
      side = ax.clone().cross(ref);
    }
    if (side.lengthSq() < .0001) side = ax.clone().cross(V(1, 0, 0));
    side.normalize();
    const normal = side.clone().cross(ax).normalize();
    const start = this.count, steps = this.detail < 2 ? 1 : 2;
    for (let y = 0; y <= steps; y++) for (let x = 0; x <= steps; x++) {
      const px = x / steps - .5, py = y / steps;
      const p = base.clone().addScaledVector(side, px * width)
        .addScaledVector(ax, py * height)
        .addScaledVector(normal, (px * px * .8 + py * py * .18) * width);
      this.v(p, normal, [x / steps, py], tint, [flex * py, py, phase + px, sway * py]);
    }
    this.grid(start, steps, steps);
  }
  leaflet(base, direction, length, width, tint, phase, flex, sway) {
    const ax = direction.clone().normalize();
    let side = ax.clone().cross(UP);
    if (side.lengthSq() < .001) side = V(1, 0, 0);
    side.normalize();
    const normal = side.clone().cross(ax).normalize();
    const start = this.count, segments = this.detail < 2 ? 1 : 2;
    for (let k = 0; k <= segments; k++) {
      const t = k / segments;
      const center = base.clone().addScaledVector(ax, length * t);
      center.y -= length * .1 * t * t;
      const w = width * Math.max(.04, Math.sin(Math.PI * (.08 + t * .84))) * (1 - t * .2);
      for (const s of [-1, 1]) {
        const p = center.clone().addScaledVector(side, s * w);
        this.v(p, normal, [s < 0 ? 0 : 1, t], tint, [flex * t * t, t, phase, sway * t]);
      }
    }
    this.grid(start, 1, segments);
  }
  blob(center, scale, tint, phase) {
    const start = this.count;
    const vertices = [[0, 1, 0], [0, -1, 0], [-1, 0, 0], [1, 0, 0], [0, 0, 1], [0, 0, -1]];
    const faces = [[0, 2, 4], [0, 4, 3], [0, 3, 5], [0, 5, 2], [1, 4, 2], [1, 3, 4], [1, 5, 3], [1, 2, 5]];
    for (const [x, y, z] of vertices) {
      const p = center.clone().add(V(x * scale.x, y * scale.y, z * scale.z));
      this.v(p, V(x, y, z).normalize(), [x * .5 + .5, z * .5 + .5], tint, [.25, .5, phase, .35]);
    }
    for (const face of faces) this.i.push(start + face[0], start + face[1], start + face[2]);
  }
  geometry() {
    const g = new THREE.BufferGeometry();
    g.setAttribute('position', new THREE.Float32BufferAttribute(this.p, 3));
    g.setAttribute('normal', new THREE.Float32BufferAttribute(this.n, 3));
    g.setAttribute('uv', new THREE.Float32BufferAttribute(this.uv, 2));
    g.setAttribute('color', new THREE.Float32BufferAttribute(this.c, 3));
    g.setAttribute('aWind', new THREE.Float32BufferAttribute(this.w, 4));
    g.setIndex(this.i); g.computeBoundingSphere();
    return g;
  }
}

function path(start, direction, length, segments, gnarl, up, rand) {
  const points = [start.clone()], d = direction.clone().normalize();
  for (let i = 0; i < segments; i++) {
    d.x += (rand() - .5) * gnarl; d.z += (rand() - .5) * gnarl; d.y += up / segments;
    d.normalize(); points.push(points[i].clone().addScaledVector(d, length / segments));
  }
  return points;
}
function at(points, t) {
  const f = clamp(t, 0, 1) * (points.length - 1), i = Math.min(Math.floor(f), points.length - 2);
  return { p: points[i].clone().lerp(points[i + 1], f - i), d: points[i + 1].clone().sub(points[i]).normalize() };
}
function branchDir(direction, angle, azimuth) {
  const axis = direction.clone().cross(Math.abs(direction.y) > .9 ? V(1, 0, 0) : UP).normalize();
  axis.applyAxisAngle(direction, azimuth);
  return direction.clone().applyAxisAngle(axis, angle).normalize();
}

/* Procedural textures use the same visual vocabulary as the supplied reference. */
export function canvasTexture(size, draw, repeat = false) {
  const canvas = document.createElement('canvas'); canvas.width = canvas.height = size;
  draw(canvas.getContext('2d'), size);
  const t = new THREE.CanvasTexture(canvas);
  t.wrapS = t.wrapT = repeat ? THREE.RepeatWrapping : THREE.ClampToEdgeWrapping;
  t.colorSpace = THREE.SRGBColorSpace; t.anisotropy = 4;
  return t;
}

export function barkTexture(kind) {
  return canvasTexture(256, (g, s) => {
    const rand = mulberry32(kind.length * 991 + 17);
    const bases = { rough: '#6b5a48', ring: '#8d7c66', smooth: '#918678', birch: '#ddd9cf', red: '#74503a', bamboo: '#8d9c3c' };
    g.fillStyle = bases[kind] || bases.rough; g.fillRect(0, 0, s, s);
    for (let i = 0; i < 3200; i++) {
      g.fillStyle = rand() > .5 ? 'rgba(210,190,155,.22)' : 'rgba(40,32,24,.18)';
      g.fillRect(rand() * s, rand() * s, 1 + rand() * 3, 2 + rand() * 9);
    }
    if (kind === 'rough' || kind === 'smooth' || kind === 'red') {
      for (let i = 0; i < 90; i++) {
        let x = rand() * s, y = rand() * s; g.beginPath(); g.moveTo(x, y);
        for (let k = 0; k < 5; k++) { x += (rand() - .5) * 9; y += 5 + rand() * 13; g.lineTo(x, y); }
        g.strokeStyle = 'rgba(25,17,10,.55)'; g.lineWidth = 1 + rand() * 3; g.stroke();
      }
    }
    if (kind === 'ring') for (let y = 0; y < s; y += 22) {
      g.fillStyle = 'rgba(55,42,29,.45)'; g.fillRect(0, y, s, 3);
      g.fillStyle = 'rgba(220,200,155,.25)'; g.fillRect(0, y + 4, s, 2);
    }
    if (kind === 'birch') for (let i = 0; i < 100; i++) {
      g.fillStyle = 'rgba(30,26,22,.7)'; g.beginPath();
      g.ellipse(rand() * s, rand() * s, 3 + rand() * 15, 1 + rand() * 3, 0, 0, TAU); g.fill();
    }
    if (kind === 'bamboo') for (let y = 0; y < s; y += 32) {
      g.fillStyle = 'rgba(40,65,20,.5)'; g.fillRect(0, y, s, 4);
      g.fillStyle = 'rgba(220,220,120,.25)'; g.fillRect(0, y + 5, s, 2);
    }
  }, true);
}

export function leafTexture(kind, palette) {
  return canvasTexture(256, (g, s) => {
    const rand = mulberry32(kind.length * 1777 + palette.length * 31);
    g.clearRect(0, 0, s, s); g.lineCap = 'round';
    g.strokeStyle = '#4a3a22'; g.lineWidth = 4;
    g.beginPath(); g.moveTo(s * .5, s * .98); g.quadraticCurveTo(s * .47, s * .55, s * .5, s * .12); g.stroke();
    const leaf = (x, y, length, width, angle, fill) => {
      g.save(); g.translate(x, y); g.rotate(angle); g.fillStyle = fill; g.beginPath(); g.moveTo(0, 0);
      if (kind === 'oak' || kind === 'maple') {
        const lobes = kind === 'oak' ? 5 : 7;
        for (let k = 0; k <= lobes; k++) {
          const t = k / lobes, w = width * (.35 + .65 * Math.sin(Math.PI * t)) * (k % 2 ? .65 : 1);
          g.lineTo(w, -length * t);
        }
        for (let k = lobes; k >= 0; k--) {
          const t = k / lobes, w = width * (.35 + .65 * Math.sin(Math.PI * t)) * (k % 2 ? .65 : 1);
          g.lineTo(-w, -length * t);
        }
      } else {
        g.bezierCurveTo(width, -length * .25, width, -length * .7, 0, -length);
        g.bezierCurveTo(-width, -length * .7, -width, -length * .25, 0, 0);
      }
      g.fill(); g.strokeStyle = 'rgba(235,235,210,.38)'; g.lineWidth = 1;
      g.beginPath(); g.moveTo(0, 0); g.lineTo(0, -length * .9); g.stroke(); g.restore();
    };
    const branches = kind === 'needle' ? 22 : 34;
    for (let i = 0; i < branches; i++) {
      const y = s * .9 - i * (s * .72 / branches), side = i % 2 ? 1 : -1;
      const reach = kind === 'needle' ? 35 + rand() * 45 : 25 + rand() * 65;
      const x = s * .5 + side * reach * .45;
      g.strokeStyle = '#4a3a22'; g.lineWidth = kind === 'needle' ? 2 : 3;
      g.beginPath(); g.moveTo(s * .5, y + 10); g.lineTo(x, y); g.stroke();
      if (kind === 'needle') {
        for (let k = 0; k < 9; k++) {
          const t = k / 8, bx = s * .5 + (x - s * .5) * t, by = y + 10 * (1 - t);
          g.strokeStyle = palette[(rand() * palette.length) | 0]; g.lineWidth = 1.2;
          for (const d of [-1, 1]) { g.beginPath(); g.moveTo(bx, by); g.lineTo(bx + d * (8 + rand() * 15), by - 8 - rand() * 17); g.stroke(); }
        }
      } else {
        const count = kind === 'tropical' ? 12 : 14;
        for (let k = 0; k < count; k++) {
          const t = k / count, lx = s * .5 + (x - s * .5) * t + (rand() - .5) * 12;
          const ly = y + 10 * (1 - t) + (rand() - .5) * 8;
          const length = (kind === 'tropical' ? 38 : 32) + rand() * 26;
          const width = kind === 'tropical' ? 9 + rand() * 8 : 11 + rand() * 12;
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

// Leaf geometry carries a neutral tint; the instance colour supplies the species palette.
const leafTint = (rand) => new THREE.Color(0xffffff).multiplyScalar(.82 + rand() * .18);

export const GREEN = ['#3f6f1c', '#588a24', '#2f5a17', '#6e9a2c'];
const DARK = ['#1f4a1c', '#2f6126', '#183a16', '#35662a'];
const LIME = ['#8fb52e', '#a8c840', '#739a22', '#6b982b'];
const SILVER = ['#6f8b58', '#829b68', '#5f7d4d', '#8aa477'];
const BLUE = ['#46707a', '#5f8c92', '#345862', '#527f78'];
const RED = ['#a8201c', '#c93a24', '#7c1414', '#b8321a'];
const PINK = ['#f08cb4', '#ffb8d0', '#e0689c', '#f59cbc'];
const PURPLE = ['#5a1e3c', '#7a2c50', '#40142c', '#8a68d8'];
const YELLOW = ['#e4c022', '#f2d848', '#c49c16', '#e8bc22'];
const WHITE = ['#f4f2e8', '#ffffff', '#dce6c8', '#eee6da'];
const ORANGE = ['#e07a18', '#f09a28', '#b85a10', '#d9581c'];

export const TREE_MODELS = {
  coconut: { kind: 'palm', height: 11, spread: 4.8, trunk: .28, frond: 4.8, fronds: 12, bark: 'ring', leafKind: 'tropical', palette: GREEN },
  oak: { kind: 'broad', height: 9, spread: 3.1, trunk: .38, primary: 5, leafCards: 3, leafSize: 1.35, bark: 'rough', leafKind: 'oak', palette: GREEN },
  maple: { kind: 'broad', height: 8.5, spread: 3.3, trunk: .34, primary: 5, leafCards: 3, leafSize: 1.25, bark: 'smooth', leafKind: 'maple', palette: GREEN },
  birch: { kind: 'broad', height: 10, spread: 2.5, trunk: .22, primary: 5, leafCards: 3, leafSize: 1.05, bark: 'birch', leafKind: 'oval', palette: LIME },
  willow: { kind: 'broad', height: 9, spread: 3.4, trunk: .45, primary: 5, leafCards: 3, leafSize: 1.2, bark: 'rough', leafKind: 'long', hang: true, palette: GREEN },
  pine: { kind: 'conifer', height: 12, spread: 3.1, trunk: .3, bark: 'rough', leafKind: 'needle', palette: DARK },
  spruce: { kind: 'conifer', height: 13, spread: 3.3, trunk: .3, bark: 'rough', leafKind: 'needle', palette: DARK },
  cypress: { kind: 'conifer', height: 10, spread: 1.15, trunk: .22, column: true, bark: 'rough', leafKind: 'needle', palette: DARK },
  poplar: { kind: 'conifer', height: 12, spread: 2, trunk: .3, column: true, bark: 'smooth', leafKind: 'round', palette: GREEN },
  acacia: { kind: 'broad', height: 7, spread: 4.2, trunk: .35, primary: 5, leafCards: 3, leafSize: 1.1, flat: true, bark: 'rough', leafKind: 'fern', palette: GREEN },
  baobab: { kind: 'broad', height: 10, spread: 4.5, trunk: 1.1, primary: 5, leafCards: 2, leafSize: 1.1, swell: .35, bark: 'smooth', leafKind: 'oval', palette: GREEN },
  banyan: { kind: 'broad', height: 8, spread: 4, trunk: .75, primary: 6, leafCards: 3, leafSize: 1.25, roots: true, bark: 'smooth', leafKind: 'broad', palette: DARK },
  olive: { kind: 'broad', height: 5.5, spread: 2.2, trunk: .5, primary: 5, leafCards: 3, leafSize: .8, bark: 'smooth', leafKind: 'long', palette: SILVER },
  magnolia: { kind: 'broad', height: 7, spread: 2.8, trunk: .3, primary: 5, leafCards: 3, leafSize: 1.15, bark: 'smooth', leafKind: 'broad', palette: DARK },
  ginkgo: { kind: 'broad', height: 9, spread: 3.8, trunk: .35, primary: 5, leafCards: 3, leafSize: 1.1, bark: 'smooth', leafKind: 'round', palette: GREEN },
  dead: { kind: 'broad', height: 8, spread: 3.2, trunk: .4, primary: 5, leafCards: 0, leafSize: 1, bark: 'smooth', leaf: null, palette: GREEN },
  bamboo: { kind: 'bamboo', height: 10, spread: 1.5, trunk: .11, bark: 'bamboo', leafKind: 'long', palette: LIME },
  banana: { kind: 'banana', height: 4.2, spread: 2.8, trunk: .24, bark: 'smooth', leafKind: 'tropical', palette: GREEN },
  fan: { kind: 'palm', height: 7, spread: 3.8, trunk: .34, frond: 3.8, fronds: 14, fan: true, bark: 'ring', leafKind: 'tropical', palette: GREEN },
  shrub: { kind: 'shrub', height: 4.2, spread: 1.8, trunk: .16, primary: 4, leafCards: 3, leafSize: 1, bark: 'smooth', leafKind: 'broad', palette: GREEN },
};

Object.keys(TREE_MODELS).forEach((key, index) => { TREE_MODELS[key].seed = 101 + index * 137; });

const S = (name, model, count, options = {}) => ({ ...TREE_MODELS[model], ...options, name, model, count });

/* Every named variety in the supplied tree collection is represented. Variants
   share a model geometry, while their palette and scale remain independent. */
export const TREE_SPECIES = [
  S('Coconut Palm', 'coconut', 100),
  S('English Oak', 'oak', 420),
  S('Red Maple', 'maple', 8, { palette: RED }),
  S('Silver Birch', 'birch', 170),
  S('Weeping Willow', 'willow', 110),
  S('Scots Pine', 'pine', 330),
  S('Norway Spruce', 'spruce', 280),
  S('Italian Cypress', 'cypress', 90),
  S('Lombardy Poplar', 'poplar', 140),
  S('Cherry Blossom', 'maple', 10, { height: 6.5, palette: PINK }),
  S('Jacaranda', 'oak', 8, { palette: PURPLE }),
  S('Umbrella Acacia', 'acacia', 170),
  S('Baobab', 'baobab', 55),
  S('Banyan', 'banyan', 80),
  S('Ancient Olive', 'olive', 110),
  S('Magnolia', 'magnolia', 90),
  S('Golden Ginkgo', 'ginkgo', 8, { palette: YELLOW }),
  S('Dead Snag', 'dead', 18),
  S('Giant Bamboo', 'bamboo', 130),
  S('Banana Plant', 'banana', 90),
  S('Fan Palm', 'fan', 75),

  S('White Oak', 'oak', 170, { height: 10, spread: 3.8, trunk: .6 }),
  S('Scarlet Oak', 'oak', 7, { palette: RED }),
  S('Sugar Maple', 'maple', 7, { palette: ORANGE }),
  S('Japanese Maple', 'maple', 5, { height: 5, spread: 2.2, palette: RED }),
  S('Norway Maple', 'maple', 7, { palette: YELLOW }),
  S('European Beech', 'oak', 210, { height: 12, spread: 4.2, trunk: .65, bark: 'smooth' }),
  S('Copper Beech', 'oak', 5, { height: 12, spread: 4, palette: PURPLE }),
  S('American Elm', 'oak', 150, { height: 10, spread: 3.4 }),
  S('Zelkova', 'oak', 7, { palette: ORANGE }),
  S('Linden', 'poplar', 130, { height: 10, spread: 3.2, column: false, leafKind: 'round' }),
  S('Quaking Aspen', 'birch', 7, { palette: YELLOW }),
  S('River Birch', 'birch', 90, { height: 9, spread: 3 }),
  S('Black Alder', 'oak', 90, { palette: DARK }),
  S('Ash', 'oak', 130, { height: 10, leafKind: 'long' }),
  S('White Willow', 'willow', 70, { palette: SILVER }),
  S('Golden Willow', 'willow', 7, { palette: YELLOW }),
  S('Weeping Cherry', 'willow', 7, { height: 6, palette: PINK }),
  S('Wisteria Tree', 'willow', 5, { height: 7, palette: PURPLE }),
  S('White Cherry', 'maple', 5, { height: 6, palette: WHITE }),
  S('Apple Tree', 'shrub', 75, { height: 4.5 }),
  S('Pear Blossom', 'shrub', 5, { height: 3.8, palette: WHITE }),
  S('Flame Tree', 'acacia', 5, { palette: RED }),
  S('Rain Tree', 'acacia', 90, { height: 10, spread: 4.8 }),
  S('Silk Tree', 'acacia', 5, { height: 5, palette: PINK }),
  S('Holly', 'shrub', 65, { height: 3.5, palette: DARK }),
  S('Eucalyptus', 'poplar', 7, { height: 12, spread: 3.2, palette: BLUE }),
  S('Cork Oak', 'oak', 90, { height: 8, spread: 3.8, trunk: .6 }),
  S('Juniper Elder', 'shrub', 5, { height: 4, palette: BLUE }),
  S('Fig Tree', 'shrub', 75, { height: 4.8, spread: 2.5 }),
  S('Kapok', 'baobab', 45, { height: 12, spread: 4.5, trunk: .8 }),

  S('Douglas Fir', 'spruce', 210, { height: 13, spread: 3.2 }),
  S('Blue Spruce', 'spruce', 7, { height: 9, palette: BLUE }),
  S('Silver Fir', 'spruce', 90, { height: 11, palette: SILVER }),
  S('Cedar of Lebanon', 'spruce', 55, { height: 9, spread: 5, trunk: .55 }),
  S('Himalayan Cedar', 'spruce', 55, { height: 11, spread: 3.8, palette: SILVER }),
  S('Giant Sequoia', 'spruce', 45, { height: 15, spread: 3, trunk: .85, bark: 'red' }),
  S('Stone Pine', 'pine', 75, { height: 9, spread: 4, trunk: .35, bark: 'red' }),
  S('Black Pine', 'pine', 90, { height: 8, palette: DARK }),
  S('Autumn Larch', 'pine', 7, { height: 10, palette: YELLOW }),
  S('Bald Cypress', 'cypress', 7, { height: 11, spread: 2.8, column: false, palette: ORANGE }),
  S('Arborvitae', 'cypress', 75, { height: 6, spread: 1.3 }),

  S('Royal Palm', 'coconut', 75, { height: 12, frond: 4.6, fronds: 18 }),
  S('Date Palm', 'coconut', 55, { height: 8, spread: 4.2, frond: 4.2, fronds: 20, palette: ['#6c8648', '#758f4c', '#5b783e'] }),
  S('Queen Palm', 'coconut', 55, { height: 9, trunk: .22, bend: 1, frond: 4.4, fronds: 18 }),
  S('Leaning Coconut', 'coconut', 45, { height: 9, bend: 4.5, frond: 4.8, fronds: 20 }),
  S('Dwarf Coconut', 'coconut', 35, { height: 4, frond: 3.8, fronds: 18, palette: LIME }),
  S('Windmill Palm', 'fan', 45, { height: 6, frond: 2.8, fronds: 18 }),
  S('Silver Fan Palm', 'fan', 35, { height: 9, frond: 3.4, fronds: 20, palette: SILVER }),
  S('Golden Bamboo', 'bamboo', 75, { height: 8, palette: LIME }),
  S('Giant Banana', 'banana', 55, { height: 5 }),
];

function buildBroad(wood, leaves, rand, spec) {
  const phase = rand() * 40, height = spec.height, detail = spec.detail;
  const barkColor = new THREE.Color(spec.bark === 'birch' ? 0xddd9cf : 0x8a7258);
  if (detail === 0) {
    // A compact crown silhouette is sufficient beyond the middle LOD.
    const trunk = path(V(0, -.15, 0), V(0, 1, 0), height * .8, 2, .03, .05, rand);
    wood.tube(trunk, t => spec.trunk * (1 - .7 * t), 4, barkColor, t => [0, 0, phase, t * .3]);
    const crown = at(trunk, .78).p;
    for (let i = 0; i < 5; i++) {
      const a = i * 2.39996, radius = spec.spread * .22;
      const center = crown.clone().add(V(Math.cos(a) * radius, (i % 2) * .55, Math.sin(a) * radius));
      leaves.blob(center, V(spec.leafSize * 1.35, spec.leafSize * 1.05, spec.leafSize * 1.35), leafTint(rand), phase + i);
    }
    return;
  }
  const trunk = path(V(0, -.15, 0), V((rand() - .5) * .08, 1, (rand() - .5) * .08),
    height * .62, detail === 0 ? 5 : detail === 1 ? 7 : 8, .1, .04, rand);
  wood.tube(trunk, (t) => spec.trunk * (1 - .58 * t) + spec.trunk * .35 * Math.exp(-t * 12), 8,
    barkColor, (t, p) => [.025 * t * t, 0, phase, t * .35]);
  const depthLimit = detail === 0 ? 1 : 2;
  const leafFactor = detail === 0 ? .62 : detail === 1 ? .82 : 1;
  function grow(start, direction, length, radius, depth) {
    const points = path(start, direction, length, depth === 0 ? (detail === 0 ? 3 : 5) : depth === 1 ? 3 : 2, .16, .08, rand);
    const flex = .25 + depth * .25 + length * .05;
    wood.tube(points, (t) => Math.max(.018, radius * (1 - .72 * t)), depth === 0 ? 6 : depth === 1 ? 5 : 4,
      barkColor, (t, p) => [flex * t * t, 0, phase + depth, Math.min(1, p.y / height) * .8]);
    if (depth < depthLimit) for (let j = 0; j < 2; j++) {
      const b = at(points, .35 + .6 * (j + 1) / 2), d = branchDir(b.d, .55 + rand() * .35, rand() * TAU);
      grow(b.p, d, length * (.52 + rand() * .15), radius * .55, depth + 1);
    }
    if (depth >= 1 && spec.leaf !== null) {
      const n = Math.max(1, Math.round((depth === 1 ? 2 : spec.leafCards) * leafFactor));
      for (let j = 0; j < n; j++) {
        const b = at(points, .25 + .7 * rand());
        let axis = branchDir(b.d, .4 + rand() * .8, rand() * TAU);
        if (spec.hang) axis = V((rand() - .5) * .25, -1, (rand() - .5) * .25);
        else { axis.y += .15 + rand() * .25; axis.normalize(); }
        if (spec.flat) axis.y *= .15;
        const size = spec.leafSize * (.75 + rand() * .55);
        leaves.card(b.p, axis, size, size * (spec.hang ? 1.8 : .9 + rand() * .35), leafTint(rand),
          phase + rand() * 40, flex, .8);
      }
    }
    if (spec.roots && depth === 1) for (let k = 0; k < (detail === 0 ? 1 : 3); k++) {
      const a = at(points, .3 + rand() * .6).p, rp = [];
      for (let i = 0; i <= 5; i++) rp.push(V(a.x + Math.sin(i + k) * .06, a.y * (1 - i / 5) - .1 * (i / 5), a.z + Math.cos(i * 1.4) * .06));
      wood.tube(rp, u => .04 + .05 * u * u, 5, barkColor, () => [0, 0, phase, .2]);
    }
  }
  const primary = Math.max(3, Math.round(spec.primary * (detail === 0 ? .75 : detail === 1 ? .9 : 1)));
  for (let i = 0; i < primary; i++) {
    const t = .42 + .53 * (i + 1) / (primary + 1), q = at(trunk, t);
    const direction = branchDir(q.d, .72 + rand() * .35, i * 2.39996 + rand() * .5);
    grow(q.p, direction, spec.spread * (.75 + rand() * .35) * (1 - t * .25), spec.trunk * .48, 0);
  }
}

function buildPalm(wood, leaves, rand, spec) {
  const phase = rand() * 40, height = spec.height, detail = spec.detail;
  if (detail === 0) {
    const bend = spec.bend ?? (rand() - .5) * 2.4;
    const trunk = [V(0, -.2, 0), V(bend * .35, height * .55, .1), V(bend, height, 0)];
    wood.tube(trunk, t => spec.trunk * (1 - .5 * t), 4, new THREE.Color(0x8d7c66), t => [0, 0, phase, t * .7]);
    const top = trunk[trunk.length - 1];
    for (let f = 0; f < 6; f++) {
      const a = f * 2.39996, radius = spec.frond * .22;
      leaves.blob(top.clone().add(V(Math.cos(a) * radius, -.18 - (f % 2) * .18, Math.sin(a) * radius)),
        V(spec.frond * .32, .22, spec.frond * .32), leafTint(rand), phase + f);
    }
    return;
  }
  const bend = spec.bend ?? (rand() - .5) * 2.4;
  const curve = new THREE.CatmullRomCurve3([V(0, -.2, 0), V(bend * .08, height * .25, 0), V(bend * .4, height * .55, .1), V(bend * .8, height * .8, .1), V(bend, height, 0)]);
  const points = curve.getPoints(detail === 0 ? 8 : detail === 1 ? 12 : 16), top = points[points.length - 1];
  wood.tube(points, t => spec.trunk * (1 - .5 * t) + spec.trunk * .65 * Math.exp(-t * 18), 10,
    new THREE.Color(0x8d7c66), t => [0, 0, phase, t * .7]);
  const fronds = Math.max(5, Math.round(spec.fronds * (detail === 0 ? .55 : detail === 1 ? .78 : 1)));
  for (let f = 0; f < fronds; f++) {
    const az = f * 2.39996 + rand() * .2, out = V(Math.cos(az), 0, Math.sin(az));
    const elevation = 1.15 - f / fronds * .75 + (rand() - .5) * .2, length = spec.frond * (.8 + rand() * .35);
    const rp = [top.clone()], segments = detail === 0 ? 4 : detail === 1 ? 5 : 7;
    for (let k = 1; k <= segments; k++) {
      const t = k / segments, a = elevation - 1.25 * t * t, d = out.clone().multiplyScalar(Math.cos(a)); d.y = Math.sin(a);
      rp.push(rp[k - 1].clone().addScaledVector(d, length / segments));
    }
    leaves.tube(rp, t => .035 * (1 - t) + .006, 5, leafTint(rand), (t) => [t * t * .8, t, phase + f, .8]);
    const end = at(rp, 1);
    if (spec.fan) {
      const side = end.d.clone().cross(UP).normalize(), up = side.clone().cross(end.d).normalize();
      const count = detail === 0 ? 9 : detail === 1 ? 18 : 28;
      for (let k = 0; k < count; k++) {
        const a = (k / (count - 1) - .5) * 4.6;
        const d = end.d.clone().multiplyScalar(Math.cos(a)).addScaledVector(side, Math.sin(a)).normalize();
        leaves.leaflet(end.p, d, length * .42 * (.85 + rand() * .25), .12, leafTint(rand), phase + f, .8, .8);
      }
    } else for (const side of [-1, 1]) for (let k = 0; k < (detail === 0 ? 4 : detail === 1 ? 7 : 11); k++) {
      const t = .12 + .82 * k / (detail === 0 ? 3 : detail === 1 ? 6 : 10), q = at(rp, t);
      let sideDir = q.d.clone().cross(UP); if (sideDir.lengthSq() < .001) sideDir = V(1, 0, 0); sideDir.normalize();
      const leafUp = sideDir.clone().cross(q.d).normalize(), angle = .9 + rand() * .35;
      const d = sideDir.multiplyScalar(side * Math.sin(angle)).addScaledVector(q.d, Math.cos(angle)).addScaledVector(leafUp, .12 + rand() * .2).normalize();
      const ll = length * .27 * Math.sin(Math.PI * (t * .85 + .1)) * (.8 + rand() * .35);
      leaves.leaflet(q.p, d, ll, .045 + rand() * .025, leafTint(rand), phase + f, .5 + t, .8);
    }
  }
}

function buildConifer(wood, leaves, rand, spec) {
  const phase = rand() * 40, height = spec.height, detail = spec.detail;
  if (detail === 0) {
    const trunk = [V(0, -.15, 0), V(0, height, 0)];
    wood.tube(trunk, t => spec.trunk * (1 - .85 * t), 4, new THREE.Color(0x74503a), t => [0, 0, phase, t * .4]);
    for (let i = 0; i < 6; i++) {
      const t = .18 + i * .125, profile = spec.column ? .75 : Math.pow(1 - t, .8) + .12;
      leaves.blob(V(0, height * t, 0), V(spec.spread * profile * .62, height * .085, spec.spread * profile * .62), leafTint(rand), phase + i);
    }
    return;
  }
  const trunk = path(V(0, -.15, 0), V(0, 1, 0), height, detail === 1 ? 11 : 14, .008, .2, rand);
  wood.tube(trunk, t => spec.trunk * (1 - t * .96) + spec.trunk * .6 * Math.exp(-t * 18), 8,
    new THREE.Color(0x74503a), (t, p) => [0, 0, phase, p.y / height * .5]);
  const rows = Math.max(6, Math.round(13 * (detail === 0 ? .55 : detail === 1 ? .8 : 1)));
  const branches = detail === 2 ? 3 : 2, cards = detail === 2 ? 2 : 1;
  for (let i = 0; i < rows; i++) {
    const t = .16 + .8 * i / rows, q = at(trunk, t);
    const profile = spec.column ? Math.pow(Math.sin(Math.PI * (t * .85 + .12)), .7) : Math.pow(1 - t, .8) + .12;
    for (let b = 0; b < branches; b++) {
      const az = i * 2.4 + b * 2.094 + rand() * .2;
      const direction = V(Math.cos(az) * .98, .12 + rand() * .15, Math.sin(az) * .98).normalize();
      const length = spec.spread * profile * (.75 + rand() * .35), points = path(q.p, direction, length, 3, .08, -.05, rand);
      wood.tube(points, u => .018 + spec.trunk * .16 * (1 - t) * (1 - u), 4, new THREE.Color(0x74503a),
        (u, p) => [u * u * length * .08, 0, phase + b, p.y / height * .5]);
      for (let card = 0; card < cards; card++) {
        const axis = direction.clone(); axis.y += card ? .28 : .08; axis.normalize();
        leaves.card(points[1], axis, length * .48, length * (.72 + card * .15), leafTint(rand), phase + i + card,
          .5 + length * .08, .6, card ? V(-direction.z, 0, direction.x) : null);
      }
    }
  }
  const tip = at(trunk, 1).p;
  for (let k = 0; k < (detail === 0 ? 2 : 3); k++) leaves.card(tip.clone().add(V(0, -rand() * .5, 0)),
    V((rand() - .5) * .3, 1, (rand() - .5) * .3), .7, 1.4, leafTint(rand), phase + k, .3, .5);
}

function buildBamboo(wood, leaves, rand, spec) {
  const detail = spec.detail;
  if (detail === 0) {
    for (let k = 0; k < 3; k++) {
      const a = k * 2.39996, h = spec.height * (.7 + k * .1), base = V(Math.cos(a) * .5, -.1, Math.sin(a) * .5);
      wood.tube([base, base.clone().add(V(0, h, 0))], .07, 3, new THREE.Color(0x8d9c3c), () => [0, 0, k, 0]);
      for (let j = 0; j < 3; j++) leaves.blob(base.clone().add(V(0, h * (.65 + j * .12), 0)),
        V(.65, .45, .65), leafTint(rand), k + j);
    }
    return;
  }
  const culms = detail === 1 ? 9 : 15;
  for (let k = 0; k < culms; k++) {
    const a = rand() * TAU, r = rand() * 1.4, h = spec.height * (.65 + rand() * .4), ph = rand() * 40;
    const pts = path(V(Math.cos(a) * r, -.1, Math.sin(a) * r), V(Math.cos(a) * .1, 1, Math.sin(a) * .1), h,
      detail === 0 ? 8 : detail === 1 ? 12 : 16, .004, 0, rand);
    wood.tube(pts, t => (.11 - .07 * t) * (Math.round(t * 16) % 4 === 0 ? 1.3 : 1), 7,
      new THREE.Color(0x8d9c3c), t => [t ** 2.5 * 1.1, 0, ph, 0]);
    const count = detail === 0 ? 8 : detail === 1 ? 16 : 30;
    for (let i = 0; i < count; i++) {
      const q = at(pts, .4 + rand() * .6);
      leaves.card(q.p, V(rand() - .5, -.4 + rand() * .8, rand() - .5), .75, .95, leafTint(rand), ph, 1, 0);
    }
  }
}

function buildBanana(wood, leaves, rand, spec) {
  const detail = spec.detail;
  if (detail === 0) {
    const stem = [V(0, 0, 0), V(0, spec.height, 0)];
    wood.tube(stem, t => .22 - .1 * t, 4, new THREE.Color(0xb4c46a), () => [0, 0, 0, .5]);
    for (let f = 0; f < 5; f++) {
      const a = f * 2.39996;
      leaves.blob(V(Math.cos(a) * .65, spec.height - .2, Math.sin(a) * .65), V(1.0, .35, 1.0), leafTint(rand), f);
    }
    return;
  }
  const stems = detail === 1 ? 2 : 3;
  for (let k = 0; k < stems; k++) {
    const base = V(k ? rand() - .5 : 0, 0, k ? rand() - .5 : 0), h = spec.height * (k ? .4 + rand() * .3 : 1);
    const stem = path(base, V(0, 1, 0), h, detail === 0 ? 5 : 10, .02, .1, rand), top = at(stem, 1).p;
    wood.tube(stem, t => .24 - .13 * t, 8, new THREE.Color(0xb4c46a), t => [0, 0, k * 4, t * .8]);
    const fronds = detail === 0 ? 4 : detail === 1 ? 7 : 11;
    for (let f = 0; f < fronds; f++) {
      const az = f * 2.4, out = V(Math.cos(az), 0, Math.sin(az)), side = V(-out.z, 0, out.x);
      const elev = 1.4 - f * .13, length = 2.6 + rand() * .8, mid = [top.clone()];
      for (let i = 1; i <= (detail === 0 ? 4 : 8); i++) {
        const a = elev - 1.5 * (i / (detail === 0 ? 4 : 8)) ** 1.6, d = out.clone().multiplyScalar(Math.cos(a)); d.y = Math.sin(a);
        mid.push(mid[i - 1].clone().addScaledVector(d, length / (detail === 0 ? 4 : 8)));
      }
      wood.tube(mid, t => .05 * (1 - t) + .006, 5, new THREE.Color(0xb8b850), t => [t * t * .55, t, f, .8]);
      const axis = out.clone().add(V(0, .15, 0)).normalize();
      leaves.card(top.clone().addScaledVector(out, .25), axis, 1.25, length * .85, leafTint(rand), f, .55, .8, side);
    }
  }
}

export function buildTreeGeometry(model, detail = 2) {
  const rand = mulberry32((model.seed || 101) + detail * 7919), wood = new GeoBuilder(detail), leaves = new GeoBuilder(detail);
  const spec = { ...model, detail };
  if (spec.kind === 'palm') buildPalm(wood, leaves, rand, spec);
  else if (spec.kind === 'conifer') buildConifer(wood, leaves, rand, spec);
  else if (spec.kind === 'bamboo') buildBamboo(wood, leaves, rand, spec);
  else if (spec.kind === 'banana') buildBanana(wood, leaves, rand, spec);
  else buildBroad(wood, leaves, rand, spec);
  return { wood: wood.geometry(), leaves: leaves.count ? leaves.geometry() : null };
}
