import * as THREE from 'three/webgpu';
import GUI from 'three/addons/libs/lil-gui.module.min.js';
import Stats from 'three/addons/libs/stats.module.js';
import { createTerrainMaterial } from './material.js';
import { createSky, sunDirection, sunColor, horizonColor } from './sky.js';
import { TerrainChunks } from './chunks.js';
import { CameraRig } from './camera.js';
import { ROUTE_TYPES } from './routes.js';
import { getHeightAt, routeSplines, sites, setWorld } from './world.js';
import { createOcean, getWaterHeightAt } from './ocean.js';
import { createViews, STYLES } from './views.js';
import { Vegetation } from './vegetation.js';
import { PiratePlayer } from './pirate.js';

export { getHeightAt, getWaterHeightAt, routeSplines, sites };

const renderer = new THREE.WebGPURenderer({
  antialias: true,
  powerPreference: 'high-performance',
  forceWebGL: new URLSearchParams(location.search).has('webgl'),
});
renderer.setPixelRatio(Math.min(devicePixelRatio, 1.25));
renderer.setSize(innerWidth, innerHeight);
renderer.toneMapping = THREE.ACESFilmicToneMapping;
renderer.shadowMap.enabled = true;
renderer.shadowMap.type = THREE.PCFShadowMap;
document.body.appendChild(renderer.domElement);
await renderer.init();
const backend = renderer.backend.isWebGPUBackend ? 'WebGPU' : 'WebGL2 fallback';

const scene = new THREE.Scene();
scene.fog = new THREE.FogExp2(horizonColor, 0.00022);
const sky = createSky();
scene.add(sky);
scene.add(new THREE.HemisphereLight(0xa9c8f0, 0x8c6a4a, 1.0));
const sun = new THREE.DirectionalLight(sunColor, 3.6);
sun.castShadow = true;
sun.shadow.mapSize.set(2048, 2048);
sun.shadow.bias = -0.0001;
scene.add(sun, sun.target);

let shadowRadius = 0;
function updateShadow({ point, radius }) {
  if (Math.abs(radius - shadowRadius) > shadowRadius * 0.15) {
    shadowRadius = radius;
    const c = sun.shadow.camera;
    c.left = c.bottom = -radius;
    c.right = c.top = radius;
    c.near = 100;
    c.far = 5000;
    c.updateProjectionMatrix();
    sun.shadow.normalBias = (2 * radius / 2048) * 1.5;
  }
  sun.target.position.copy(point);
  sun.position.copy(point).addScaledVector(sunDirection, 2500);
}

const terrain = createTerrainMaterial();
const ocean = createOcean(terrain.material);
scene.add(ocean.mesh);
const chunks = new TerrainChunks(scene, terrain.material);
const vegetation = new Vegetation(scene);
const rig = new CameraRig(renderer.domElement);
const views = createViews(rig);
const player = new PiratePlayer(scene, rig);

const params = { seed: 1717, heightScale: 1, erosion: 1, routes: true, walk: false };
const hud = document.getElementById('hud');
const loading = document.getElementById('loading');
let worker = null, ready = false, generating = false;

function generate() {
  if (generating) return;
  generating = true;
  ready = false;
  worker?.terminate();
  worker = new Worker(new URL('./worker.js', import.meta.url), { type: 'module' });
  loading.style.display = 'grid';
  worker.onerror = (e) => { generating = false; loading.textContent = `Generation failed: ${e.message}`; };
  worker.onmessage = async ({ data }) => {
    if (data.progress) { loading.textContent = data.progress; return; }
    const d = data.result;
    try {
      setWorld(d, ROUTE_TYPES);
      terrain.setData(d);
      terrain.material.dispose();
      chunks.build(d.heights);
      ocean.setData(d.heights);
      walkCtrl.setValue(false);
      views.refresh();
      beachCtrl = beachCtrl.options(Object.fromEntries(views.list().map((name, i) => [name, i])))
        .name('beach').onChange(showView);
      views.show();
      await vegetation.build(d, rig.camera, rig.walking ? rig.pos : rig.orbit.target,
        (text) => { loading.textContent = text; });
      ready = true;
      generating = false;
      loading.style.display = 'none';
      worker.terminate();
    } catch (error) {
      generating = false;
      loading.textContent = `Generation failed: ${error.message}`;
      console.error(error);
    }
  };
  worker.postMessage({ seed: params.seed, heightScale: params.heightScale, erosion: params.erosion });
}

const gui = new GUI({ title: 'Pirate Island' });

const cam = gui.addFolder('Beach cameras');
let beachCtrl = cam.add(views.state, 'beach', { '…': 0 });
const styleCtrl = cam.add(views.state, 'style', Object.fromEntries(STYLES.map((s, i) => [s, i])))
  .name('view (keys 1-4)').onChange(showView);
const walkCtrl = cam.add(params, 'walk').name('walk mode (V)').onChange((v) => {
  rig.setWalk(v);
  firstPersonCtrl.updateDisplay();
  const focus = v ? rig.pos : rig.orbit.target;
  vegetation.refreshTrees(focus);
  vegetation.refreshGrass(rig.camera, focus);
  document.activeElement?.blur();
});

