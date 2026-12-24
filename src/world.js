/** Public gameplay API: import from here to place vegetation, buildings and so on. */
import { CatmullRomCurve3, Vector3 } from 'three';
import { sampleHeight } from './config.js';

let heights = null;

/** Array of { name, type, width, maxSlopeDeg, curve } (updated in place). */
export const routeSplines = [];
/** Reserved sites: port, quay, fort, camp, coves, volcano, bay, ravine, plateaus. */
export const sites = {};

export function getHeightAt(x, z) {
  return heights ? sampleHeight(heights, x, z) : 0;
}

export function setWorld(data, routeTypes) {
  heights = data.heights;
  Object.assign(sites, data.layout);
  routeSplines.length = 0;
  for (const r of data.routes) {
    const curve = new CatmullRomCurve3(
      r.points.map((p) => new Vector3(p.x, p.y, p.z)), false, 'centripetal');
    curve.arcLengthDivisions = r.points.length * 4;
    routeSplines.push({
      name: r.name, type: r.type, width: routeTypes[r.type].width,
      maxSlopeDeg: r.maxSlopeDeg, curve,
    });
  }
}