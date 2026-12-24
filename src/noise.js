export function mulberry32(seed) {
  let a = seed >>> 0;
  return () => {
    a = (a + 0x6d2b79f5) | 0;
    let t = Math.imul(a ^ (a >>> 15), 1 | a);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

export function createNoise(seed) {
  const rand = mulberry32(seed);
  const p = new Uint8Array(256).map((_, i) => i);
  for (let i = 255; i > 0; i--) {
    const j = Math.floor(rand() * (i + 1));
    [p[i], p[j]] = [p[j], p[i]];
  }
  const perm = new Uint8Array(512).map((_, i) => p[i & 255]);
  const G = [1, 1, -1, 1, 1, -1, -1, -1, 1, 0, -1, 0, 0, 1, 0, -1];
  const F = 0.5 * (Math.sqrt(3) - 1), U = (3 - Math.sqrt(3)) / 6;

  const corner = (x, y, h) => {
    let t = 0.5 - x * x - y * y;
    if (t < 0) return 0;
    const g = (h & 7) * 2;
    t *= t;
    return t * t * (G[g] * x + G[g + 1] * y);
  };

  function simplex(x, y) {
    const s = (x + y) * F;
    const i = Math.floor(x + s), j = Math.floor(y + s);
    const t = (i + j) * U;
    const x0 = x - i + t, y0 = y - j + t;
    const i1 = x0 > y0 ? 1 : 0, j1 = 1 - i1;
    const ii = i & 255, jj = j & 255;
    return 70 * (
      corner(x0, y0, perm[ii + perm[jj]]) +
      corner(x0 - i1 + U, y0 - j1 + U, perm[ii + i1 + perm[jj + j1]]) +
      corner(x0 - 1 + 2 * U, y0 - 1 + 2 * U, perm[ii + 1 + perm[jj + 1]]));
  }

  // Each octave is rotated and offset to avoid grid alignment and repetition.
  function fbm(x, y, octaves = 4) {
    let sum = 0, amp = 1, norm = 0;
    for (let o = 0; o < octaves; o++) {
      sum += amp * simplex(x, y);
      norm += amp;
      amp *= 0.5;
      const nx = 1.6 * x - 1.2 * y + 17.3;
      y = 1.2 * x + 1.6 * y - 9.1;
      x = nx;
    }
    return sum / norm;
  }

  function ridged(x, y, octaves = 3) {
    let sum = 0, amp = 1, norm = 0;
    for (let o = 0; o < octaves; o++) {
      const v = 1 - Math.abs(simplex(x, y));
      sum += amp * v * v;
      norm += amp;
      amp *= 0.5;
      x = x * 2.03 + 5.2;
      y = y * 2.03 + 1.3;
    }
    return sum / norm;
  }

  return { simplex, fbm, ridged };
}

/**
 * Tileable detail texture. RG = surface gradient, B = height, A = second noise.
 * kind: 'grain' (soil/sand) or 'rock' (cracked stone).
 */
export function makeDetailTexture(seed, kind, S = 512) {
  const rand = mulberry32(seed);
  const lattice = new Float32Array(65536).map(() => rand());
  const value = (x, y, period, off) => {
    const xi = Math.floor(x), yi = Math.floor(y);
    let fx = x - xi, fy = y - yi;
    fx = fx * fx * (3 - 2 * fx);
    fy = fy * fy * (3 - 2 * fy);
    const at = (i, j) => lattice[(((j % period) * 256 + (i % period)) + off) & 65535];
    const a = at(xi, yi), b = at(xi + 1, yi), c = at(xi, yi + 1), d = at(xi + 1, yi + 1);
    return a + (b - a) * fx + (c - a) * fy + (a - b - c + d) * fx * fy;
  };
  const fbm = (u, v, base, octaves, off) => {
    let s = 0, amp = 0.5, per = base;
    for (let o = 0; o < octaves; o++) {
      s += amp * value(u * per, v * per, per, off + o * 7919);
      amp *= 0.55;
      per *= 2;
    }
    return s;
  };
  const C = 9;
  const cells = Array.from({ length: C * C }, () => [rand(), rand()]);
  const worley = (u, v) => {
    const x = u * C, y = v * C, xi = Math.floor(x), yi = Math.floor(y);
    let f1 = 9, f2 = 9;
    for (let dj = -1; dj <= 1; dj++) for (let di = -1; di <= 1; di++) {
      const cx = xi + di, cy = yi + dj;
      const p = cells[((cy + C) % C) * C + ((cx + C) % C)];
      const d = Math.hypot(cx + p[0] - x, cy + p[1] - y);
      if (d < f1) { f2 = f1; f1 = d; } else if (d < f2) f2 = d;
    }
    return f2 - f1;
  };

  const height = new Float32Array(S * S);
  for (let j = 0; j < S; j++) for (let i = 0; i < S; i++) {
    const u = i / S, v = j / S;
    if (kind === 'rock') {
      const wu = (u + 0.06 * fbm(u, v, 6, 3, 11) + 1) % 1;
      const wv = (v + 0.06 * fbm(u, v, 6, 3, 503) + 1) % 1;
      height[j * S + i] = Math.min(worley(wu, wv) * 1.6, 1) * 0.45 + fbm(u, v, 8, 5, 91) * 0.6;
    } else {
      height[j * S + i] = fbm(u, v, 8, 6, 37);
    }
  }
  const data = new Uint8Array(S * S * 4);
  const at = (i, j) => height[((j + S) % S) * S + ((i + S) % S)];
  for (let j = 0; j < S; j++) for (let i = 0; i < S; i++) {
    const k = (j * S + i) * 4;
    data[k] = Math.max(0, Math.min(255, 128 + (at(i + 1, j) - at(i - 1, j)) * 900));
    data[k + 1] = Math.max(0, Math.min(255, 128 + (at(i, j + 1) - at(i, j - 1)) * 900));
    data[k + 2] = Math.max(0, Math.min(255, at(i, j) * 255));
    data[k + 3] = Math.max(0, Math.min(255, fbm(i / S, j / S, 4, 4, 1301) * 255));
  }
  return data;
}