import * as THREE from 'three/webgpu';
import {
  texture, uniform, positionWorld, cameraViewMatrix, color, float, vec2, vec3, vec4,
  mix, smoothstep, clamp, max, abs, pow, exp, sin, sqrt, dot, length, normalize,
} from 'three/tsl';
import { N, HALF } from './config.js';
import { createGrassGroundTextures } from './grass-ground.js';

// Textures are allocated once and refilled when the island is regenerated
function dataTexture(size, repeat) {
  const t = new THREE.DataTexture(new Uint8Array(size * size * 4), size, size);
  t.wrapS = t.wrapT = repeat ? THREE.RepeatWrapping : THREE.ClampToEdgeWrapping;
  t.magFilter = THREE.LinearFilter;
  t.minFilter = THREE.LinearMipmapLinearFilter;
  t.generateMipmaps = true;
  t.anisotropy = 8;
  return t;
}

/** 1 below `lo`, 0 above `hi`. WGSL does not allow reversed smoothstep edges. */
const fade = (lo, hi, x) => smoothstep(lo, hi, x).oneMinus();

/** Triplanar detail: returns a height and a world-space gradient. */
function triplanar(tex, p, w) {
  const x = tex.sample(p.zy), y = tex.sample(p.xz), z = tex.sample(p.xy);
  const gx = x.xy.mul(2).sub(1), gy = y.xy.mul(2).sub(1), gz = z.xy.mul(2).sub(1);
  const grad = vec3(0, gx.y, gx.x).mul(w.x)
    .add(vec3(gy.x, 0, gy.y).mul(w.y))
    .add(vec3(gz.x, gz.y, 0).mul(w.z));
  const height = x.z.mul(w.x).add(y.z.mul(w.y)).add(z.z.mul(w.z));
  return { height, grad };
}

