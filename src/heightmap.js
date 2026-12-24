import { createNoise, mulberry32 } from './noise.js';
import { N, HALF, clamp, lerp, smoothstep } from './config.js';

const smin = (a, b, k) => {
  const h = clamp(0.5 + (0.5 * (b - a)) / k, 0, 1);
  return lerp(b, a, h) - k * h * (1 - h);
};
const smax = (a, b, k) => -smin(-a, -b, k);

export function segDist(px, pz, ax, az, bx, bz) {
  const dx = bx - ax, dz = bz - az;
  const t = clamp(((px - ax) * dx + (pz - az) * dz) / (dx * dx + dz * dz || 1), 0, 1);
  return { d: Math.hypot(px - ax - dx * t, pz - az - dz * t), t };
}

export function polyDist(px, pz, pts) {
  let best = Infinity, along = 0;
  for (let i = 0; i < pts.length - 1; i++) {
    const s = segDist(px, pz, pts[i].x, pts[i].z, pts[i + 1].x, pts[i + 1].z);
    if (s.d < best) { best = s.d; along = (i + s.t) / (pts.length - 1); }
  }
  return { d: best, t: along };
}

function coastRaw(noise, x, z) {
  const wx = x + 85 * noise.fbm(x * 0.0028, z * 0.0028, 4);
  const wz = z + 85 * noise.fbm(x * 0.0028 + 31.7, z * 0.0028 - 12.4, 4);
  return 815 + 90 * noise.fbm(wx * 0.0024 + 7, wz * 0.0024, 4)
    + 28 * noise.fbm(wx * 0.012, wz * 0.012, 3) - Math.hypot(wx, wz * 1.02);
}

export function createLayout(seed) {
  const noise = createNoise(seed);
  const rand = mulberry32(seed ^ 0x5eed);
  const j = (v, a = 20) => v + (rand() - 0.5) * 2 * a;
  const P = (x, z, extra = {}, a = 20) => ({ x: j(x, a), z: j(z, a), ...extra });

  const bay = P(0, 600, { r: 180 }, 15);
  const port = { x: bay.x, z: bay.z - bay.r - 90, r: 80, h: 5 };
  const quay = { x: bay.x, z: bay.z - bay.r - 22 };
  const fort = { x: bay.x + 240, z: bay.z + 105, r: 42, h: 26 };
  const volcano = P(-200, -250, { r: 500 }, 30);
  const camp = { x: 615, z: -140, r: 34, h: 24 };
  const plateaus = [
    P(420, 30, { r: 150, h: 50 }, 8),
    P(-500, 230, { r: 135, h: 38 }),
    P(260, -470, { r: 120, h: 55 }),
  ];
  const ravine = [
    { x: 235, z: 215 }, P(300, 150, {}, 8), P(400, 75, {}, 12),
    P(430, -40, {}, 12), { x: 545, z: -112 },
  ];
  const coves = [Math.PI * 0.97, -0.08, -1.12].map((base) => {
    const a = j(base, 0.1), dx = Math.cos(a), dz = Math.sin(a);
    let r = 500;
    while (r < 980 && coastRaw(noise, dx * r, dz * r) > 0) r += 5;
    const c = { x: dx * (r - 30), z: dz * (r - 30), r: 72 };
    c.beach = { x: c.x - dx * (c.r + 14), z: c.z - dz * (c.r + 14) };
    return c;
  });
  return { bay, port, quay, fort, volcano, camp, plateaus, ravine, coves };
}

