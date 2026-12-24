export const SIZE = 2048;            // metres
export const HALF = SIZE / 2;
export const N = SIZE + 1;           // height samples per side (1 m spacing)
export const CHUNK = 128;            // metres per chunk
export const CHUNKS = SIZE / CHUNK;
export const MAX_WALK_DEG = 30;

export const clamp = (v, a, b) => (v < a ? a : v > b ? b : v);
export const lerp = (a, b, t) => a + (b - a) * t;
export const smoothstep = (a, b, v) => {
  const t = clamp((v - a) / (b - a), 0, 1);
  return t * t * (3 - 2 * t);
};

/** Height on the 1 m grid, using the same triangle split as the LOD0 mesh. */
export function sampleHeight(H, x, z) {
  const gx = clamp(x + HALF, 0, SIZE - 1e-4), gz = clamp(z + HALF, 0, SIZE - 1e-4);
  const i = Math.floor(gx), j = Math.floor(gz), fx = gx - i, fz = gz - j;
  const k = j * N + i;
  const a = H[k], b = H[k + 1], c = H[k + N], d = H[k + N + 1];
  return fx + fz <= 1
    ? a + (b - a) * fx + (c - a) * fz
    : d + (c - d) * (1 - fx) + (b - d) * (1 - fz);
}