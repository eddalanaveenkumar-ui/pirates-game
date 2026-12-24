import { createLayout, generateHeights } from './heightmap.js';
import { buildRoutes } from './routes.js';
import { makeDetailTexture } from './noise.js';
import { N, clamp } from './config.js';

/** RG = normal x/z, B = cavity ambient occlusion. */
function bakeNormals(H) {
  const out = new Uint8Array(N * N * 4);
  const at = (i, j) => H[clamp(j, 0, N - 1) * N + clamp(i, 0, N - 1)];
  for (let j = 0; j < N; j++) for (let i = 0; i < N; i++) {
    const nx = (at(i - 1, j) - at(i + 1, j)) / 2, nz = (at(i, j - 1) - at(i, j + 1)) / 2;
    const len = Math.hypot(nx, 1, nz);
    const avg = (at(i - 7, j) + at(i + 7, j) + at(i, j - 7) + at(i, j + 7)) / 4;
    const k = (j * N + i) * 4;
    out[k] = Math.round((nx / len * 0.5 + 0.5) * 255);
    out[k + 1] = Math.round((nz / len * 0.5 + 0.5) * 255);
    out[k + 2] = Math.round(clamp(1 + (at(i, j) - avg) * 0.09, 0.55, 1) * 255);
    out[k + 3] = 255;
  }
  return out;
}

self.onmessage = ({ data: params }) => {
  const progress = (text) => self.postMessage({ progress: text });
  const layout = createLayout(params.seed);
  const heights = generateHeights(params, layout, progress);
  progress('Surveying roads and trails…');
  const { routes, routeTex } = buildRoutes(heights, layout);
  progress('Painting textures…');
  const normalTex = bakeNormals(heights);
  const grain = makeDetailTexture(params.seed + 1, 'grain');
  const rock = makeDetailTexture(params.seed + 2, 'rock');
  self.postMessage(
    { result: { heights, normalTex, routeTex, grain, rock, routes, layout, params } },
    [heights.buffer, normalTex.buffer, routeTex.buffer, grain.buffer, rock.buffer]);
};