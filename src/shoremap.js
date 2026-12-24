import { N, sampleHeight, HALF, clamp } from './config.js';

export const M = 513;   // shore map resolution (4 m cells)
export const CELL = 4;

/** Wave travel time (seconds) from each sea cell to the shore. This gives refraction. */
export function buildShoreMap(heights) {
  const h = new Float32Array(M * M);
  for (let j = 0; j < M; j++) for (let i = 0; i < M; i++)
    h[j * M + i] = sampleHeight(heights, i * CELL - HALF, j * CELL - HALF);

  const T = new Float32Array(M * M).fill(Infinity);
  const speed = (k) => Math.sqrt(9.81 * clamp(-h[k], 0.8, 12));
  const heap = [];
  const push = (t, k) => {
    let i = heap.length;
    heap.push([t, k]);
    while (i > 0) {
      const p = (i - 1) >> 1;
      if (heap[p][0] <= t) break;
      heap[i] = heap[p];
      i = p;
    }
    heap[i] = [t, k];
  };
  const pop = () => {
    const top = heap[0], last = heap.pop();
    if (heap.length) {
      let i = 0;
      for (;;) {
        let c = 2 * i + 1;
        if (c >= heap.length) break;
        if (c + 1 < heap.length && heap[c + 1][0] < heap[c][0]) c++;
        if (heap[c][0] >= last[0]) break;
        heap[i] = heap[c];
        i = c;
      }
      heap[i] = last;
    }
    return top;
  };
  const neighbours = (k) => {
    const i = k % M, j = (k / M) | 0, out = [];
    if (i > 0) out.push(k - 1);
    if (i < M - 1) out.push(k + 1);
    if (j > 0) out.push(k - M);
    if (j < M - 1) out.push(k + M);
    return out;
  };

  for (let k = 0; k < M * M; k++) {
    if (h[k] >= 0) { T[k] = 0; continue; }
    for (const n of neighbours(k)) {
      if (h[n] < 0) continue;
      const t = (CELL * (-h[k] / (h[n] - h[k]))) / speed(k);
      if (t < T[k]) T[k] = t;
    }
    if (T[k] < Infinity) push(T[k], k);
  }
  while (heap.length) {
    const [t, k] = pop();
    if (t > T[k] + 1e-4) continue;
    for (const n of neighbours(k)) {
      if (h[n] >= 0) continue;
      const i = n % M, j = (n / M) | 0;
      const a = Math.min(i > 0 ? T[n - 1] : Infinity, i < M - 1 ? T[n + 1] : Infinity);
      const b = Math.min(j > 0 ? T[n - M] : Infinity, j < M - 1 ? T[n + M] : Infinity);
      const f = CELL / speed(n);
      const next = Math.abs(a - b) >= f ? Math.min(a, b) + f : (a + b + Math.sqrt(2 * f * f - (a - b) ** 2)) / 2;
      if (next < T[n] - 1e-4) { T[n] = next; push(next, n); }
    }
  }

  for (let k = 0; k < T.length; k++) T[k] = Math.min(T[k], 120);
  const tmp = new Float32Array(T.length);
  for (let it = 0; it < 4; it++) {          // smooth the wave fronts
    tmp.set(T);
    for (let j = 1; j < M - 1; j++) for (let i = 1; i < M - 1; i++) {
      const k = j * M + i;
      if (h[k] < 0) T[k] = (tmp[k] * 4 + tmp[k - 1] + tmp[k + 1] + tmp[k - M] + tmp[k + M]) / 8;
    }
  }

  const dir = new Float32Array(M * M * 2);  // unit vector towards shore
  for (let j = 2; j < M - 2; j++) for (let i = 2; i < M - 2; i++) {
    const k = j * M + i;
    const x = T[k - 2] - T[k + 2], z = T[k - 2 * M] - T[k + 2 * M], len = Math.hypot(x, z);
    if (len > 1e-5) { dir[k * 2] = x / len; dir[k * 2 + 1] = z / len; }
  }
  return { T, dir };
}