export function createTerrainMaterial() {
  const grass = createGrassGroundTextures();
  const textures = {
    normal: dataTexture(N, false), route: dataTexture(N, false),
    grain: dataTexture(512, true), rock: dataTexture(512, true),
    grass: grass.map, grassNormal: grass.normal,
  };
  const uniforms = {
    uRouteVis: uniform(1),
    uGrassVis: uniform(1),
    uHeightScale: uniform(1),
    uVolcano: uniform(new THREE.Vector3()),
  };
  const { uRouteVis, uGrassVis, uHeightScale, uVolcano } = uniforms;
  const normalMap = texture(textures.normal), routeMap = texture(textures.route);
  const grainMap = texture(textures.grain), rockMap = texture(textures.rock);
  const grassMap = texture(textures.grass), grassNormalMap = texture(textures.grassNormal);

  const wp = positionWorld;
  const tUv = wp.xz.add(HALF + 0.5).div(N);
  const nt = normalMap.sample(tUv);
  const nxz = nt.xy.mul(2).sub(1);
  const Ng = normalize(vec3(nxz.x, sqrt(max(float(1).sub(dot(nxz, nxz)), 0.04)), nxz.y));
  const slope = Ng.y.oneMinus();
  const h = wp.y.div(uHeightScale);

  const rot1 = vec2(wp.x.mul(0.8).add(wp.z.mul(0.6)), wp.x.mul(-0.6).add(wp.z.mul(0.8)));
  const rot2 = vec2(wp.x.mul(0.6).sub(wp.z.mul(0.8)), wp.x.mul(0.8).add(wp.z.mul(0.6)));
  const macroA = grainMap.sample(wp.xz.div(611)).a;
  const macroB = grainMap.sample(rot1.div(157)).b;
  const fine = grainMap.sample(wp.xz.div(3.7));
  const mid = grainMap.sample(rot2.div(27)).b;
  const grassUv = wp.xz.div(3.5);
  const grassCover = grassMap.sample(grassUv).rgb;
  const grassNormal = grassNormalMap.sample(grassUv).xy.mul(2).sub(1);

  const w4 = pow(max(abs(Ng), vec3(0.0001)), vec3(4));
  const tw = w4.div(w4.x.add(w4.y).add(w4.z));
  const a = triplanar(rockMap, wp.div(9), tw);
  const b = triplanar(rockMap, wp.div(43), tw);

  const jitter = mid.sub(0.5).mul(2).add(macroB.sub(0.5));

  // Soil and bare earth
  const soil = mix(color(0x967048), color(0xb28f5b), smoothstep(0.35, 0.65, macroB));
  const earth = mix(color(0x744e34), color(0x93603e), mid);
  let col = mix(soil, earth, smoothstep(0.45, 0.62, macroA.add(mid.sub(0.5).mul(0.35))));
  col = col.mul(fine.b.mul(0.36).add(0.82));
  let rough = float(0.93);

  // Sand
  const sandW = fade(2.6, 5.2, h.add(jitter.mul(1.4))).mul(smoothstep(0.12, 0.25, slope).oneMinus());
  const sand = mix(color(0xdec28f), color(0xeed7a8), macroB).mul(fine.b.mul(0.2).add(0.9));
  col = mix(col, sand, sandW);

  // Rock and volcanic stone
  const rockW = smoothstep(0.30, 0.50, slope.add(jitter.mul(0.05)).add(b.height.sub(0.5).mul(0.08)));
  const strata = sin(wp.y.mul(0.75).add(b.height.mul(6)).add(macroB.mul(5))).mul(0.5).add(0.5);
  const rock = mix(color(0x706456), color(0xa49174), strata.mul(0.6).add(macroA.mul(0.4)))
    .mul(a.height.mul(0.75).add(0.55));
  const vd = length(wp.xz.sub(uVolcano.xy));
  const volW = fade(uVolcano.z.mul(0.42), uVolcano.z.mul(0.72), vd.add(jitter.mul(40)))
    .mul(smoothstep(45, 90, h.add(jitter.mul(18))));
  const basalt = mix(color(0x3a3432), color(0x5e483e),
    smoothstep(0.4, 0.7, macroB.add(b.height.sub(0.5).mul(0.4))))
    .mul(a.height.mul(0.75).add(0.6));

  col = mix(col, basalt.mul(1.08), volW);
  col = mix(col, mix(rock, basalt, volW), rockW);
  rough = mix(rough, 0.82, rockW);

  // A full-island grass surface covers ordinary land and most slopes. The
  // procedural forest colour remains as a fallback when grass is switched off.
  const forestNoise = smoothstep(0.2, 0.8, macroB.add(mid.sub(0.5)).add(fine.b.sub(0.5).mul(0.35)));
  const forest = mix(color(0x1b3b18), color(0x557f2c), forestNoise)
    .mul(fine.b.mul(0.25).add(0.82));
  const grassForest = grassCover.mul(fine.b.mul(0.18).add(0.82)).mul(vec3(0.88, 1.04, 0.82));
  const cover = mix(forest, grassForest, uGrassVis);
  const forestW = smoothstep(1.2, 3.8, h)
    .mul(smoothstep(1.8, 3.2, slope).oneMinus())
    .mul(smoothstep(uVolcano.z.mul(0.18), uVolcano.z.mul(0.42), vd.add(jitter.mul(30))));
  col = mix(col, cover, forestW.mul(0.98));

  // Static damp band and seabed (animated wetness arrives in stage 6)
  const wet = fade(-0.1, 0.12, h.add(mid.sub(0.5).mul(0.15)));
  col = col.mul(mix(vec3(1), vec3(0.58, 0.55, 0.52), wet));
  rough = mix(rough, 0.32, wet.mul(rockW.oneMinus()).mul(smoothstep(-2.5, -0.3, h)));
  col = mix(col, color(0x3e524a), fade(-18, -1, h));

  const gf = fine.xy.mul(2).sub(1);
  const gfv = vec3(gf.x, 0, gf.y);
  let grad = a.grad.mul(mix(0.12, 0.9, max(rockW, volW.mul(0.6))))
    .add(b.grad.mul(rockW.mul(0.9)))
    .add(gfv.mul(mix(0.35, 0.12, sandW).mul(rockW.oneMinus())));
  grad = grad.add(vec3(grassNormal.x, 0, grassNormal.y)
    .mul(forestW.mul(uGrassVis).mul(0.18)));

  // Routes: distances in metres to each route type
  const rd = routeMap.sample(tUv).mul(8);
  const edge = mid.sub(0.5).mul(1.1).add(fine.b.sub(0.5).mul(0.5));

  const mTrail = fade(1.15, 1.85, rd.g.add(edge)).mul(uRouteVis);
  col = mix(col, color(0xd0b07c).mul(fine.b.mul(0.3).add(0.85)), mTrail.mul(0.92));

  const mSecret = fade(0.45, 1.15, rd.a.add(edge)).mul(uRouteVis);
  col = mix(col, color(0x7a5a3e).mul(fine.b.mul(0.5).add(0.75)),
    mSecret.mul(smoothstep(0.25, 0.5, mid)).mul(0.9));

  const mMount = fade(0.6, 1.1, rd.b.add(edge.mul(0.5))).mul(uRouteVis);
  col = mix(col, color(0x96826e).mul(a.height.add(0.45)), mMount);
  grad = mix(grad, a.grad.mul(0.8), mMount);

  const mRoad = fade(2.7, 3.45, rd.r.add(edge.mul(0.7))).mul(uRouteVis);
  const rutX = rd.r.sub(1.1).add(mid.sub(0.5).mul(0.25)).div(0.3);
  const rut = exp(rutX.mul(rutX).negate());
  const centreX = rd.r.div(0.45);
  let dirt = color(0x9e744e).mul(fine.b.mul(0.28).add(0.86));
  dirt = mix(dirt, dirt.mul(0.62), rut);
  dirt = mix(dirt, color(0xb59267),
    exp(centreX.mul(centreX).negate()).mul(smoothstep(0.4, 0.7, fine.b)).mul(0.7));
  col = mix(col, dirt, mRoad);
  grad = mix(grad, gfv.mul(rut.oneMinus().mul(0.3)), mRoad);
  rough = mix(rough, mix(0.95, 0.72, rut), mRoad);

  col = col.mul(macroA.mul(0.28).add(0.86)).mul(nt.b);
  const worldN = normalize(Ng.sub(grad.sub(Ng.mul(dot(grad, Ng)))));

  const material = new THREE.MeshStandardNodeMaterial({ metalness: 0 });
  material.colorNode = col;
  material.roughnessNode = clamp(rough.add(fine.a.sub(0.5).mul(0.2)), 0.2, 1);
  material.normalNode = normalize(cameraViewMatrix.mul(vec4(worldN, 0)).xyz);

  function setData(d) {
    const sources = { normal: d.normalTex, route: d.routeTex, grain: d.grain, rock: d.rock };
    for (const [key, data] of Object.entries(sources)) {
      textures[key].image.data.set(data);
      textures[key].needsUpdate = true;
    }
    uHeightScale.value = d.params.heightScale;
    const v = d.layout.volcano;
    uVolcano.value.set(v.x, v.z, v.r);
  }
  return { material, uniforms, setData };
}