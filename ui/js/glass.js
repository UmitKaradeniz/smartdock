// Wallpaper-aware glass: the dock "sees" the desktop wallpaper behind it and bends it
// at the bezel with an SVG displacement map (real refraction, not a CSS blur).
import { SD, invoke, listen, cfg } from './core.js';

const BLEED = 24;
let wall = { url: '', w: 0, h: 0 };
let lastKey = '';
/** The desktop wallpaper as a loadable URL, '' when there is none (yet). */
export const wallpaperUrl = () => wall.url;

async function loadWall() {
  const info = await invoke('wallpaper_info');
  if (!info.path) return (wall = { url: '', w: 0, h: 0 });
  const url = `${SD}/wall?t=${encodeURIComponent(info.stamp)}`;
  await new Promise((res) => {
    const im = new Image();
    im.onload = () => { wall = { url, w: im.naturalWidth, h: im.naturalHeight }; res(); };
    im.onerror = () => res();
    im.src = url;
  });
}

function sdf(x, y, cx, cy, hx, hy, r) {
  const qx = Math.abs(x - cx) - (hx - r), qy = Math.abs(y - cy) - (hy - r);
  return Math.hypot(Math.max(qx, 0), Math.max(qy, 0)) + Math.min(Math.max(qx, qy), 0) - r;
}

const MAP_CACHE = new Map();
function dispMap(W, H, r, bezel) {
  // 0.5x resolution + 4-way quadrant symmetry + LRU cache (~16x faster, identical visual output after feGaussianBlur)
  const sw = Math.max(4, Math.round(W * 0.5)), sh = Math.max(4, Math.round(H * 0.5));
  const sr = r * 0.5, sb = bezel * 0.5, sBleed = BLEED * 0.5;
  const ck = `${sw}x${sh}r${sr.toFixed(1)}b${sb.toFixed(1)}`;
  const hit = MAP_CACHE.get(ck);
  if (hit) return hit;
  const c = document.createElement('canvas');
  c.width = sw; c.height = sh;
  const g = c.getContext('2d');
  const img = g.createImageData(sw, sh);
  const data = img.data;
  const cx = sw / 2, cy = sh / 2, hx = sw / 2 - sBleed, hy = sh / 2 - sBleed;
  const halfY = Math.ceil(sh / 2), halfX = Math.ceil(sw / 2);
  for (let y = 0; y < halfY; y++) {
    const my = sh - 1 - y;
    for (let x = 0; x < halfX; x++) {
      const mx = sw - 1 - x;
      const d = sdf(x, y, cx, cy, hx, hy, sr);
      let dx = 0, dy = 0;
      if (d < 0 && d > -sb) {
        const nx = sdf(x + 1, y, cx, cy, hx, hy, sr) - sdf(x - 1, y, cx, cy, hx, hy, sr);
        const ny = sdf(x, y + 1, cx, cy, hx, hy, sr) - sdf(x, y - 1, cx, cy, hx, hy, sr);
        const l = Math.hypot(nx, ny) || 1;
        const t = 1 + d / sb;
        const m = t * t * t * 127;
        dx = -(nx / l) * m;
        dy = -(ny / l) * m;
      }
      const setPx = (px, py, rx, gy) => {
        const i = (py * sw + px) * 4;
        data[i] = 128 + rx; data[i + 1] = 128 + gy; data[i + 2] = 128; data[i + 3] = 255;
      };
      setPx(x, y, dx, dy);
      if (mx !== x) setPx(mx, y, -dx, dy);
      if (my !== y) setPx(x, my, dx, -dy);
      if (mx !== x && my !== y) setPx(mx, my, -dx, -dy);
    }
  }
  g.putImageData(img, 0, 0);
  const url = c.toDataURL();
  if (MAP_CACHE.size >= 16) MAP_CACHE.delete(MAP_CACHE.keys().next().value);
  MAP_CACHE.set(ck, url);
  return url;
}

let lastLiveAt = 0, liveTimer = 0, liveSeq = 0;

function dockRect(dock) {
  const b = dock.getBoundingClientRect();
  const [tx = 0, ty = 0] = getComputedStyle(dock).translate.split(' ').map((v) => parseFloat(v) || 0);
  const z = +dock.style.zoom || 1;
  return { left: b.left - tx * z, top: b.top - ty * z, width: b.width, height: b.height };
}

