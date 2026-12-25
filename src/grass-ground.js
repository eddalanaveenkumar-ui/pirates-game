import * as THREE from 'three/webgpu';
import { mulberry32 } from './noise.js';

const SIZE = 1024;

// The twenty grass varieties and their base/tip colours come from the supplied
// grass reference. Drawing blades into a tile gives the whole island a real
// grass surface without creating instances while the player moves.
const SPECIES = [
  ['#24420f', '#6f9a2c'], ['#1b3a1c', '#4f8440'], ['#213b0e', '#6b8f2a'],
  ['#3a3b17', '#8b8c3e'], ['#35503f', '#8fb0a0'], ['#33501a', '#86a83a'],
  ['#294a12', '#72a02e'], ['#4a5830', '#a7ad72'], ['#1f4514', '#5c9230'],
  ['#1e3c16', '#689038'], ['#2b4515', '#7f9a3c'], ['#2a4a14', '#80a23c'],
  ['#3b5514', '#95aa38'], ['#5a5a24', '#c2ad62'], ['#5b5b2b', '#cbbd82'],
  ['#46503a', '#a9693a'], ['#17360f', '#587f1e'], ['#30481a', '#99a445'],
  ['#665329', '#c7ab68'], ['#24451a', '#76973f'],
];

function canvas(size) {
  const element = document.createElement('canvas');
  element.width = element.height = size;
  return element;
}

function wrappedOffsets(x, y, reach) {
  const xs = [0], ys = [0];
  if (x < reach) xs.push(SIZE);
  if (x > SIZE - reach) xs.push(-SIZE);
  if (y < reach) ys.push(SIZE);
  if (y > SIZE - reach) ys.push(-SIZE);
  return xs.flatMap((ox) => ys.map((oy) => [ox, oy]));
}

/** Create the island's grass colour and normal maps once, at startup. */
export function createGrassGroundTextures() {
  const colorCanvas = canvas(SIZE), heightCanvas = canvas(SIZE);
  const colorContext = colorCanvas.getContext('2d');
  const heightContext = heightCanvas.getContext('2d');
  const rand = mulberry32(0x6a55);
  const rr = (a, b) => a + (b - a) * rand();

  colorContext.fillStyle = '#31451f';
  colorContext.fillRect(0, 0, SIZE, SIZE);
  heightContext.fillStyle = '#707070';
  heightContext.fillRect(0, 0, SIZE, SIZE);

  // Broad moss/soil variation prevents a flat, repeated green carpet.
  for (let i = 0; i < 240; i++) {
    const x = rand() * SIZE, y = rand() * SIZE;
    const radius = rr(12, 100);
    const gradient = colorContext.createRadialGradient(x, y, 0, x, y, radius);
    const dark = rand() > .48;
    gradient.addColorStop(0, dark ? 'rgba(35,43,20,.28)' : 'rgba(104,125,48,.20)');
    gradient.addColorStop(1, 'rgba(0,0,0,0)');
    colorContext.fillStyle = gradient;
    colorContext.fillRect(x - radius, y - radius, radius * 2, radius * 2);
  }

  function blade(x, y, length, width, lean, base, tip, light) {
    const tipX = x + lean, tipY = y - length;
    const controlX = x + lean * .28, controlY = y - length * .58;
    const reach = length + Math.abs(lean) + width * 3;
    for (const [ox, oy] of wrappedOffsets(x, y, reach)) {
      colorContext.strokeStyle = base;
      colorContext.globalAlpha = .72;
      colorContext.lineWidth = width * 1.35;
      colorContext.lineCap = 'round';
      colorContext.beginPath();
      colorContext.moveTo(x + ox, y + oy);
      colorContext.quadraticCurveTo(controlX + ox, controlY + oy, tipX + ox, tipY + oy);
      colorContext.stroke();

      colorContext.strokeStyle = tip;
      colorContext.globalAlpha = .88;
      colorContext.lineWidth = Math.max(.35, width * .62);
      colorContext.beginPath();
      colorContext.moveTo(x + ox, y + oy);
      colorContext.quadraticCurveTo(controlX + ox, controlY + oy, tipX + ox, tipY + oy);
      colorContext.stroke();

      const shade = Math.max(0, Math.min(255, Math.round(light)));
      heightContext.strokeStyle = `rgb(${shade},${shade},${shade})`;
      heightContext.globalAlpha = .8;
      heightContext.lineWidth = Math.max(.5, width * 1.2);
      heightContext.lineCap = 'round';
      heightContext.beginPath();
      heightContext.moveTo(x + ox, y + oy);
      heightContext.quadraticCurveTo(controlX + ox, controlY + oy, tipX + ox, tipY + oy);
      heightContext.stroke();
    }
  }

  // Layered blade lengths and widths mimic the reference's dense mixed sward.
  for (let i = 0; i < 22000; i++) {
    const [base, tip] = SPECIES[(rand() * SPECIES.length) | 0];
    const length = rr(8, 58), width = rr(.45, 2.1);
    blade(rand() * SIZE, rand() * SIZE, length, width,
      rr(-.65, .65) * length, base, tip, rr(125, 225));
  }
  for (let i = 0; i < 7000; i++) {
    const [base, tip] = SPECIES[(rand() * SPECIES.length) | 0];
    const length = rr(3, 18);
    blade(rand() * SIZE, rand() * SIZE, length, rr(.25, .8),
      rr(-.5, .5) * length, base, tip, rr(110, 190));
  }
  colorContext.globalAlpha = 1;
  heightContext.globalAlpha = 1;

  const source = heightContext.getImageData(0, 0, SIZE, SIZE).data;
  const normalData = new Uint8Array(SIZE * SIZE * 4);
  const lightAt = (x, y) => source[(((y + SIZE) % SIZE) * SIZE + ((x + SIZE) % SIZE)) * 4] / 255;
  for (let y = 0; y < SIZE; y++) for (let x = 0; x < SIZE; x++) {
    const dx = (lightAt(x + 1, y) - lightAt(x - 1, y)) * 3.2;
    const dy = (lightAt(x, y + 1) - lightAt(x, y - 1)) * 3.2;
    const k = (y * SIZE + x) * 4;
    normalData[k] = Math.max(0, Math.min(255, Math.round(128 + dx * 127)));
    normalData[k + 1] = Math.max(0, Math.min(255, Math.round(128 + dy * 127)));
    normalData[k + 2] = 255;
    normalData[k + 3] = 255;
  }

  const map = new THREE.CanvasTexture(colorCanvas);
  map.colorSpace = THREE.SRGBColorSpace;
  map.wrapS = map.wrapT = THREE.RepeatWrapping;
  map.minFilter = THREE.LinearMipmapLinearFilter;
  map.anisotropy = 8;
  const normal = new THREE.DataTexture(normalData, SIZE, SIZE);
  normal.wrapS = normal.wrapT = THREE.RepeatWrapping;
  normal.magFilter = THREE.LinearFilter;
  normal.minFilter = THREE.LinearMipmapLinearFilter;
  normal.generateMipmaps = true;
  normal.anisotropy = 8;
  normal.needsUpdate = true;
  return { map, normal };
}
