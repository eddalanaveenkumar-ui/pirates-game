import { CatmullRomCurve3, Vector3 } from 'three';
import { N, HALF, SIZE, clamp, lerp, smoothstep, sampleHeight } from './config.js';
import { polyDist } from './heightmap.js';

export const ROUTE_TYPES = {
  road:     { channel: 0, width: 6,   maxDeg: 12, shoulder: 6 },
  trail:    { channel: 1, width: 3,   maxDeg: 20, shoulder: 4.5 },
  mountain: { channel: 2, width: 1.5, maxDeg: 25, shoulder: 4 },
  secret:   { channel: 3, width: 1.5, maxDeg: 22, shoulder: 3.5 },
};

const CELL = 8, G = SIZE / CELL + 1;

/** A* on an 8 m grid; cost grows with grade, cross slope, water and ravine. */
function findPath(H, L, a, b, maxGrade) {
  const toCell = (p) => Math.round((p.z + HALF) / CELL) * G + Math.round((p.x + HALF) / CELL);
  const pos = (c) => ({ x: (c % G) * CELL - HALF, z: Math.floor(c / G) * CELL - HALF });
  const start = toCell(a), goal = toCell(b), goalP = pos(goal);
  const cost = new Float32Array(G * G).fill(Infinity), from = new Int32Array(G * G).fill(-1);
  const heap = [];
  const push = (f, c) => {
    heap.push([f, c]);
    let i = heap.length - 1;
    while (i > 0) {
      const p = (i - 1) >> 1;
      if (heap[p][0] <= heap[i][0]) break;
      [heap[p], heap[i]] = [heap[i], heap[p]];
      i = p;
    }
  };
  const pop = () => {
    const top = heap[0], last = heap.pop();
    if (heap.length) {
      heap[0] = last;
      let i = 0;
      for (;;) {
        let m = i;
        const l = 2 * i + 1, r = l + 1;
        if (l < heap.length && heap[l][0] < heap[m][0]) m = l;
        if (r < heap.length && heap[r][0] < heap[m][0]) m = r;
        if (m === i) break;
        [heap[m], heap[i]] = [heap[i], heap[m]];
        i = m;
      }
    }
    return top;
  };
  const moves = [[1, 0], [-1, 0], [0, 1], [0, -1], [1, 1], [1, -1], [-1, 1], [-1, -1],
    [2, 1], [2, -1], [-2, 1], [-2, -1], [1, 2], [1, -2], [-1, 2], [-1, -2]];
  const closed = new Uint8Array(G * G);
  cost[start] = 0;
  push(0, start);
  while (heap.length) {
    const c = pop()[1];
    if (c === goal) break;
    if (closed[c]) continue;
    closed[c] = 1;
    const p = pos(c), h = sampleHeight(H, p.x, p.z);
    for (const [dx, dz] of moves) {
      const gx = (c % G) + dx, gz = Math.floor(c / G) + dz;
      if (gx < 0 || gz < 0 || gx >= G || gz >= G) continue;
      const n = gz * G + gx, q = pos(n), len = Math.hypot(dx, dz) * CELL;
      const nh = sampleHeight(H, q.x, q.z), grade = Math.abs(nh - h) / len;
      const cross = Math.hypot(
        sampleHeight(H, q.x + 4, q.z) - sampleHeight(H, q.x - 4, q.z),
        sampleHeight(H, q.x, q.z + 4) - sampleHeight(H, q.x, q.z - 4)) / 8;
      let k = 1 + 2 * (grade / maxGrade) ** 2 + Math.max(0, grade / maxGrade - 1) * 12 + cross * 2.5;
      if (nh < 1) k += 60;
      if (polyDist(q.x, q.z, L.ravine).d < 35) k += 8;
      const nc = cost[c] + len * k;
      if (nc < cost[n]) {
        cost[n] = nc;
        from[n] = c;
        push(nc + Math.hypot(goalP.x - q.x, goalP.z - q.z), n);
      }
    }
  }
  const cells = [];
  for (let c = goal; c !== -1; c = from[c]) cells.push(c);
  let pts = cells.reverse().map(pos);
  pts[0] = { x: a.x, z: a.z };
  pts[pts.length - 1] = { x: b.x, z: b.z };
  for (let it = 0; it < 4; it++)
    pts = pts.map((p, i) => (i === 0 || i === pts.length - 1) ? p : {
      x: (pts[i - 1].x + 2 * p.x + pts[i + 1].x) / 4,
      z: (pts[i - 1].z + 2 * p.z + pts[i + 1].z) / 4,
    });
  return pts.filter((_, i) => i % 2 === 0 || i === pts.length - 1);
}

