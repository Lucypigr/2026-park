import * as THREE from 'three';
import { fbm, mulberry32, valueNoise } from './noise';

/**
 * 程式生成貼圖（無外部素材）。所有貼圖皆可無縫重複，
 * 色彩貼圖使用 sRGB，法線貼圖使用線性色彩空間。
 */

export interface SurfaceTextures {
  map: THREE.Texture;
  normalMap: THREE.Texture;
}

type RGB = [number, number, number];

function hex(c: string): RGB {
  const n = parseInt(c.replace('#', ''), 16);
  return [(n >> 16) & 255, (n >> 8) & 255, n & 255];
}

function mix(a: RGB, b: RGB, t: number): RGB {
  return [a[0] + (b[0] - a[0]) * t, a[1] + (b[1] - a[1]) * t, a[2] + (b[2] - a[2]) * t];
}

const clamp01 = (v: number) => (v < 0 ? 0 : v > 1 ? 1 : v);

function finishColorTexture(tex: THREE.Texture, repeat = true): THREE.Texture {
  tex.colorSpace = THREE.SRGBColorSpace;
  if (repeat) tex.wrapS = tex.wrapT = THREE.RepeatWrapping;
  tex.anisotropy = 4;
  tex.generateMipmaps = true;
  tex.minFilter = THREE.LinearMipmapLinearFilter;
  tex.magFilter = THREE.LinearFilter;
  tex.needsUpdate = true;
  return tex;
}

/** 由高度場產生可重複的切線空間法線貼圖 */
function normalFromHeight(height: Float32Array, size: number, strength: number): THREE.DataTexture {
  const data = new Uint8Array(size * size * 4);
  const h = (x: number, y: number) => height[((y + size) % size) * size + ((x + size) % size)];
  for (let y = 0; y < size; y++) {
    for (let x = 0; x < size; x++) {
      const dx = (h(x + 1, y) - h(x - 1, y)) * strength;
      const dy = (h(x, y + 1) - h(x, y - 1)) * strength;
      const len = Math.hypot(dx, dy, 1);
      const i = (y * size + x) * 4;
      data[i] = ((-dx / len) * 0.5 + 0.5) * 255;
      // 畫布 y 向下、UV v 向上，因此 y 分量反向
      data[i + 1] = ((dy / len) * 0.5 + 0.5) * 255;
      data[i + 2] = ((1 / len) * 0.5 + 0.5) * 255;
      data[i + 3] = 255;
    }
  }
  const tex = new THREE.DataTexture(data, size, size, THREE.RGBAFormat);
  tex.wrapS = tex.wrapT = THREE.RepeatWrapping;
  tex.generateMipmaps = true;
  tex.minFilter = THREE.LinearMipmapLinearFilter;
  tex.magFilter = THREE.LinearFilter;
  tex.anisotropy = 4;
  tex.needsUpdate = true;
  return tex;
}

function makeCanvas(w: number, h: number): [HTMLCanvasElement, CanvasRenderingContext2D] {
  const c = document.createElement('canvas');
  c.width = w;
  c.height = h;
  const ctx = c.getContext('2d');
  if (!ctx) throw new Error('2D canvas unavailable');
  return [c, ctx];
}

/** 修剪整齊的草皮：低頻斑塊 + 高頻草葉筆觸 */
export function createGrassTextures(opts: {
  size?: number;
  seed?: number;
  light: string;
  dark: string;
  dry: string;
}): SurfaceTextures {
  const size = opts.size ?? 512;
  const seed = opts.seed ?? 1;
  const light = hex(opts.light);
  const dark = hex(opts.dark);
  const dry = hex(opts.dry);
  const [canvas, ctx] = makeCanvas(size, size);
  const img = ctx.createImageData(size, size);
  const height = new Float32Array(size * size);
  const period = 8;
  for (let y = 0; y < size; y++) {
    for (let x = 0; x < size; x++) {
      const u = (x / size) * period;
      const v = (y / size) * period;
      const patch = fbm(u, v, 3, seed, period);
      const dryN = valueNoise(u * 2, v * 2, seed + 91, period * 2);
      const fine = valueNoise((x / size) * 128, (y / size) * 128, seed + 7, 128);
      let c = mix(dark, light, clamp01(patch * 1.4 - 0.2));
      c = mix(c, dry, clamp01((dryN - 0.62) * 1.6) * 0.55);
      const k = 0.86 + fine * 0.26;
      const i = (y * size + x) * 4;
      img.data[i] = c[0] * k;
      img.data[i + 1] = c[1] * k;
      img.data[i + 2] = c[2] * k;
      img.data[i + 3] = 255;
      height[y * size + x] = fine * 0.6 + patch * 0.4;
    }
  }
  ctx.putImageData(img, 0, 0);

  // 草葉筆觸（於邊界重複繪製以維持無縫）
  const rnd = mulberry32(seed * 7919);
  const blades = Math.round(size * size * 0.09);
  ctx.lineCap = 'round';
  for (let n = 0; n < blades; n++) {
    const x = rnd() * size;
    const y = rnd() * size;
    const len = 1.5 + rnd() * 3.5;
    const ang = -Math.PI / 2 + (rnd() - 0.5) * 1.6;
    const t = rnd();
    const c = t < 0.45 ? mix(dark, light, rnd()) : t < 0.9 ? mix(light, [214, 226, 170], rnd() * 0.35) : mix(dry, dark, rnd() * 0.5);
    ctx.strokeStyle = `rgba(${c[0] | 0},${c[1] | 0},${c[2] | 0},${0.35 + rnd() * 0.4})`;
    ctx.lineWidth = 0.6 + rnd() * 0.8;
    const dx = Math.cos(ang) * len;
    const dy = Math.sin(ang) * len;
    for (const ox of [0, -size, size]) {
      for (const oy of [0, -size, size]) {
        const px = x + ox;
        const py = y + oy;
        if (px < -8 || px > size + 8 || py < -8 || py > size + 8) continue;
        ctx.beginPath();
        ctx.moveTo(px, py);
        ctx.lineTo(px + dx, py + dy);
        ctx.stroke();
      }
    }
  }
  return {
    map: finishColorTexture(new THREE.CanvasTexture(canvas)),
    normalMap: normalFromHeight(height, size, 2.2),
  };
}

