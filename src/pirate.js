import * as THREE from 'three/webgpu';
import { mergeGeometries } from 'three/addons/utils/BufferGeometryUtils.js';

const V = (x = 0, y = 0, z = 0) => new THREE.Vector3(x, y, z);
const PI = Math.PI;

function fabric(hex, roughness = .86, metalness = 0) {
  const size = 128, canvas = document.createElement('canvas'); canvas.width = canvas.height = size;
  const g = canvas.getContext('2d'), image = g.createImageData(size, size), base = new THREE.Color(hex);
  base.convertLinearToSRGB();
  let seed = 41;
  const random = () => { seed = (seed * 16807) % 2147483647; return seed / 2147483647; };
  for (let y = 0; y < size; y++) for (let x = 0; x < size; x++) {
    const i = (y * size + x) * 4, weave = ((x % 4 === 0) !== (y % 4 === 0) ? .94 : 1.04);
    const grain = .94 + random() * .12;
    image.data[i] = Math.min(255, base.r * 255 * weave * grain);
    image.data[i + 1] = Math.min(255, base.g * 255 * weave * grain);
    image.data[i + 2] = Math.min(255, base.b * 255 * weave * grain); image.data[i + 3] = 255;
  }
  g.putImageData(image, 0, 0);
  const map = new THREE.CanvasTexture(canvas); map.colorSpace = THREE.SRGBColorSpace;
  map.wrapS = map.wrapT = THREE.RepeatWrapping; map.repeat.set(1.5, 1.5);
  return new THREE.MeshStandardMaterial({ map, roughness, metalness, side: THREE.DoubleSide });
}

/** A lightweight adaptation of the supplied pirate.html character. The skeleton,
 * clothing silhouette and equipment are retained, while cloth/hair Verlet
 * simulation and the 4K character-only shadow rig are replaced by lightweight
 * rigid details and the game's existing shadow map. */
export class PiratePlayer {
  constructor(scene, rig) {
    this.rig = rig; this.settings = { avatar: true }; this.phase = 0; this.time = 0;
    this.group = new THREE.Group(); this.group.name = 'Pirate player'; scene.add(this.group);
    this.bones = []; this.B = {}; this.W = {};
    this.makeSkeleton(); this.makeMaterials(); this.makeBody(); this.makeEquipment();
    this.rest = this.bones.map((b) => ({ p: b.position.clone(), q: b.quaternion.clone() }));
    this.group.visible = false;
  }

  makeSkeleton() {
    const bone = (name, parent, x, y, z = 0) => {
      const b = new THREE.Bone(); b.name = name; this.W[name] = V(x, y, z); b.position.copy(this.W[name]);
      if (parent) { b.position.sub(this.W[parent]); this.B[parent].add(b); } else this.group.add(b);
      this.B[name] = b; this.bones.push(b);
    };
    bone('hips', null, 0, 1); bone('spine', 'hips', 0, 1.12); bone('chest', 'spine', 0, 1.3);
    bone('neck', 'chest', 0, 1.52); bone('head', 'neck', 0, 1.6);
    for (const [s, k] of [['L', 1], ['R', -1]]) {
      bone('arm' + s, 'chest', .21 * k, 1.44); bone('fore' + s, 'arm' + s, .3 * k, 1.18); bone('hand' + s, 'fore' + s, .37 * k, .93);
      bone('leg' + s, 'hips', .1 * k, .96); bone('shin' + s, 'leg' + s, .11 * k, .53); bone('foot' + s, 'shin' + s, .12 * k, .09);
    }
    this.group.updateMatrixWorld(true); this.skeleton = new THREE.Skeleton(this.bones);
  }