/** Smooth control points into a spline, resampled about every 2 m. */
function densify(ctrl) {
  const clean = ctrl.filter((p, i) => i === 0 || Math.hypot(p.x - ctrl[i - 1].x, p.z - ctrl[i - 1].z) > 1.5);
  const curve = new CatmullRomCurve3(clean.map((p) => new Vector3(p.x, 0, p.z)), false, 'centripetal');
  curve.arcLengthDivisions = clean.length * 24;
  const n = Math.max(2, Math.ceil(curve.getLength() / 2));
  return curve.getSpacedPoints(n).map((v) => ({ x: v.x, z: v.z, y: 0 }));
}

/** Height profile: follow the land, limit the grade, honour junction heights. */
function profile(H, pts, type, pins) {
  const g = Math.tan((type.maxDeg * Math.PI) / 180);
  const s = [0];
  for (let i = 1; i < pts.length; i++)
    s.push(s[i - 1] + Math.hypot(pts[i].x - pts[i - 1].x, pts[i].z - pts[i - 1].z));
  const raw = pts.map((p) => Math.max(0.7, sampleHeight(H, p.x, p.z)));
  const y = raw.map((_, i) => {
    let sum = 0, n = 0;
    for (let k = Math.max(0, i - 4); k <= Math.min(raw.length - 1, i + 4); k++) { sum += raw[k]; n++; }
    return sum / n;
  });
  const lo = y.slice(), hi = y.slice();
  for (let i = 1; i < y.length; i++) {
    const m = g * (s[i] - s[i - 1]);
    lo[i] = Math.min(lo[i], lo[i - 1] + m);
    hi[i] = Math.max(hi[i], hi[i - 1] - m);
  }
  for (let i = y.length - 2; i >= 0; i--) {
    const m = g * (s[i + 1] - s[i]);
    lo[i] = Math.min(lo[i], lo[i + 1] + m);
    hi[i] = Math.max(hi[i], hi[i + 1] - m);
  }
  for (let i = 0; i < y.length; i++) y[i] = (lo[i] + hi[i]) / 2;
  for (const pin of pins) {
    const at = pin.end ? s[s.length - 1] : 0;
    for (let i = 0; i < y.length; i++) {
      const m = g * Math.abs(s[i] - at);
      y[i] = clamp(y[i], pin.y - m, pin.y + m);
    }
  }
  pts.forEach((p, i) => (p.y = y[i]));
}

/** Switchbacks built from contour lines on the volcano's south flank. */
function switchbacks(H, V) {
  const th0 = Math.PI / 2;
  const at = (th, r) => ({ x: V.x + Math.cos(th) * r, z: V.z + Math.sin(th) * r });
  const hAt = (th, r) => { const p = at(th, r); return sampleHeight(H, p.x, p.z); };
  const radiusFor = (th, alt) => {
    let r = 50;
    while (r < V.r && hAt(th, r) > alt) r += 2;
    return r;
  };
  const alt0 = hAt(th0, 300), top = hAt(th0, 52), legs = 8, step = (top - alt0) / legs;
  const pts = [];
  for (let i = 0; i < legs; i++) {
    const dir = i % 2 ? -1 : 1, lo = alt0 + i * step, hi = i === legs - 1 ? top : lo + 0.75 * step;
    const spread = clamp(55 / radiusFor(th0, lo + step / 2), 0.5, 1.2);
    let r = 0;
    for (let k = 0; k <= 8; k++) {
      const u = k / 8, th = th0 + dir * spread * (2 * u - 1), alt = lerp(lo, hi, u);
      r = (radiusFor(th - 0.05, alt) + radiusFor(th, alt) + radiusFor(th + 0.05, alt)) / 3;
      pts.push(at(th, r));
    }
    if (i < legs - 1) {
      const th = th0 + dir * (spread + 6 / r);
      pts.push(at(th, radiusFor(th, hi + 0.12 * step)));
    }
  }
  return pts;
}