function baseHeight(noise, L, x, z) {
  const n1 = noise.fbm(x * 0.006, z * 0.006, 3), n2 = noise.fbm(x * 0.006 + 9.2, z * 0.006 + 4.1, 3);
  const wx = x + 28 * n1, wz = z + 28 * n2;

  // Signed distance to the coast in metres (positive = land)
  let d = coastRaw(noise, x, z);
  d = smax(d, 105 - Math.hypot(wx - L.fort.x, wz - L.fort.z), 30);
  d = smin(d, 990 - Math.max(Math.abs(x), Math.abs(z)), 60);
  const bayCircle = Math.hypot(wx - L.bay.x, wz - L.bay.z) - L.bay.r;
  const channel = segDist(wx, wz, L.bay.x, L.bay.z, L.bay.x + 40, 1100).d - 95;
  d = smin(d, Math.min(bayCircle, channel), 30);
  let sheltered = smoothstep(110, 40, Math.min(bayCircle, channel));
  for (const c of L.coves) {
    const cd = Math.hypot(wx - c.x, wz - c.z) - c.r;
    d = smin(d, cd, 22);
    sheltered = Math.max(sheltered, smoothstep(55, 15, cd));
  }
  if (d <= 0) return -(0.035 * -d + 30 * smoothstep(50, 350, -d)) + 0.25 * n1 * smoothstep(0, 40, -d);

  const fortD = Math.hypot(x - L.fort.x, z - L.fort.z);
  let cliff = smoothstep(-0.08, 0.22, noise.fbm(x * 0.0035 - 40, z * 0.0035 + 22, 3));
  cliff = Math.max(cliff, smoothstep(190, 110, fortD)) * (1 - sheltered);

  const low = Math.max(3.5, 9 + 13 * noise.fbm(wx * 0.0045, wz * 0.0045, 4)
    + 4 * noise.fbm(wx * 0.014, wz * 0.014, 3) + 22 * smoothstep(100, 480, d));
  const beach = Math.min(d * 0.05, 2.6) + smoothstep(35, 240, d) * (low - 2.6);
  let h = beach;
  if (cliff > 0) {
    const top = 22 + 12 * noise.fbm(x * 0.008, z * 0.008, 3) + 4 * noise.ridged(x * 0.03, z * 0.03);
    const rocky = smoothstep(1, 22, d) * lerp(top, low, smoothstep(60, 260, d)) + Math.min(d, 1) * 0.3;
    h = lerp(beach, rocky, cliff);
  }

  for (const p of L.plateaus) {
    const pd = Math.hypot(wx - p.x, wz - p.z) + 18 * noise.fbm(x * 0.018, z * 0.018, 3);
    const m = smoothstep(p.r + 42, p.r - 14, pd) * smoothstep(15, 65, d);
    if (m > 0) h = lerp(h, Math.max(h, p.h + 2.5 * noise.fbm(x * 0.02, z * 0.02, 3)), m);
  }

  const V = L.volcano;
  const vd = Math.hypot(wx - V.x, wz - V.z);
  if (vd < V.r) {
    const t = vd / V.r, a = Math.atan2(wz - V.z, wx - V.x);
    let cone = 265 * Math.pow(1 - t, 1.65);
    const gully = noise.ridged(Math.cos(a) * 5 + vd * 0.002, Math.sin(a) * 5 + vd * 0.006);
    cone += (gully - 0.55) * 22 * Math.sin(Math.PI * t);
    if (vd < 48) cone -= 34 * (1 - (vd / 48) ** 2);
    h += cone * smoothstep(10, 90, d);
  }

  // Ring of low hills that hides the camp; open towards the ravine mouth
  const cd = Math.hypot(wx - L.camp.x, wz - L.camp.z);
  if (cd < 160) {
    const open = segDist(x, z, L.camp.x, L.camp.z, 545, -112).d;
    h += 15 * Math.exp(-(((cd - 78) / 24) ** 2)) * smoothstep(12, 45, open) * smoothstep(10, 60, d);
  }
  return h;
}

/** Droplet (hydraulic) erosion on a square grid. */
function hydraulic(H, S, rand, droplets) {
  const brush = [];
  let total = 0;
  for (let y = -2; y <= 2; y++) for (let x = -2; x <= 2; x++) {
    const w = 2.3 - Math.hypot(x, y);
    if (w > 0) { brush.push([y * S + x, w]); total += w; }
  }
  for (const b of brush) b[1] /= total;

  for (let n = 0; n < droplets; n++) {
    let x = 3 + rand() * (S - 7), y = 3 + rand() * (S - 7);
    let dx = 0, dy = 0, speed = 1, water = 1, sed = 0;
    for (let life = 0; life < 45; life++) {
      const ix = x | 0, iy = y | 0, u = x - ix, v = y - iy, k = iy * S + ix;
      const a = H[k], b = H[k + 1], c = H[k + S], d = H[k + S + 1];
      const h = a * (1 - u) * (1 - v) + b * u * (1 - v) + c * (1 - u) * v + d * u * v;
      if (h < 0) break;
      dx = dx * 0.1 - ((b - a) * (1 - v) + (d - c) * v) * 0.9;
      dy = dy * 0.1 - ((c - a) * (1 - u) + (d - b) * u) * 0.9;
      const len = Math.hypot(dx, dy);
      if (len < 1e-6) break;
      dx /= len; dy /= len; x += dx; y += dy;
      if (x < 3 || y < 3 || x >= S - 4 || y >= S - 4) break;
      const jx = x | 0, jy = y | 0, p = x - jx, q = y - jy, m = jy * S + jx;
      const nh = H[m] * (1 - p) * (1 - q) + H[m + 1] * p * (1 - q) + H[m + S] * (1 - p) * q + H[m + S + 1] * p * q;
      const dh = nh - h;
      const capacity = Math.max(-dh, 0.02) * speed * water * 3;
      if (sed > capacity || dh > 0) {
        const drop = dh > 0 ? Math.min(dh, sed) : (sed - capacity) * 0.3;
        sed -= drop;
        H[k] += drop * (1 - u) * (1 - v); H[k + 1] += drop * u * (1 - v);
        H[k + S] += drop * (1 - u) * v; H[k + S + 1] += drop * u * v;
      } else {
        const take = Math.min((capacity - sed) * 0.3, -dh);
        for (const [off, w] of brush) H[k + off] -= take * w;
        sed += take;
      }
      speed = Math.min(Math.sqrt(Math.max(0, speed * speed - dh * 0.6)), 6);
      water *= 0.975;
    }
  }
}