/** 交丁鋪設的石材地磚 */
export function createPavingTextures(size = 512, seed = 3): SurfaceTextures {
  const [canvas, ctx] = makeCanvas(size, size);
  const img = ctx.createImageData(size, size);
  const height = new Float32Array(size * size);
  const rows = 8;
  const cols = 4;
  const rowH = size / rows;
  const colW = size / cols;
  const grout = 2.2;
  const base: RGB[] = [hex('#b9ae9c'), hex('#a89c88'), hex('#c4baa8'), hex('#9f9482'), hex('#b3a690')];
  for (let y = 0; y < size; y++) {
    const row = Math.floor(y / rowH);
    const fy = y - row * rowH;
    for (let x = 0; x < size; x++) {
      const shift = row % 2 === 0 ? 0 : colW / 2;
      const xx = (x + shift) % size;
      const col = Math.floor(xx / colW);
      const fx = xx - col * colW;
      const edge = Math.min(fx, colW - fx, fy, rowH - fy);
      const stoneId = row * 31 + col * 7;
      const sr = mulberry32(stoneId + seed * 1000);
      const bc = base[Math.floor(sr() * base.length)];
      const n = valueNoise((x / size) * 64, (y / size) * 64, seed, 64);
      const n2 = valueNoise((x / size) * 9, (y / size) * 9, seed + 5, 9);
      const i = (y * size + x) * 4;
      let k = 0.9 + n * 0.14 + (n2 - 0.5) * 0.1;
      let h = 0.8 + n * 0.2;
      if (edge < grout) {
        k = 0.55;
        h = 0.0;
      } else if (edge < grout + 2) {
        k *= 0.92;
        h = 0.5 + (edge - grout) * 0.15;
      }
      img.data[i] = bc[0] * k;
      img.data[i + 1] = bc[1] * k;
      img.data[i + 2] = bc[2] * k;
      img.data[i + 3] = 255;
      height[y * size + x] = h;
    }
  }
  ctx.putImageData(img, 0, 0);
  return {
    map: finishColorTexture(new THREE.CanvasTexture(canvas)),
    normalMap: normalFromHeight(height, size, 1.6),
  };
}

/** 柏油路面 */
export function createAsphaltTexture(size = 256, seed = 11): THREE.Texture {
  const [canvas, ctx] = makeCanvas(size, size);
  const img = ctx.createImageData(size, size);
  const rnd = mulberry32(seed);
  for (let y = 0; y < size; y++) {
    for (let x = 0; x < size; x++) {
      const n = fbm((x / size) * 8, (y / size) * 8, 3, seed, 8);
      const speck = rnd();
      let v = 68 + n * 22;
      if (speck > 0.97) v += 30;
      else if (speck < 0.03) v -= 18;
      const i = (y * size + x) * 4;
      img.data[i] = v;
      img.data[i + 1] = v * 0.99;
      img.data[i + 2] = v * 0.97;
      img.data[i + 3] = 255;
    }
  }
  ctx.putImageData(img, 0, 0);
  return finishColorTexture(new THREE.CanvasTexture(canvas));
}

