import * as THREE from 'three/webgpu';
import {
  texture, uniform, varying, positionGeometry, positionWorld, cameraPosition,
  vec2, vec3, float, color, mix, smoothstep, clamp, max, min, abs, pow, exp,
  sin, cos, fract, dot, normalize, reflect, select, length,
} from 'three/tsl';
import { N, HALF, sampleHeight, clamp as jsClamp, smoothstep as jsSmooth } from './config.js';
import { M, CELL, buildShoreMap } from './shoremap.js';
import { skyRadiance, sunDirection, sunColor } from './sky.js';
import { makeDetailTexture } from './noise.js';

const TAU = Math.PI * 2;
// Open-sea swell: [wavelength, amplitude, heading offset]
const SWELL = [[61, 0.28, 0], [37, 0.16, 0.45], [19, 0.08, -0.6], [11, 0.04, 1.1]];

let cpu = null; // data used by getWaterHeightAt
const settings = { height: 1.15, period: 8, wind: 1, windDir: 200, clarity: 1, foam: 1, speed: 1, debug: false };
let time = 0;

function makeTexture(data, size, format, type, repeat) {
  const t = new THREE.DataTexture(data, size, size, format, type);
  t.wrapS = t.wrapT = repeat ? THREE.RepeatWrapping : THREE.ClampToEdgeWrapping;
  t.magFilter = THREE.LinearFilter;
  t.minFilter = repeat ? THREE.LinearMipmapLinearFilter : THREE.LinearFilter;
  t.generateMipmaps = repeat;
  t.anisotropy = repeat ? 8 : 1;
  t.needsUpdate = true;
  return t;
}

/** CPU copy of the wave shape, for buoyancy and gameplay. */
export function getWaterHeightAt(x, z, t = time) {
  if (!cpu) return 0;
  const h = sampleHeight(cpu.heights, x, z);
  if (h >= 0) return 0;
  const d = -h, gx = jsClamp((x + HALF) / CELL, 0, M - 1.001), gz = jsClamp((z + HALF) / CELL, 0, M - 1.001);
  const i = Math.floor(gx), j = Math.floor(gz), fx = gx - i, fz = gz - j, k = j * M + i, T = cpu.T;
  const travel = (T[k] * (1 - fx) + T[k + 1] * fx) * (1 - fz) + (T[k + M] * (1 - fx) + T[k + M + 1] * fx) * fz;
  const outside = jsSmooth(920, 1015, Math.max(Math.abs(x), Math.abs(z)));
  const blend = (1 - jsSmooth(30, 55, travel)) * (1 - outside);
  const cycle = (t + travel + 0.5 * Math.sin(x * 0.031) + 0.4 * Math.sin(z * 0.043 + 1.7)) / settings.period;
  const xc = cycle + 0.5 - Math.floor(cycle + 0.5) - 0.5;
  const set = 1 + 0.08 * Math.sin((cycle * TAU) / 7);
  const Hs = settings.height * set * jsClamp(Math.pow(6 / Math.max(d, 0.5), 0.25), 1, 1.5);
  const ratio = Hs / Math.max(0.78 * d, 0.01);
  const steep = jsSmooth(0.45, 1, ratio), broken = jsSmooth(1, 1.35, ratio);
  const H = Math.min(Hs, 0.78 * d * (1 - 0.15 * broken));
  const w = xc < 0 ? 0.42 - 0.32 * steep : 0.45;
  const c = Math.cos(Math.min(Math.abs(xc) / w, 1) * Math.PI) * 0.5 + 0.5;
  let y = H * (Math.pow(Math.max(c, 1e-4), 1.4) - 0.2) * blend;
  let open = 0;
  const base = (settings.windDir * Math.PI) / 180;
  for (const [len, amp, off] of SWELL) {
    const a = base + off, q = TAU / len;
    open += amp * Math.sin((x * Math.cos(a) + z * Math.sin(a)) * q - t * Math.sqrt(9.81 * q));
  }
  y += open * settings.wind * (1 - 0.8 * blend) * jsSmooth(0.5, 5, d);
  return y;
}