export function buildRoutes(H, L) {
  const routes = [], network = [];
  const nearest = (p) => network.reduce((best, q) => {
    const d = (q.x - p.x) ** 2 + (q.z - p.z) ** 2;
    return d < best.d ? { d, q } : best;
  }, { d: Infinity, q: null }).q;
  const grade = (t) => Math.tan((ROUTE_TYPES[t].maxDeg * Math.PI) / 180);

  function add(name, type, ctrl, pins = []) {
    const pts = densify(ctrl);
    profile(H, pts, ROUTE_TYPES[type], pins);
    routes.push({ name, type, points: pts });
    network.push(...pts);
  }

  /** Path from the existing network to a target, with the shared stretch trimmed. */
  function branch(target, type) {
    const j = nearest(target);
    const path = findPath(H, L, j, target, grade(type));
    let cut = 0;
    for (let i = 1; i < path.length / 2; i++) {
      const q = nearest(path[i]);
      if (Math.hypot(q.x - path[i].x, q.z - path[i].z) < 6) cut = i;
    }
    const q = cut ? nearest(path[cut]) : j;
    return { ctrl: [q, ...path.slice(cut + 1)], pin: { y: q.y } };
  }

  add('Harbour road', 'road', [
    ...findPath(H, L, L.quay, L.port, grade('road')),
    ...findPath(H, L, L.port, L.fort, grade('road')).slice(1),
  ]);

  const camp = branch(L.camp, 'trail');
  add('Camp trail', 'trail', camp.ctrl, [camp.pin]);
  const campY = routes[routes.length - 1].points.at(-1).y;

  ['West cove trail', 'East cove trail', 'North cove trail'].forEach((name, i) => {
    const b = branch(L.coves[i].beach, 'trail');
    add(name, 'trail', b.ctrl, [b.pin]);
  });

  const climb = switchbacks(H, L.volcano);
  const approach = branch(climb[0], 'mountain');
  add('Volcano path', 'mountain', [...approach.ctrl, ...climb.slice(1)], [approach.pin]);

  const secret = branch(L.ravine[0], 'secret');
  add('Ravine secret path', 'secret', [...secret.ctrl, ...L.ravine.slice(1), L.camp],
    [secret.pin, { y: campY, end: true }]);

  const routeTex = carve(H, routes);

  for (const r of routes) {
    let worst = 0;
    for (let i = 1; i < r.points.length; i++) {
      const a = r.points[i - 1], b = r.points[i];
      const run = Math.hypot(b.x - a.x, b.z - a.z);
      if (run > 0.5)
        worst = Math.max(worst, Math.abs(sampleHeight(H, b.x, b.z) - sampleHeight(H, a.x, a.z)) / run);
    }
    r.maxSlopeDeg = (Math.atan(worst) * 180) / Math.PI;
    for (const p of r.points) p.y = sampleHeight(H, p.x, p.z);
  }
  return { routes, routeTex };
}

/** Flattens the ground under every route and writes a per-type distance field. */
function carve(H, routes) {
  const sumW = new Float32Array(N * N), sumH = new Float32Array(N * N), blend = new Float32Array(N * N);
  const tex = new Uint8Array(N * N * 4).fill(255);

  for (const r of routes) {
    const t = ROUTE_TYPES[r.type], flat = t.width / 2 + 1;
    // Deeper cuts and fills get wider shoulders
    const shoulders = r.points.map((p) =>
      clamp(t.shoulder + 1.6 * Math.abs(sampleHeight(H, p.x, p.z) - p.y), t.shoulder, 26));
    for (let s = 1; s < r.points.length; s++) {
      const a = r.points[s - 1], b = r.points[s];
      const sh = Math.max(shoulders[s - 1], shoulders[s]);
      const reach = Math.max(flat + sh, 8);
      const i0 = Math.max(0, Math.floor(Math.min(a.x, b.x) - reach + HALF));
      const i1 = Math.min(N - 1, Math.ceil(Math.max(a.x, b.x) + reach + HALF));
      const j0 = Math.max(0, Math.floor(Math.min(a.z, b.z) - reach + HALF));
      const j1 = Math.min(N - 1, Math.ceil(Math.max(a.z, b.z) + reach + HALF));
      const dx = b.x - a.x, dz = b.z - a.z, len2 = dx * dx + dz * dz || 1;
      for (let j = j0; j <= j1; j++) for (let i = i0; i <= i1; i++) {
        const px = i - HALF - a.x, pz = j - HALF - a.z;
        const u = clamp((px * dx + pz * dz) / len2, 0, 1);
        const d = Math.hypot(px - dx * u, pz - dz * u);
        const k = j * N + i;
        const enc = Math.min(255, Math.round((d / 8) * 255));
        if (enc < tex[k * 4 + t.channel]) tex[k * 4 + t.channel] = enc;
        const f = 1 - smoothstep(flat, flat + sh, d);
        if (f <= 0) continue;
        const w = (f * f) / (d * d + 0.04) ** 2;
        sumW[k] += w;
        sumH[k] += w * lerp(a.y, b.y, u);
        if (f > blend[k]) blend[k] = f;
      }
    }
  }
  for (let k = 0; k < H.length; k++)
    if (sumW[k] > 0) H[k] = lerp(H[k], sumH[k] / sumW[k], blend[k]);
  return tex;
}