  makeMaterials() {
    this.M = {
      coat: fabric('#806047', .92), pants: fabric('#5e4939', .95), shirt: fabric('#eee0c5', .88),
      leather: fabric('#7b5b3d', .55), boot: fabric('#6b503d', .65), sash: fabric('#e2cfad', .88),
      red: fabric('#a34330', .85), metal: fabric('#a18c67', .38, .8), hair: fabric('#382518', .75),
      felt: fabric('#584132', .92), skin: new THREE.MeshStandardMaterial({ color: 0xb9856a, roughness: .62 }),
      eye: new THREE.MeshStandardMaterial({ color: 0xd8c7b4, roughness: .35 }),
      iris: new THREE.MeshStandardMaterial({ color: 0x2b160c, roughness: .3 }),
      steel: new THREE.MeshStandardMaterial({ color: 0xb8bcc2, metalness: .9, roughness: .28 }),
    };
    for (const key of ['coat', 'pants', 'shirt', 'leather', 'boot', 'sash', 'red', 'felt', 'hair']) {
      this.M[key].emissive.set(key === 'shirt' ? 0x514735 : 0x2c1d12);
      this.M[key].emissiveIntensity = .38;
    }
    this.M.skin.emissive.set(0x2a160e);
    this.M.skin.emissiveIntensity = .22;
  }

  skin(rings, material, seg = 16) {
    rings.sort((a, b) => a[1] - b[1]);
    const p = [], uv = [], si = [], sw = [], idx = [];
    rings.forEach(([x, y, z, rx, rz, a, b = a, w = 0], r) => {
      for (let i = 0; i <= seg; i++) {
        const t = i / seg * PI * 2, fold = 1 + .018 * Math.sin(t * 7 + y * 31) * Math.sin(y * 47);
        p.push(x + Math.cos(t) * rx * fold, y, z + Math.sin(t) * rz * fold); uv.push(i / seg, y * 2);
        si.push(this.bones.indexOf(this.B[a]), this.bones.indexOf(this.B[b]), 0, 0); sw.push(1 - w, w, 0, 0);
        if (i < seg && r < rings.length - 1) {
          const n = r * (seg + 1) + i, m = n + seg + 1; idx.push(n, m, n + 1, n + 1, m, m + 1);
        }
      }
    });
    const g = new THREE.BufferGeometry();
    g.setAttribute('position', new THREE.Float32BufferAttribute(p, 3)); g.setAttribute('uv', new THREE.Float32BufferAttribute(uv, 2));
    g.setAttribute('skinIndex', new THREE.Uint16BufferAttribute(si, 4)); g.setAttribute('skinWeight', new THREE.Float32BufferAttribute(sw, 4));
    g.setIndex(idx); g.computeVertexNormals();
    const mesh = new THREE.SkinnedMesh(g, material); mesh.castShadow = mesh.receiveShadow = true; mesh.frustumCulled = false;
    this.group.add(mesh); mesh.bind(this.skeleton); return mesh;
  }

  part(bone, geometry, material, worldPosition, rotation = [0, 0, 0], scale = [1, 1, 1]) {
    const mesh = new THREE.Mesh(geometry, material);
    mesh.position.copy(V(...worldPosition).sub(this.W[bone])); mesh.rotation.set(...rotation); mesh.scale.set(...scale);
    mesh.castShadow = mesh.receiveShadow = true; this.B[bone].add(mesh); return mesh;
  }