function showView() {
  walkCtrl.setValue(false);
  views.show();
  document.activeElement?.blur();
}

const o = ocean.settings;
const sea = gui.addFolder('Ocean');
sea.add(o, 'height', 0.2, 2.5, 0.05).name('wave height (m)');
sea.add(o, 'period', 5, 14, 0.5).name('wave period (s)');
sea.add(o, 'wind', 0, 2.5, 0.05).name('wind strength');
sea.add(o, 'windDir', 0, 360, 1).name('wind direction');
sea.add(o, 'clarity', 0.3, 2.5, 0.05).name('water clarity');
sea.add(o, 'foam', 0, 2, 0.05).name('foam amount');
sea.add(o, 'speed', 0, 2, 0.05).name('time speed');
sea.add(o, 'debug').name('shore / break debug');
const presets = {
  Calm: { height: 0.4, period: 7, wind: 0.3, foam: 0.7 },
  'Tropical Breeze': { height: 1.15, period: 8, wind: 1, foam: 1 },
  Storm: { height: 2.3, period: 11, wind: 2.4, foam: 1.5 },
};
const weather = { preset: 'Tropical Breeze' };
sea.add(weather, 'preset', Object.keys(presets)).onChange((name) => {
  Object.assign(o, presets[name]);
  sea.controllersRecursive().forEach((c) => c.updateDisplay());
});

const isl = gui.addFolder('Island');
isl.add(params, 'seed', 1, 99999, 1).onFinishChange(generate);
isl.add(params, 'heightScale', 0.6, 1.3, 0.05).name('height scale').onFinishChange(generate);
isl.add(params, 'erosion', 0, 2, 0.1).name('erosion strength').onFinishChange(generate);
isl.add(params, 'routes').name('route surfaces').onChange((v) => (terrain.uniforms.uRouteVis.value = v ? 1 : 0));
isl.close();

const veg = gui.addFolder('Vegetation');
veg.add(vegetation.settings, 'trees').name('trees');
veg.add(vegetation.settings, 'grass').name('grass');
veg.add(vegetation.settings, 'density', 0.25, 1, 0.05).name('grass density')
  .onFinishChange(() => {
    const focus = rig.walking ? rig.pos : rig.orbit.target;
    vegetation.refreshGrass(rig.camera, focus);
  });
veg.add(vegetation.settings, 'wind', 0, 2.5, 0.05).name('wind');

const playerFolder = gui.addFolder('Pirate player');
playerFolder.add({ enter: () => walkCtrl.setValue(true) }, 'enter').name('enter pirate walk (V)');
playerFolder.add(player.settings, 'avatar').name('avatar');
const firstPersonCtrl = playerFolder.add(rig, 'firstPerson').name('first-person view (F)')
  .onChange(() => { rig.cameraSnap = true; });

addEventListener('keydown', (e) => {
  if (!ready || e.target.tagName === 'INPUT') return;
  if (e.code === 'KeyV') walkCtrl.setValue(!params.walk);
  if (e.code === 'KeyF' && params.walk) {
    rig.firstPerson = !rig.firstPerson; rig.cameraSnap = true;
    firstPersonCtrl.updateDisplay();
    document.activeElement?.blur();
  }
  const i = ['Digit1', 'Digit2', 'Digit3', 'Digit4'].indexOf(e.code);
  if (i >= 0) styleCtrl.setValue(i);
  if (e.code === 'KeyB') beachCtrl.setValue((views.state.beach + 1) % views.list().length);
});

addEventListener('resize', () => {
  rig.camera.aspect = innerWidth / innerHeight;
  rig.camera.updateProjectionMatrix();
  renderer.setSize(innerWidth, innerHeight);
});

const stats = new Stats();
document.body.appendChild(stats.dom);
const forward = new THREE.Vector3(), center = new THREE.Vector3();
let last = performance.now();

renderer.setAnimationLoop(() => {
  const now = performance.now();
  const dt = Math.min((now - last) / 1000, 0.05);
  last = now;
  if (ready) {
    rig.update(dt);
    player.update(dt);
    const focus = rig.walking ? rig.pos : rig.orbit.target;
    chunks.update(rig.camera);
    vegetation.update(rig.camera, dt, focus);
    updateShadow(rig.shadowFocus());
    sky.position.copy(rig.camera.position);
    // Keep the finest water cells just ahead of the viewer
    rig.camera.getWorldDirection(forward).setY(0).normalize();
    if (!rig.walking && rig.camera.position.distanceTo(rig.orbit.target) > 300) center.copy(rig.orbit.target);
    else center.copy(rig.camera.position).addScaledVector(forward, 35);
    ocean.update(dt, center);
    hud.textContent = `${backend} · keys 1-4 views · B next beach · V walk · F first/third person · drag to look around`;
  }
  renderer.render(scene, rig.camera);
  stats.update();
});

generate();