/** Thermal erosion: material slides where the slope exceeds the talus angle. */
function thermal(H, S, talus, iterations) {
  for (let it = 0; it < iterations; it++) {
    for (let y = 1; y < S - 1; y++) for (let x = 1; x < S - 1; x++) {
      const k = y * S + x;
      if (H[k] < 1) continue;
      for (const o of [1, -1, S, -S]) {
        const diff = H[k] - H[k + o];
        if (diff > talus) {
          const move = (diff - talus) * 0.12;
          H[k] -= move;
          H[k + o] += move;
        }
      }
    }
  }
}

export function generateHeights({ seed, heightScale, erosion }, L, progress) {
  const noise = createNoise(seed);
  const S = 1025;
  const C = new Float32Array(S * S);
  progress('Raising the island…');
  for (let j = 0; j < S; j++) for (let i = 0; i < S; i++)
    C[j * S + i] = baseHeight(noise, L, i * 2 - HALF, j * 2 - HALF);

  progress('Eroding…');
  if (erosion > 0) {
    hydraulic(C, S, mulberry32(seed ^ 0xe0de), Math.round(170000 * erosion));
    thermal(C, S, 2.6, Math.round(3 * erosion));
  }

  let max = 0;
  for (const v of C) if (v > max) max = v;
  const squash = max > 60 ? 190 / (max - 60) : 1;   // summit = 250 m at scale 1
  for (let k = 0; k < C.length; k++) {
    let v = C[k];
    if (v > 60) v = 60 + (v - 60) * squash;
    C[k] = v > 0 ? v * heightScale : v;
  }

  progress('Refining to 1 m…');
  const H = new Float32Array(N * N), T = new Float32Array(N * S);
  const cubic = (a, b, c, d) => (9 * (b + c) - a - d) / 16;
  for (let j = 0; j < S; j++) for (let i = 0; i < N; i++) {
    const c = i >> 1, at = (q) => C[j * S + clamp(q, 0, S - 1)];
    T[j * N + i] = i & 1 ? cubic(at(c - 1), at(c), at(c + 1), at(c + 2)) : at(c);
  }
  for (let j = 0; j < N; j++) for (let i = 0; i < N; i++) {
    const c = j >> 1, at = (q) => T[clamp(q, 0, S - 1) * N + i];
    H[j * N + i] = j & 1 ? cubic(at(c - 1), at(c), at(c + 1), at(c + 2)) : at(c);
  }

  progress('Cutting the ravine and clearing ground…');
  const src = H.slice();
  const pads = [L.port, L.fort, L.camp];
  for (let j = 1; j < N - 1; j++) for (let i = 1; i < N - 1; i++) {
    const k = j * N + i, x = i - HALF, z = j - HALF;
    let h = src[k];
    if (h > 1.2) {
      const slope = Math.hypot(src[k + 1] - src[k - 1], src[k + N] - src[k - N]) / 2;
      const rough = smoothstep(0.5, 1.4, slope);
      h += (noise.ridged(x * 0.07, z * 0.07) - 0.55) * 1.8 * rough
        + noise.fbm(x * 0.11, z * 0.11, 2) * 0.12 * smoothstep(2, 5, h);
    }
    if (x > 190 && x < 590 && z > -170 && z < 260) {
      const r = polyDist(x + 5 * noise.fbm(x * 0.04, z * 0.04, 2), z, L.ravine);
      const floor = lerp(8, 24, r.t) * heightScale;
      if (r.d < 34 && h > floor) {
        const ledge = 4 * noise.fbm(x * 0.05 + 3, z * 0.05, 3);
        h = floor + (h - floor) * smoothstep(6, 27 + ledge, r.d);
      }
    }
    for (const p of pads) {
      const pd = Math.hypot(x - p.x, z - p.z);
      if (pd < p.r * 1.8 && h > 0) {
        const w = smoothstep(p.r * 1.8, p.r, pd) * smoothstep(0.2, 3, h);
        h = lerp(h, p.h * heightScale, w);
      }
    }
    H[k] = h;
  }
  return H;
}