/** Captures the live screen region behind `dock` (throttled) when `cfg.liveGlass` is active. */
export function refreshBackdrop(dock) {
  if (!dock || !cfg.liveGlass || cfg.theme === 'black' || cfg.theme === 'white') return;
  const now = performance.now();
  const wait = 350 - (now - lastLiveAt);
  if (wait > 0) {
    if (!liveTimer) liveTimer = setTimeout(() => { liveTimer = 0; refreshBackdrop(dock); }, wait);
    return;
  }
  lastLiveAt = now;
  const layer = dock.querySelector('.glass-img');
  if (!layer) return;
  const r = dockRect(dock);
  if (r.width <= 0 || r.height <= 0) return;
  const SW = screen.width, SH = screen.height;
  const winX = Number.isFinite(window.screenX) ? window.screenX : (SW - innerWidth) / 2;
  const winY = Number.isFinite(window.screenY) ? window.screenY : (cfg.position === 'top' ? 0 : SH - innerHeight);
  const dpr = window.devicePixelRatio || 1;
  const bleed = BLEED * (+dock.style.zoom || 1);
  const px = Math.round((winX + r.left - bleed) * dpr);
  const py = Math.round((winY + r.top - bleed) * dpr);
  const pw = Math.round((r.width + bleed * 2) * dpr);
  const ph = Math.round((r.height + bleed * 2) * dpr);
  const url = `${SD}/backdrop?x=${px}&y=${py}&w=${pw}&h=${ph}&t=${Date.now()}`;
  const seq = ++liveSeq;
  const im = new Image();
  im.onload = () => {
    if (seq !== liveSeq || !cfg.liveGlass || !layer.isConnected) return;
    layer.style.backgroundImage = `url("${url}")`;
    layer.style.backgroundSize = '100% 100%';
    layer.style.backgroundPosition = '0 0';
  };
  im.src = url;
}

/** Aligns the wallpaper layer of `dock` with the real desktop and rebuilds the lens when its size changes. */
export function updateGlass(dock) {
  const layer = dock.querySelector('.glass-img');
  if (!layer) return;
  const useWall = cfg.theme !== 'black' && cfg.theme !== 'white' && (cfg.liveGlass || wall.url);
  layer.style.display = useWall ? '' : 'none';
  if (!useWall) return;
  const r = dockRect(dock);
  // a dock shrunk to fit the screen is zoomed: r is in screen px, the layer's styles are not
  const z = +dock.style.zoom || 1;
  if (cfg.liveGlass) {
    refreshBackdrop(dock);
  } else {
    const SW = screen.width, SH = screen.height;
    const winX = Number.isFinite(window.screenX) ? window.screenX : (SW - innerWidth) / 2;
    const winY = Number.isFinite(window.screenY) ? window.screenY : (cfg.position === 'top' ? 0 : SH - innerHeight);
    const s = Math.max(SW / wall.w, SH / wall.h);
    const dw = wall.w * s, dh = wall.h * s;
    const ox = (SW - dw) / 2 - (winX + r.left - BLEED * z);
    const oy = (SH - dh) / 2 - (winY + r.top - BLEED * z);
    layer.style.backgroundImage = `url("${wall.url}")`;
    layer.style.backgroundSize = `${dw / z}px ${dh / z}px`;
    layer.style.backgroundPosition = `${ox / z}px ${oy / z}px`;
  }

  const W = Math.round(r.width / z) + BLEED * 2, H = Math.round(r.height / z) + BLEED * 2;
  const rad = parseFloat(getComputedStyle(dock).borderTopLeftRadius) || 0;
  const key = `${W}x${H}r${rad}${cfg.theme}`;
  clearTimeout(lensT);
  if (key === lastKey) return;
  lensT = setTimeout(() => buildLens(key, W, H, rad), 140);
}

let lensT = 0;
function buildLens(key, W, H, rad) {
  lastKey = key;
  const bezel = Math.min(18, H / 2 - BLEED);
  const map = dispMap(W, H, Math.min(rad, H / 2 - BLEED), bezel);
  const f = document.getElementById('lens');
  f.setAttribute('width', W); f.setAttribute('height', H);
  const fi = f.querySelector('feImage');
  fi.setAttribute('href', map); fi.setAttribute('width', W); fi.setAttribute('height', H);
  f.querySelector('feDisplacementMap').setAttribute('scale', cfg.theme === 'glass' ? 46 : cfg.theme === 'ios' ? 22 : 34);
  f.querySelector('feGaussianBlur').setAttribute('stdDeviation', cfg.theme === 'glass' ? 1.2 : cfg.theme === 'ios' ? 14 : 7);
}

export async function initGlass(getDock) {
  await loadWall();
  listen('wallpaper', async () => { await loadWall(); lastKey = ''; updateGlass(getDock()); });
}