export function createOcean(terrainMaterial) {
  const heightData = new Uint16Array(N * N);
  const shoreData = new Uint16Array(M * M * 4);
  const heightTex = makeTexture(heightData, N, THREE.RedFormat, THREE.HalfFloatType, false);
  const shoreTex = makeTexture(shoreData, M, THREE.RGBAFormat, THREE.HalfFloatType, false);
  const grainTex = makeTexture(makeDetailTexture(91, 'grain'), 512, THREE.RGBAFormat, THREE.UnsignedByteType, true);
  const laceTex = makeTexture(makeDetailTexture(92, 'rock'), 512, THREE.RGBAFormat, THREE.UnsignedByteType, true);

  const uTime = uniform(0), uHeight = uniform(1), uPeriod = uniform(8), uWind = uniform(1);
  const uWindDir = uniform(0), uClarity = uniform(1), uFoam = uniform(1), uDebug = uniform(0);
  const uCenter = uniform(new THREE.Vector2());

  const terrainAt = (p) => texture(heightTex, p.add(HALF + 0.5).div(N)).level(0).r;
  const shoreAt = (p) => texture(shoreTex, p.add(HALF).div(CELL).add(0.5).div(M)).level(0);
  const alongShore = (p) => sin(p.x.mul(0.031)).mul(0.5).add(sin(p.y.mul(0.043).add(1.7)).mul(0.4));

  /** Run-up level of the swash, plus its phase. Shared by water and wet sand. */
  function swash(p) {
    const cycle = uTime.add(alongShore(p)).div(uPeriod);
    const u = fract(cycle);
    const R = uHeight.mul(0.4).mul(sin(cycle.mul(TAU / 7)).mul(0.08).add(1));
    const up = sin(clamp(u.div(0.3), 0, 1).mul(Math.PI / 2));
    const down = pow(max(float(1).sub(u.sub(0.3).div(0.7)), 0.0001), 1.4);
    return { level: R.mul(select(u.lessThan(0.3), up, down)).add(0.02), u, R };
  }

  function surface(p) {
    const outside = smoothstep(920, 1015, max(abs(p.x), abs(p.y)));
    const h = mix(terrainAt(p), float(-40), outside);
    const shore = shoreAt(p);
    const d = max(h.negate(), 0);
    const blend = smoothstep(30, 55, shore.r).oneMinus().mul(outside.oneMinus());

    const cycle = uTime.add(shore.r).add(alongShore(p)).div(uPeriod);
    const x = fract(cycle.add(0.5)).sub(0.5);       // 0 at the crest
    const set = sin(cycle.mul(TAU / 7)).mul(0.08).add(1);
    const Hs = uHeight.mul(set).mul(clamp(pow(float(6).div(max(d, 0.5)), 0.25), 1, 1.5));
    const ratio = Hs.div(max(d.mul(0.78), 0.01));   // breaks at H = 0.78 d
    const steep = smoothstep(0.45, 1.0, ratio);
    const broken = smoothstep(1.0, 1.35, ratio);
    const H = min(Hs, d.mul(0.78).mul(broken.mul(-0.15).add(1)));

    const width = select(x.lessThan(0), mix(0.42, 0.1, steep), float(0.45));
    const c = cos(min(abs(x).div(width), 1).mul(Math.PI)).mul(0.5).add(0.5);
    const shape = pow(max(c, 0.0001), 1.4);
    let y = H.mul(shape.sub(0.2)).mul(blend);

    let open = float(0);
    for (const [len, amp, off] of SWELL) {
      const a = uWindDir.add(off), q = TAU / len;
      const along = p.x.mul(cos(a)).add(p.y.mul(sin(a)));
      open = open.add(sin(along.mul(q).sub(uTime.mul(Math.sqrt(9.81 * q)))).mul(amp));
    }
    y = y.add(open.mul(uWind).mul(blend.mul(-0.8).add(1)).mul(smoothstep(0.5, 5, d)));

    // Thin sheet of water running up the sand
    const sw = swash(p);
    const film = select(sw.level.greaterThan(h), clamp(sw.level.sub(h).mul(0.5), 0, 0.12).add(0.025), float(0));
    y = select(h.lessThan(2), max(y, h.add(film)), float(0));

    // Plunging lip: throw the crest forward, towards the shore
    const lip = smoothstep(0.75, 1.0, ratio).mul(smoothstep(1.1, 1.45, ratio).oneMinus()).mul(blend);
    const forward = shore.gb.mul(H.mul(1.2).mul(lip).mul(pow(shape, 5)));

    // Foam: on the lip, the broken front, and trailing behind it
    const trail = exp(fract(cycle).mul(-3));
    let foam = max(broken.mul(max(trail, pow(shape, 3))), lip.mul(pow(shape, 6))).mul(blend);

    // Splashes where the shore rises steeply (cliffs)
    const cliff = smoothstep(3, 8, terrainAt(p.add(shore.gb.mul(10))));
    const hit = cliff.mul(exp(shore.r.mul(-1.2))).mul(pow(shape, 3)).mul(blend);
    y = y.add(select(h.lessThan(0), hit.mul(uHeight).mul(1.2), float(0)));
    foam = max(foam, hit);

    return { y, forward, foam, h, shape, ratio, travel: shore.r, level: sw.level, H, blend };
  }

  // ---- vertex ----
  const gridXZ = positionGeometry.xz.add(uCenter);
  const vs = surface(gridXZ);
  const material = new THREE.MeshBasicNodeMaterial({ transparent: true, side: THREE.DoubleSide });
  material.forceSinglePass = true;
  material.alphaTest = 0.01;
  material.positionNode = vec3(gridXZ.x.add(vs.forward.x), vs.y, gridXZ.y.add(vs.forward.y));

  // ---- fragment ----
  const p = varying(gridXZ);
  const s = surface(p);
  const e = 0.35;
  const sx = surface(p.add(vec2(e, 0))), sz = surface(p.add(vec2(0, e)));
  const dist = length(cameraPosition.sub(positionWorld));
  const windVec = vec2(cos(uWindDir), sin(uWindDir)).mul(uTime);
  const g1 = texture(grainTex, p.div(17).sub(windVec.mul(0.035))).rg.mul(2).sub(1);
  const g2 = texture(grainTex, vec2(p.y, p.x.negate()).div(5.3).add(windVec.mul(0.09))).rg.mul(2).sub(1);
  const g3 = texture(grainTex, p.div(127).sub(windVec.mul(0.008))).rg.mul(2).sub(1);
  const ripple = g1.mul(0.45).add(g2.mul(0.25).mul(smoothstep(30, 250, dist).oneMinus()))
    .add(g3.mul(0.35)).mul(uWind.mul(0.5).add(0.3))
    .mul(smoothstep(300, 4000, dist).mul(-0.7).add(1));

  const view = normalize(cameraPosition.sub(positionWorld));
  let n = normalize(vec3(
    s.y.sub(sx.y).div(e).sub(ripple.x), 1, s.y.sub(sz.y).div(e).sub(ripple.y)));
  n = select(dot(n, view).lessThan(0), reflect(n, view), n);

  const depth = max(positionWorld.y.sub(s.h), 0);
  const r0 = reflect(view.negate(), n);
  const r = normalize(vec3(r0.x, abs(r0.y), r0.z));
  const fresnel = pow(clamp(float(1).sub(dot(n, view)), 0.0001, 1), 5).mul(0.97).add(0.02);

  const deepness = exp(max(s.h.negate(), 0).div(uClarity.mul(6)).negate()).oneMinus();
  let body = mix(color(0x2bc4b4), color(0x03294a), deepness);
  const backlit = pow(max(dot(view.negate(), vec3(sunDirection.x, 0, sunDirection.z).normalize()), 0.0001), 2);
  const thin = s.shape.mul(clamp(s.H, 0, 1.5)).mul(s.blend);
  body = body.add(color(0x2fd9a0).mul(thin.mul(backlit.mul(0.6).add(0.15))));

  const glint = uniform(sunColor).mul(pow(max(dot(r, uniform(sunDirection)), 0.0001), 500).mul(7));
  let water = mix(body, skyRadiance(r), fresnel).add(glint);

  // Lacy foam
  const lace1 = texture(laceTex, p.div(6.5).add(vec2(uTime.mul(0.012), 0))).b;
  const lace2 = texture(laceTex, p.div(2.3).sub(vec2(0, uTime.mul(0.02)))).b;
  const lace = smoothstep(0.25, 0.75, lace1.mul(0.65).add(lace2.mul(0.35))).oneMinus();
  const onLand = s.h.greaterThan(-0.02);
  const above = s.level.sub(s.h);
  const edgeFoam = select(s.h.greaterThan(-0.25),
    smoothstep(0.0, 0.11, above).oneMinus().mul(0.9).add(0.12), float(0));
  const cover = clamp(max(s.foam, edgeFoam).mul(uFoam), 0, 1);
  const foam = smoothstep(float(0.95).sub(cover), float(1.25).sub(cover), lace.mul(0.75).add(0.2))
    .mul(clamp(cover.mul(3), 0, 1));
  const foamColor = color(0xf4f8f4).mul(lace2.mul(0.3).add(0.72));
  water = mix(water, foamColor, foam);

  // Debug: wave fronts (white lines) and breaking zone (red)
  const bands = smoothstep(0.85, 1.0, fract(s.travel.div(uPeriod)));
  const zone = select(s.ratio.greaterThan(1).and(s.h.lessThan(0)), float(1), float(0));
  const debug = mix(mix(color(0x0a3a66), color(0xff2a20), zone), vec3(1), bands);
  material.colorNode = mix(water, debug, uDebug);

  const bodyAlpha = exp(depth.mul(-0.55).div(uClarity)).oneMinus();
  const wetAlpha = max(bodyAlpha, fresnel, foam, float(0.12));
  const landAlpha = smoothstep(0.0, 0.025, above).mul(max(foam, float(0.3)));
  material.opacityNode = mix(select(onLand, landAlpha, wetAlpha), float(1), uDebug);

  // ---- camera-centred grid: 0.6 m cells nearby, reaching 6 km ----
  const SEG = 440;
  const geometry = new THREE.PlaneGeometry(2, 2, SEG, SEG).rotateX(-Math.PI / 2);
  const pos = geometry.attributes.position;
  const warp = (u) => 140 * u + 5860 * u ** 5;
  for (let i = 0; i < pos.count; i++) pos.setXYZ(i, warp(pos.getX(i)), 0, warp(pos.getZ(i)));
  const mesh = new THREE.Mesh(geometry, material);
  mesh.frustumCulled = false;
  mesh.visible = false;

  // ---- wet, glossy, slowly drying sand and caustics on the terrain ----
  const wp = positionWorld, sw = swash(wp.xz);
  const uOff = float(1).sub(pow(clamp(wp.y.div(sw.R), 0.0001, 1), 1 / 1.4)).mul(0.7).add(0.3);
  const drying = exp(fract(sw.u.sub(uOff)).mul(uPeriod).div(-7));
  const wet = select(wp.y.lessThan(sw.level), float(1), drying)
    .mul(smoothstep(sw.R.mul(0.8), sw.R.add(0.04), wp.y).oneMinus());
  const c1 = texture(laceTex, wp.xz.div(7).add(vec2(uTime.mul(0.02), uTime.mul(0.013)))).b;
  const c2 = texture(laceTex, wp.xz.div(9).sub(vec2(uTime.mul(0.017), 0))).b;
  const caustic = smoothstep(0.22, 0.46, c1.add(c2).mul(0.5)).oneMinus()
    .mul(smoothstep(0.05, 0.6, wp.y.negate())).mul(smoothstep(2, 8, wp.y.negate()).oneMinus());
  terrainMaterial.colorNode = terrainMaterial.colorNode
    .mul(mix(vec3(1), vec3(0.6, 0.56, 0.5), wet)).mul(caustic.mul(0.9).add(1));
  terrainMaterial.roughnessNode = mix(terrainMaterial.roughnessNode, float(0.18), wet);

  function setData(heights) {
    for (let i = 0; i < heights.length; i++) heightData[i] = THREE.DataUtils.toHalfFloat(heights[i]);
    const { T, dir } = buildShoreMap(heights);
    for (let k = 0; k < M * M; k++) {
      shoreData[k * 4] = THREE.DataUtils.toHalfFloat(T[k]);
      shoreData[k * 4 + 1] = THREE.DataUtils.toHalfFloat(dir[k * 2]);
      shoreData[k * 4 + 2] = THREE.DataUtils.toHalfFloat(dir[k * 2 + 1]);
    }
    heightTex.needsUpdate = shoreTex.needsUpdate = true;
    cpu = { heights, T };
    mesh.visible = true;
  }

  function update(dt, center) {
    time += dt * settings.speed;
    uTime.value = time;
    uHeight.value = settings.height;
    uPeriod.value = settings.period;
    uWind.value = settings.wind;
    uWindDir.value = (settings.windDir * Math.PI) / 180;
    uClarity.value = settings.clarity;
    uFoam.value = settings.foam;
    uDebug.value = settings.debug ? 1 : 0;
    uCenter.value.set(Math.round(center.x), Math.round(center.z));
  }

  return { mesh, settings, setData, update };
}