  makeBody() {
    const M = this.M;
    this.skin([
      [0, .92, 0, .155, .11, 'hips'], [0, 1.04, 0, .15, .11, 'hips', 'spine', .3],
      [0, 1.15, 0, .145, .105, 'spine'], [0, 1.27, 0, .165, .12, 'spine', 'chest', .6],
      [0, 1.39, 0, .195, .125, 'chest'], [0, 1.47, 0, .195, .1, 'chest'], [0, 1.53, 0, .06, .055, 'chest', 'neck', .3],
    ], M.coat);
    this.skin([[0, .62, 0, .19, .14, 'hips'], [0, .78, 0, .18, .13, 'hips'], [0, .96, 0, .17, .12, 'hips', 'spine', .25]], M.coat, 20);
    this.skin([[0, 1.48, 0, .058, .058, 'neck'], [0, 1.54, 0, .052, .053, 'neck', 'head', .4], [0, 1.59, 0, .051, .053, 'head']], M.skin, 16);
    for (const [s, k] of [['L', 1], ['R', -1]]) {
      const a = 'arm' + s, f = 'fore' + s, h = 'hand' + s, l = 'leg' + s, n = 'shin' + s, ft = 'foot' + s;
      this.skin([
        [.15 * k, 1.485, 0, .01, .01, 'chest'], [.19 * k, 1.465, 0, .075, .075, 'chest', a, .6],
        [.23 * k, 1.39, 0, .07, .07, a], [.28 * k, 1.23, 0, .056, .058, a], [.30 * k, 1.18, 0, .056, .058, a, f, .5],
        [.32 * k, 1.12, 0, .058, .06, f], [.34 * k, 1.05, 0, .066, .07, f],
      ], M.coat);
      this.skin([[.335 * k, 1.065, 0, .084, .086, f], [.357 * k, .975, 0, .095, .096, f]], M.coat, 16);
      this.skin([[.35 * k, 1.01, 0, .045, .045, f], [.367 * k, .94, 0, .035, .033, f, h, .6]], M.shirt, 12);
      this.skin([[.1 * k, 1, 0, .085, .095, 'hips'], [.1 * k, .9, 0, .09, .095, 'hips', l, .7],
        [.105 * k, .72, 0, .075, .078, l], [.11 * k, .56, 0, .06, .064, l, n, .3], [.11 * k, .5, 0, .06, .064, l, n, .7],
        [.115 * k, .4, 0, .062, .066, n]], M.pants);
      this.skin([[.12 * k, .02, 0, .058, .07, ft], [.12 * k, .1, 0, .058, .064, n, ft, .6],
        [.117 * k, .24, 0, .064, .07, n], [.115 * k, .43, 0, .072, .076, n]], M.boot);
      this.part(h, new THREE.SphereGeometry(.034, 12, 8), M.skin, [.378 * k, .895, .002], [0, 0, .22 * k], [.48, 1.3, 1.08]);
      for (let j = 0; j < 3; j++) this.part(h, new THREE.CylinderGeometry(.007, .009, .045, 6), M.skin,
        [.378 * k, .855, (j - 1) * .018], [0, 0, .12 * k]);
      this.part(ft, new THREE.BoxGeometry(.085, .016, .06), M.leather, [.12 * k, .008, -.038]);
    }

    // Head and face are rigidly attached to the head bone, avoiding a second
    // high-resolution skinned mesh in the game scene.
    this.part('head', new THREE.SphereGeometry(.15, 20, 14), M.skin, [0, 1.67, 0], [0, 0, 0], [.82, 1.08, .86]);
    this.part('head', new THREE.ConeGeometry(.025, .075, 8), M.skin, [0, 1.655, .137], [PI / 2, 0, 0]);
    for (const k of [-1, 1]) {
      this.part('head', new THREE.SphereGeometry(.018, 10, 8), M.eye, [.052 * k, 1.685, .119], [0, 0, 0], [1, .65, .45]);
      this.part('head', new THREE.SphereGeometry(.009, 8, 6), M.iris, [.052 * k, 1.685, .132], [0, 0, 0], [1, 1, .35]);
      this.part('head', new THREE.BoxGeometry(.055, .009, .009), M.hair, [.052 * k, 1.718, .125], [0, 0, -.12 * k]);
      this.part('head', new THREE.SphereGeometry(.025, 10, 8), M.skin, [.12 * k, 1.665, -.005], [0, 0, 0], [.35, 1.2, .8]);
    }
    this.part('head', new THREE.BoxGeometry(.075, .012, .012), M.hair, [0, 1.615, .137], [0, 0, 0]);
    this.part('head', new THREE.ConeGeometry(.035, .09, 8), M.hair, [0, 1.56, .105], [PI, 0, 0]);
  }