/** 沙盤底座木紋（水平紋理） */
export function createWoodTexture(seed = 21): THREE.Texture {
  const w = 512;
  const h = 128;
  const [canvas, ctx] = makeCanvas(w, h);
  const img = ctx.createImageData(w, h);
  const a = hex('#5a3b24');
  const b = hex('#7a5235');
  for (let y = 0; y < h; y++) {
    for (let x = 0; x < w; x++) {
      const warp = fbm((x / w) * 4, (y / h) * 2, 3, seed, 4) * 6;
      const g = Math.sin((y / h) * 40 + warp) * 0.5 + 0.5;
      const fine = valueNoise((x / w) * 256, (y / h) * 16, seed + 3, 256);
      const c = mix(a, b, g * 0.7 + fine * 0.3);
      const i = (y * w + x) * 4;
      img.data[i] = c[0];
      img.data[i + 1] = c[1];
      img.data[i + 2] = c[2];
      img.data[i + 3] = 255;
    }
  }
  ctx.putImageData(img, 0, 0);
  return finishColorTexture(new THREE.CanvasTexture(canvas));
}

/** 地形剖面（草根層＋土層＋碎石） */
export function createSoilTexture(seed = 31): THREE.Texture {
  const w = 512;
  const h = 64;
  const [canvas, ctx] = makeCanvas(w, h);
  const img = ctx.createImageData(w, h);
  const turf = hex('#4d5a2e');
  const top = hex('#5b4330');
  const deep = hex('#7a5f45');
  for (let y = 0; y < h; y++) {
    for (let x = 0; x < w; x++) {
      const n = fbm((x / w) * 16, (y / h) * 2, 3, seed, 16);
      const t = y / h;
      const turfEdge = 0.14 + n * 0.08;
      let c = t < turfEdge ? turf : mix(top, deep, clamp01((t - 0.2) * 1.3 + (n - 0.5) * 0.4));
      const pebble = valueNoise((x / w) * 128, (y / h) * 16, seed + 9, 128);
      if (t > turfEdge && pebble > 0.82) c = mix(c, hex('#a39784'), (pebble - 0.82) * 4);
      const k = 0.9 + valueNoise((x / w) * 256, (y / h) * 32, seed + 2, 256) * 0.2;
      const i = (y * w + x) * 4;
      img.data[i] = c[0] * k;
      img.data[i + 1] = c[1] * k;
      img.data[i + 2] = c[2] * k;
      img.data[i + 3] = 255;
    }
  }
  ctx.putImageData(img, 0, 0);
  return finishColorTexture(new THREE.CanvasTexture(canvas));
}

/** 文字招牌貼圖（使用系統字型，不需外部字型檔） */
export function createSignTexture(opts: {
  width: number;
  height: number;
  lines: { text: string; size: number; weight?: string; spacing?: number }[];
  bg: string;
  fg: string;
  border?: string;
}): THREE.Texture {
  const [canvas, ctx] = makeCanvas(opts.width, opts.height);
  ctx.fillStyle = opts.bg;
  ctx.fillRect(0, 0, opts.width, opts.height);
  if (opts.border) {
    ctx.strokeStyle = opts.border;
    ctx.lineWidth = opts.height * 0.05;
    const p = opts.height * 0.09;
    ctx.strokeRect(p, p, opts.width - p * 2, opts.height - p * 2);
  }
  ctx.fillStyle = opts.fg;
  ctx.textAlign = 'center';
  ctx.textBaseline = 'middle';
  const total = opts.lines.reduce((s, l) => s + l.size * 1.15, 0);
  let y = opts.height / 2 - total / 2;
  for (const line of opts.lines) {
    ctx.font = `${line.weight ?? '600'} ${line.size}px Georgia, 'Times New Roman', serif`;
    if ('letterSpacing' in ctx && line.spacing) {
      (ctx as CanvasRenderingContext2D & { letterSpacing: string }).letterSpacing = `${line.spacing}px`;
    }
    y += (line.size * 1.15) / 2;
    ctx.fillText(line.text, opts.width / 2, y);
    y += (line.size * 1.15) / 2;
  }
  return finishColorTexture(new THREE.CanvasTexture(canvas), false);
}

/** 帆布條紋（沿 U 方向重複，用於遮雨棚與旋轉木馬頂棚） */
export function createStripeTexture(a: string, b: string, stripes = 2): THREE.Texture {
  const w = 128;
  const h = 32;
  const [canvas, ctx] = makeCanvas(w, h);
  const ca = hex(a);
  const cb = hex(b);
  const img = ctx.createImageData(w, h);
  for (let y = 0; y < h; y++) {
    for (let x = 0; x < w; x++) {
      const band = Math.floor((x / w) * stripes) % 2;
      const c = band ? cb : ca;
      // 布料細紋
      const k = 0.94 + valueNoise((x / w) * 64, (y / h) * 16, 77, 64) * 0.1;
      const i = (y * w + x) * 4;
      img.data[i] = c[0] * k;
      img.data[i + 1] = c[1] * k;
      img.data[i + 2] = c[2] * k;
      img.data[i + 3] = 255;
    }
  }
  ctx.putImageData(img, 0, 0);
  return finishColorTexture(new THREE.CanvasTexture(canvas));
}