  makeEquipment() {
    const M = this.M;
    // Tricorn hat, bandana and layered hair locks.
    this.part('head', new THREE.CylinderGeometry(.235, .235, .018, 32), M.felt, [0, 1.79, -.005]);
    for (let i = 0; i < 3; i++) this.part('head', new THREE.BoxGeometry(.28, .025, .085), M.felt,
      [Math.sin(i * PI * 2 / 3) * .12, 1.805, Math.cos(i * PI * 2 / 3) * .12], [0, i * PI * 2 / 3, 0]);
    this.part('head', new THREE.CylinderGeometry(.13, .16, .18, 24), M.felt, [0, 1.89, -.008]);
    this.part('head', new THREE.CylinderGeometry(.162, .162, .035, 24), M.red, [0, 1.815, -.008]);
    const locks = [];
    for (let i = 0; i < 16; i++) {
      const a = i / 16 * PI * 2, r = .105 + (i % 2) * .012, points = [];
      for (let j = 0; j < 5; j++) points.push(V(Math.sin(a) * (r + j * .006), 1.75 - j * (.045 + (i % 3) * .006), Math.cos(a) * r - .015).sub(this.W.head));
      locks.push(new THREE.TubeGeometry(new THREE.CatmullRomCurve3(points), 6, .009, 5, false));
    }
    const hair = new THREE.Mesh(mergeGeometries(locks), M.hair); hair.castShadow = hair.receiveShadow = true; this.B.head.add(hair);

    // Belts, buckles, coat straps and a cutlass at the hip.
    this.part('hips', new THREE.TorusGeometry(.17, .018, 6, 24), M.leather, [0, 1.06, 0], [PI / 2, 0, 0], [1, .8, 1]);
    this.part('hips', new THREE.BoxGeometry(.065, .055, .018), M.metal, [0, 1.06, .14]);
    this.part('chest', new THREE.BoxGeometry(.035, .48, .018), M.leather, [-.11, 1.3, .135], [0, 0, -.45]);
    this.part('chest', new THREE.BoxGeometry(.035, .48, .018), M.leather, [.11, 1.3, .135], [0, 0, .45]);
    this.part('hips', new THREE.BoxGeometry(.055, .42, .018), M.leather, [-.19, .82, .03], [0, 0, -.25]);
    const blade = new THREE.Mesh(new THREE.BoxGeometry(.035, .68, .012), M.steel);
    blade.position.copy(V(-.23, .66, .07).sub(this.W.hips)); blade.rotation.z = -.28; blade.castShadow = true; this.B.hips.add(blade);
    this.part('hips', new THREE.CylinderGeometry(.018, .018, .16, 8), M.leather, [-.19, 1.01, .07], [0, 0, -.28]);
    // A second cutlass in the right hand makes the avatar readable in walk mode.
    this.part('handR', new THREE.BoxGeometry(.032, .62, .012), M.steel, [-.38, .58, .02], [0, 0, -.08]);
    this.part('handR', new THREE.CylinderGeometry(.017, .017, .14, 8), M.leather, [-.38, .93, .02]);
  }

  rotate(name, x = 0, y = 0, z = 0) {
    const b = this.B[name], rest = this.rest[this.bones.indexOf(b)]; b.quaternion.copy(rest.q);
    if (x) b.rotateX(x); if (y) b.rotateY(y); if (z) b.rotateZ(z);
  }

  update(dt) {
    const rig = this.rig, visible = this.settings.avatar && rig.walking && !rig.firstPerson;
    this.group.visible = visible; if (!visible) return;
    this.group.position.set(rig.pos.x, rig.pos.y, rig.pos.z); this.group.rotation.y = rig.yaw + PI;
    this.time += dt; const moving = rig.moving && rig.moveSpeed > .05;
    this.phase += dt * (moving ? Math.max(4, rig.moveSpeed * 1.65) : 1.25);
    this.bones.forEach((b, i) => { b.position.copy(this.rest[i].p); b.quaternion.copy(this.rest[i].q); });
    const swing = moving ? Math.sin(this.phase) * .52 : 0, breath = Math.sin(this.time * 1.7) * .018;
    this.rotate('legL', swing); this.rotate('legR', -swing);
    this.rotate('shinL', Math.max(0, -swing) * .75); this.rotate('shinR', Math.max(0, swing) * .75);
    this.rotate('footL', -swing * .25); this.rotate('footR', swing * .25);
    this.rotate('armL', -swing * .7, 0, -.12); this.rotate('armR', swing * .7, 0, .12);
    this.rotate('foreL', -.18 - Math.max(0, swing) * .25); this.rotate('foreR', -.18 - Math.max(0, -swing) * .25);
    this.rotate('spine', moving ? .06 : breath * .3, moving ? Math.sin(this.phase) * .06 : 0, 0);
    this.rotate('chest', moving ? .025 : breath, 0, 0);
    this.rotate('head', moving ? -.03 : Math.sin(this.time * .7) * .025, moving ? 0 : Math.sin(this.time * .45) * .08, 0);
    this.B.hips.position.y += moving ? Math.abs(Math.sin(this.phase * 2)) * .025 : breath * .12;
  }
}
