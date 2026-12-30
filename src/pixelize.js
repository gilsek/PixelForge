// Faithful JS port of SwordForge dot_pipeline.py + master_palette_128.json + ffbe_dot.py.
// Pure ES module, zero external dependencies, browser and Node v24 compatible.
export const MASTER_PALETTE_128 = Object.freeze("#121622,#1E2633,#2C394A,#3D4E63,#50647B,#657A92,#7E93A8,#9AA9B8,#B6BFC2,#D0CFC2,#E4E0CF,#F2EFE3,#05050A,#0C0D17,#121524,#1A1D30,#21273C,#293148,#313B53,#39465E,#425169,#4B5D73,#54687E,#5E7487,#32200B,#523713,#6F4E1D,#8C6629,#A77F35,#BE9745,#C5A966,#CDBA86,#D6CAA4,#E1DAC1,#260309,#41060D,#5B0B0D,#741410,#8C2416,#A3361D,#B94C25,#CE642E,#D28149,#D59B64,#D9B17E,#DEC498,#E3D4B0,#EAE2C8,#08102B,#0F1F48,#183164,#22477E,#2D5E96,#3A76AD,#4F8FBD,#6DA4C3,#8BB7CA,#A6C8D2,#C0D7DC,#D9E6E8,#082618,#0F4226,#185C33,#22763D,#2D8E46,#39A64E,#47BB55,#64C16A,#80C880,#9ED09B,#BADAB5,#D2E4CD,#190821,#2A113C,#381A56,#44256F,#4D3087,#553D9E,#5C4BB4,#6E68BB,#8385C3,#9EA3CC,#B7BDD7,#CFD5E2,#6E5B35,#846D44,#998054,#A8906A,#B2A084,#BEB19D,#CBC2B5,#D9D3CC,#E8E5E2,#F8F7F7,#201109,#382011,#4F301B,#654125,#7A5330,#8F653C,#A27748,#B1895A,#B89B73,#C1AB8B,#FFF6B8,#FFE26A,#F2C037,#D69420,#A86318,#6E3912,#FF8A80,#E84545,#C22731,#8C1826,#520E1D,#D54481,#D9A6BB,#1F83AD,#339ECC,#66ADCC,#121317,#2D3038,#484D58,#646A78,#838895,#A4A7B0,#C4C6CB,#E4E5E7".split(",").map((s) => s.toUpperCase()));

const clamp = (v, lo, hi) => Math.max(lo, Math.min(hi, v));
const hexToRgb = (hex) => [parseInt(hex.slice(1, 3), 16), parseInt(hex.slice(3, 5), 16), parseInt(hex.slice(5, 7), 16)];
const rgbToHex = (r, g, b) => `#${[r, g, b].map((c) => clamp(Math.round(c), 0, 255).toString(16).padStart(2, "0")).join("")}`.toUpperCase();
export const _internal = { hexToRgb, rgbToHex };

if (MASTER_PALETTE_128.length !== 128 || new Set(MASTER_PALETTE_128).size !== 128) {
  throw new Error("MASTER_PALETTE_128 must contain exactly 128 unique colors");
}

// ---- CIELAB D65 (port of dot_pipeline._rgb_to_lab) ----
function rgbToLab(r, g, b) {
  const pivot = (c) => { c /= 255; return c <= 0.04045 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4; };
  const R = pivot(r), G = pivot(g), B = pivot(b);
  const x = (R * 0.4124 + G * 0.3576 + B * 0.1805) / 0.95047;
  const y = (R * 0.2126 + G * 0.7152 + B * 0.0722) / 1.0;
  const z = (R * 0.0193 + G * 0.1192 + B * 0.9505) / 1.08883;
  const f = (t) => (t > 0.008856 ? Math.cbrt(t) : 7.787 * t + 16 / 116);
  const fx = f(x), fy = f(y), fz = f(z);
  return [116 * fy - 16, 500 * (fx - fy), 200 * (fy - fz)];
}
const labDist2 = (a, b) => (a[0] - b[0]) ** 2 + (a[1] - b[1]) ** 2 + (a[2] - b[2]) ** 2;
const labCache = new Map();
function labOf(r, g, b) {
  const k = (r << 16) | (g << 8) | b;
  let v = labCache.get(k);
  if (!v) { v = rgbToLab(r, g, b); labCache.set(k, v); }
  return v;
}

const PAL_RGB = MASTER_PALETTE_128.map(hexToRgb);
const PAL_LAB = PAL_RGB.map(([r, g, b]) => rgbToLab(r, g, b));
const PAL_DARK = PAL_LAB.map((l, i) => (l[0] <= 55 ? i : -1)).filter((i) => i >= 0);
const nearestCache = new Map();
function nearestMaster(r, g, b, darkOnly = false) {
  const key = `${r},${g},${b},${darkOnly ? 1 : 0}`;
  let v = nearestCache.get(key);
  if (v) return v;
  const lab = labOf(r, g, b);
  const idxs = darkOnly ? PAL_DARK : PAL_LAB.keys();
  let best = -1, bd = Infinity;
  for (const i of idxs) { const d = labDist2(lab, PAL_LAB[i]); if (d < bd) { bd = d; best = i; } }
  v = PAL_RGB[best];
  nearestCache.set(key, v);
  return v;
}

// ---- Native-dot detection ----
export function detectNeedsPixelize(rgba, w, h) {
  const uniq = new Set();
  let semi = 0;
  const total = w * h;
  for (let i = 0; i < total; i++) {
    const a = rgba[i * 4 + 3];
    if (a === 255) uniq.add((rgba[i * 4] << 16) | (rgba[i * 4 + 1] << 8) | rgba[i * 4 + 2]);
    else if (a > 0) semi++;
  }
  const semiTransparentRatio = total ? semi / total : 0;
  const isNativeDot = Math.max(w, h) <= 256 && uniq.size <= 64 && semiTransparentRatio < 0.02;
  return { needsPixelize: !isNativeDot, width: w, height: h, uniqueColors: uniq.size, semiTransparentRatio };
}

// ---- Background removal ----
const isBgLike = (r, g, b, corners) => {
  for (const [cr, cg, cb] of corners) if (Math.abs(r - cr) <= 40 && Math.abs(g - cg) <= 40 && Math.abs(b - cb) <= 40) return true;
  return Math.min(r, g, b) > 225 && Math.max(r, g, b) - Math.min(r, g, b) < 28;
};

function removeBackgroundAuto(src, w, h) {
  const out = new Uint8ClampedArray(src);
  const corners = [[0, 0], [w - 1, 0], [0, h - 1], [w - 1, h - 1]].map(([x, y]) => {
    const i = (y * w + x) * 4; return src[i + 3] < 128 ? null : [src[i], src[i + 1], src[i + 2]];
  }).filter(Boolean);
  const bg = new Uint8Array(w * h);
  const q = [];
  for (const [x, y] of [[0, 0], [w - 1, 0], [0, h - 1], [w - 1, h - 1]]) { if (!bg[y * w + x]) { bg[y * w + x] = 1; q.push(y * w + x); } }
  let head = 0;
  while (head < q.length) {
    const p = q[head++], x = p % w, y = (p / w) | 0;
    for (const [nx, ny] of [[x - 1, y], [x + 1, y], [x, y - 1], [x, y + 1]]) {
      if (nx < 0 || ny < 0 || nx >= w || ny >= h) continue;
      const n = ny * w + nx;
      if (bg[n]) continue;
      const i = n * 4;
      if (src[i + 3] < 128 || isBgLike(src[i], src[i + 1], src[i + 2], corners)) { bg[n] = 1; q.push(n); }
    }
  }
  for (let i = 0; i < w * h; i++) if (bg[i]) out[i * 4 + 3] = 0;
  stripWhiteFringe(out, w, h, 2);
  return out;
}

function stripWhiteFringe(data, w, h, passes = 2) {
  for (let pass = 0; pass < passes; pass++) {
    const changed = [];
    for (let y = 0; y < h; y++) for (let x = 0; x < w; x++) {
      const i = y * w + x, o = i * 4;
      const r = data[o], g = data[o + 1], b = data[o + 2], a = data[o + 3];
      if (a === 0 || Math.min(r, g, b) <= 230 || Math.max(r, g, b) - Math.min(r, g, b) >= 28) continue;
      const edge = x === 0 || y === 0 || x === w - 1 || y === h - 1
        || data[(i - 1) * 4 + 3] === 0 || data[(i + 1) * 4 + 3] === 0
        || data[(i - w) * 4 + 3] === 0 || data[(i + w) * 4 + 3] === 0;
      if (edge) changed.push(i);
    }
    if (!changed.length) break;
    for (const i of changed) data[i * 4 + 3] = 0;
  }
}

// Port of ffbe_dot.key_magenta: core/fringe + 3x dilation + 3px band magenta-cast removal
function removeMagenta(src, w, h) {
  const out = new Uint8ClampedArray(src);
  const n = w * h;
  const core = new Uint8Array(n), fringe = new Uint8Array(n), bg = new Uint8Array(n);
  for (let i = 0; i < n; i++) {
    const o = i * 4, r = src[o], g = src[o + 1], b = src[o + 2];
    const mag = Math.min(r, b) - g;
    if (mag > 90 && r > 140 && b > 140) core[i] = 1;
    if (mag > 35 && r > 100 && b > 100) fringe[i] = 1;
  }
  bg.set(core);
  for (let iter = 0; iter < 3; iter++) {
    const grow = [];
    for (let y = 0; y < h; y++) for (let x = 0; x < w; x++) {
      const i = y * w + x;
      if (bg[i] || !fringe[i]) continue;
      let near = false;
      for (let dy = -1; dy <= 1 && !near; dy++) for (let dx = -1; dx <= 1; dx++) {
        const nx = x + dx, ny = y + dy;
        if (nx >= 0 && ny >= 0 && nx < w && ny < h && bg[ny * w + nx]) { near = true; break; }
      }
      if (near) grow.push(i);
    }
    if (!grow.length) break;
    for (const i of grow) bg[i] = 1;
  }
  // Distance <= 3 band (multi-source BFS from bg, Manhattan distance)
  const dist = new Int32Array(n).fill(-1);
  const q = [];
  for (let i = 0; i < n; i++) if (bg[i]) { dist[i] = 0; q.push(i); }
  let head = 0;
  while (head < q.length) {
    const p = q[head++], x = p % w, y = (p / w) | 0, d = dist[p];
    if (d >= 3) continue;
    for (const [nx, ny] of [[x - 1, y], [x + 1, y], [x, y - 1], [x, y + 1]]) {
      if (nx < 0 || ny < 0 || nx >= w || ny >= h) continue;
      const m = ny * w + nx;
      if (dist[m] === -1) { dist[m] = d + 1; q.push(m); }
    }
  }
  for (let i = 0; i < n; i++) {
    const o = i * 4;
    if (bg[i]) { out[o + 3] = 0; continue; }
    if (dist[i] >= 0 && dist[i] <= 3) {
      const cast = Math.max(0, Math.min(src[o], src[o + 2]) - src[o + 1]);
      out[o] = clamp(src[o] - cast, 0, 255);
      out[o + 2] = clamp(src[o + 2] - cast, 0, 255);
    }
  }
  return out;
}

// ---- Sharpness (3x3 unsharp mask) ----
function sharpen(data, w, h, sharpness) {
  if (!sharpness || sharpness === 1) return;
  const src = new Uint8ClampedArray(data);
  for (let y = 0; y < h; y++) for (let x = 0; x < w; x++) {
    const o = (y * w + x) * 4;
    for (let c = 0; c < 3; c++) {
      let sum = 0;
      for (let dy = -1; dy <= 1; dy++) for (let dx = -1; dx <= 1; dx++) {
        const nx = clamp(x + dx, 0, w - 1), ny = clamp(y + dy, 0, h - 1);
        sum += src[(ny * w + nx) * 4 + c];
      }
      const blur = sum / 9;
      data[o + c] = clamp(src[o + c] + (sharpness - 1) * (src[o + c] - blur), 0, 255);
    }
  }
}

// ---- Premultiplied BOX area-average downsampling ----
function resizePremultiplied(src, sw, sh, dw, dh) {
  const out = new Uint8ClampedArray(dw * dh * 4);
  const sx = sw / dw, sy = sh / dh;
  for (let dy = 0; dy < dh; dy++) for (let dx = 0; dx < dw; dx++) {
    const x0 = dx * sx, x1 = (dx + 1) * sx, y0 = dy * sy, y1 = (dy + 1) * sy;
    let pr = 0, pg = 0, pb = 0, pa = 0, wsum = 0;
    for (let yy = Math.floor(y0); yy < Math.ceil(y1); yy++) for (let xx = Math.floor(x0); xx < Math.ceil(x1); xx++) {
      if (xx < 0 || yy < 0 || xx >= sw || yy >= sh) continue;
      const ox = Math.min(x1, xx + 1) - Math.max(x0, xx);
      const oy = Math.min(y1, yy + 1) - Math.max(y0, yy);
      if (ox <= 0 || oy <= 0) continue;
      const wt = ox * oy, o = (yy * sw + xx) * 4, a = src[o + 3] / 255;
      pr += src[o] * a * wt; pg += src[o + 1] * a * wt; pb += src[o + 2] * a * wt; pa += src[o + 3] * wt; wsum += wt;
    }
    const o = (dy * dw + dx) * 4;
    const alphaMean = wsum ? pa / wsum : 0;
    const aN = alphaMean / 255;
    if (aN > 0 && wsum) {
      out[o] = clamp(pr / wsum / aN, 0, 255); out[o + 1] = clamp(pg / wsum / aN, 0, 255); out[o + 2] = clamp(pb / wsum / aN, 0, 255);
    }
    out[o + 3] = clamp(alphaMean, 0, 255);
  }
  return out;
}

// HLS darken (port of colorsys.rgb_to_hls / hls_to_rgb)
function rgbToHls(r, g, b) {
  r /= 255; g /= 255; b /= 255;
  const mx = Math.max(r, g, b), mn = Math.min(r, g, b), d = mx - mn;
  let hue = 0;
  if (d > 0) {
    if (mx === r) hue = (((g - b) / d) % 6 + 6) % 6;
    else if (mx === g) hue = (b - r) / d + 2;
    else hue = (r - g) / d + 4;
    hue /= 6;
  }
  const l = (mx + mn) / 2;
  const s = d === 0 ? 0 : (l <= 0.5 ? d / (mx + mn) : d / (2 - mx - mn));
  return [hue, l, s];
}
function hlsToRgb(h, l, s) {
  if (s === 0) return [l * 255, l * 255, l * 255];
  const m2 = l <= 0.5 ? l * (1 + s) : l + s - l * s;
  const m1 = 2 * l - m2;
  const hue2rgb = (m, n) => { n = ((n % 1) + 1) % 1; if (n < 1 / 6) return m + (m2 - m1) * n * 6; if (n < 1 / 2) return m2; if (n < 2 / 3) return m1 + (m2 - m1) * (2 / 3 - n) * 6; return m1; };
  return [hue2rgb(m1, h + 1 / 3) * 255, hue2rgb(m1, h) * 255, hue2rgb(m1, h - 1 / 3) * 255];
}
function darkenRgb(r, g, b, factor = 0.28, minL = 0.04) {
  const [h, l, s] = rgbToHls(r, g, b);
  const nl = Math.max(l * factor, minL);
  return hlsToRgb(h, nl, s).map((v) => Math.round(clamp(v, 0, 255)));
}

// ---- adaptive Lab k-means++ ----
function mulberry(seed) { return () => { seed |= 0; seed = (seed + 0x6D2B79F5) | 0; let t = Math.imul(seed ^ (seed >>> 15), 1 | seed); t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t; return ((t ^ (t >>> 14)) >>> 0) / 4294967296; }; }
function adaptiveCenters(data, w, h, k) {
  const pts = [];
  const uniq = new Map();
  for (let i = 0; i < w * h; i++) {
    const o = i * 4; if (data[o + 3] !== 255) continue;
    const key = (data[o] << 16) | (data[o + 1] << 8) | data[o + 2];
    uniq.set(key, (uniq.get(key) || 0) + 1);
  }
  if (!uniq.size) return [];
  const entries = [...uniq.entries()];
  if (entries.length <= k) return entries.map(([key]) => [(key >> 16) & 255, (key >> 8) & 255, key & 255]);
  // Frequency-weighted sample pool
  const pool = [];
  for (const [key, cnt] of entries) { const rep = Math.max(1, Math.min(20, cnt)); for (let t = 0; t < rep; t++) pool.push(key); }
  const rand = mulberry(1234567);
  const labsPool = pool.map((key) => labOf((key >> 16) & 255, (key >> 8) & 255, key & 255));
  const centers = [labsPool[(rand() * labsPool.length) | 0].slice()];
  while (centers.length < k) {
    let total = 0; const dists = new Float64Array(labsPool.length);
    for (let i = 0; i < labsPool.length; i++) {
      let bd = Infinity;
      for (const c of centers) bd = Math.min(bd, labDist2(labsPool[i], c));
      dists[i] = bd; total += bd;
    }
    if (!total) break;
    let pick = rand() * total, idx = 0;
    while (idx < dists.length - 1 && pick > dists[idx]) { pick -= dists[idx]; idx++; }
    centers.push(labsPool[idx].slice());
  }
  // Center selection (k-means++ sampling)
  let assign = new Int32Array(labsPool.length);
  for (let iter = 0; iter < 25; iter++) {
    const sums = centers.map(() => [0, 0, 0, 0]);
    for (let i = 0; i < labsPool.length; i++) {
      let bi = 0, bd = Infinity;
      centers.forEach((c, ci) => { const d = labDist2(labsPool[i], c); if (d < bd) { bd = d; bi = ci; } });
      assign[i] = bi;
      const s = sums[bi]; s[0] += labsPool[i][0]; s[1] += labsPool[i][1]; s[2] += labsPool[i][2]; s[3]++;
    }
    let moved = false;
    centers.forEach((c, ci) => { const s = sums[ci]; if (s[3]) { const nl = [s[0] / s[3], s[1] / s[3], s[2] / s[3]]; if (labDist2(c, nl) > 1e-6) moved = true; centers[ci] = nl; } });
    if (!moved) break;
  }
  // Per-center actual RGB mean (pool key average)
  const rgbSums = centers.map(() => [0, 0, 0, 0]);
  for (let i = 0; i < labsPool.length; i++) {
    const key = pool[i], s = rgbSums[assign[i]];
    s[0] += (key >> 16) & 255; s[1] += (key >> 8) & 255; s[2] += key & 255; s[3]++;
  }
  return rgbSums.filter((s) => s[3]).map((s) => [Math.round(s[0] / s[3]), Math.round(s[1] / s[3]), Math.round(s[2] / s[3])]);
}

export function pixelizeArtwork(rgba, w, h, options = {}) {
  const t0 = (typeof performance !== "undefined" ? performance.now() : Date.now());
  const bgMode = options.bgMode ?? "auto";
  const targetHeight = clamp(Math.round(options.targetHeight ?? 128), 48, 192);
  const sharpness = options.sharpness ?? 1.5;
  const paletteMode = options.paletteMode ?? "master128";
  const maxColors = clamp(Math.round(options.maxColors ?? 44), 8, 48);
  const selOut = options.selOut ?? true;
  const fitCanvas = options.fitCanvas128x192 ?? false;

  let work;
  if (bgMode === "magenta") work = removeMagenta(rgba, w, h);
  else if (bgMode === "none") work = new Uint8ClampedArray(rgba);
  else work = removeBackgroundAuto(rgba, w, h);

  // Tight alpha bounding-box crop
  let minX = w, minY = h, maxX = -1, maxY = -1;
  for (let y = 0; y < h; y++) for (let x = 0; x < w; x++) {
    if (work[(y * w + x) * 4 + 3] > 0) { if (x < minX) minX = x; if (x > maxX) maxX = x; if (y < minY) minY = y; if (y > maxY) maxY = y; }
  }
  if (maxX < 0) throw new Error("No opaque pixels remain after background removal.");
  const cw = maxX - minX + 1, ch = maxY - minY + 1;
  let crop = new Uint8ClampedArray(cw * ch * 4);
  for (let y = 0; y < ch; y++) crop.set(work.subarray(((minY + y) * w + minX) * 4, ((minY + y) * w + minX + cw) * 4), y * cw * 4);

  sharpen(crop, cw, ch, sharpness);

  let dw, dh, canvasW, canvasH, ox = 0, oy = 0;
  const HEIGHT_RATIO = 0.86, WIDTH_RATIO = 0.82, BOTTOM_RATIO = 0.93;
  if (fitCanvas) {
    canvasW = 128; canvasH = 192;
    const scale = Math.min((HEIGHT_RATIO * canvasH) / ch, (WIDTH_RATIO * canvasW) / cw);
    dw = Math.max(1, Math.round(cw * scale)); dh = Math.max(1, Math.round(ch * scale));
    ox = (canvasW - dw) >> 1;
    oy = clamp(Math.round(BOTTOM_RATIO * canvasH) - dh, 0, canvasH - dh);
  } else {
    const scale = targetHeight / Math.max(cw, ch);
    dw = Math.max(1, Math.round(cw * scale)); dh = Math.max(1, Math.round(ch * scale));
    canvasW = dw; canvasH = dh;
  }
  const resized = resizePremultiplied(crop, cw, ch, dw, dh);
  let out = new Uint8ClampedArray(canvasW * canvasH * 4);
  for (let y = 0; y < dh; y++) for (let x = 0; x < dw; x++) {
    const so = (y * dw + x) * 4, doo = ((oy + y) * canvasW + (ox + x)) * 4;
    const a = resized[so + 3] >= 128 ? 255 : 0;
    if (a) { out[doo] = resized[so]; out[doo + 1] = resized[so + 1]; out[doo + 2] = resized[so + 2]; out[doo + 3] = 255; }
  }

  // Palette snap
  if (paletteMode === "adaptive") {
    const centers = adaptiveCenters(out, canvasW, canvasH, maxColors);
    const cLabs = centers.map(([r, g, b]) => labOf(r, g, b));
    for (let i = 0; i < canvasW * canvasH; i++) {
      const o = i * 4; if (out[o + 3] !== 255) continue;
      const lab = labOf(out[o], out[o + 1], out[o + 2]);
      let bi = 0, bd = Infinity;
      cLabs.forEach((cl, ci) => { const d = labDist2(lab, cl); if (d < bd) { bd = d; bi = ci; } });
      const [r, g, b] = centers[bi]; out[o] = r; out[o + 1] = g; out[o + 2] = b;
    }
  } else {
    const bayer = [[0, 2], [3, 1]];
    for (let y = 0; y < canvasH; y++) for (let x = 0; x < canvasW; x++) {
      const o = (y * canvasW + x) * 4;
      if (out[o + 3] !== 255) { out[o] = out[o + 1] = out[o + 2] = out[o + 3] = 0; continue; }
      const off = ((bayer[y % 2][x % 2] - 1.5) / 1.5) * 7.0;
      const [r, g, b] = nearestMaster(clamp(Math.round(out[o] + off), 0, 255), clamp(Math.round(out[o + 1] + off), 0, 255), clamp(Math.round(out[o + 2] + off), 0, 255));
      out[o] = r; out[o + 1] = g; out[o + 2] = b;
    }
  }

  // sel-out
  if (selOut) {
    const src = new Uint8ClampedArray(out);
    for (let y = 0; y < canvasH; y++) for (let x = 0; x < canvasW; x++) {
      const i = y * canvasW + x, o = i * 4;
      if (src[o + 3] !== 255) continue;
      const neigh = [[x - 1, y], [x + 1, y], [x, y - 1], [x, y + 1]];
      const isBorder = neigh.some(([nx, ny]) => nx < 0 || ny < 0 || nx >= canvasW || ny >= canvasH || src[(ny * canvasW + nx) * 4 + 3] === 0);
      if (!isBorder) continue;
      let sr = src[o], sg = src[o + 1], sb = src[o + 2], cnt = 1;
      for (const [nx, ny] of neigh) {
        if (nx < 0 || ny < 0 || nx >= canvasW || ny >= canvasH) continue;
        const no = (ny * canvasW + nx) * 4;
        if (src[no + 3] === 255) { sr += src[no]; sg += src[no + 1]; sb += src[no + 2]; cnt++; }
      }
      const dark = darkenRgb(Math.round(sr / cnt), Math.round(sg / cnt), Math.round(sb / cnt));
      let rgb = dark;
      if (paletteMode !== "adaptive") rgb = nearestMaster(dark[0], dark[1], dark[2], true);
      out[o] = rgb[0]; out[o + 1] = rgb[1]; out[o + 2] = rgb[2]; out[o + 3] = 255;
    }
  }

  // capColors: merge rarest colors into nearest Lab color, repeat
  while (true) {
    const counts = new Map();
    for (let i = 0; i < canvasW * canvasH; i++) {
      const o = i * 4; if (out[o + 3] !== 255) continue;
      const key = (out[o] << 16) | (out[o + 1] << 8) | out[o + 2];
      counts.set(key, (counts.get(key) || 0) + 1);
    }
    if (counts.size <= maxColors) break;
    let rareKey = -1, rareCnt = Infinity;
    for (const [k, c] of counts) if (c < rareCnt || (c === rareCnt && k < rareKey)) { rareCnt = c; rareKey = k; }
    const rl = labOf((rareKey >> 16) & 255, (rareKey >> 8) & 255, rareKey & 255);
    let tKey = -1, bd = Infinity;
    for (const k of counts.keys()) {
      if (k === rareKey) continue;
      const d = labDist2(rl, labOf((k >> 16) & 255, (k >> 8) & 255, k & 255));
      if (d < bd) { bd = d; tKey = k; }
    }
    const tr = (tKey >> 16) & 255, tg = (tKey >> 8) & 255, tb = tKey & 255;
    for (let i = 0; i < canvasW * canvasH; i++) {
      const o = i * 4;
      if (out[o + 3] === 255 && ((out[o] << 16) | (out[o + 1] << 8) | out[o + 2]) === rareKey) { out[o] = tr; out[o + 1] = tg; out[o + 2] = tb; }
    }
  }

  // Final alpha binarization guarantee + stats
  const used = new Map();
  let opaquePixels = 0, semi = 0;
  for (let i = 0; i < canvasW * canvasH; i++) {
    const o = i * 4;
    if (out[o + 3] === 255) {
      opaquePixels++;
      const hex = rgbToHex(out[o], out[o + 1], out[o + 2]);
      used.set(hex, (used.get(hex) || 0) + 1);
    } else if (out[o + 3] > 0) { semi++; out[o + 3] = 0; }
    if (out[o + 3] === 0) { out[o] = out[o + 1] = out[o + 2] = 0; }
  }
  const elapsedMs = (typeof performance !== "undefined" ? performance.now() : Date.now()) - t0;
  return {
    rgba: out, width: canvasW, height: canvasH,
    uniqueColors: used.size, opaquePixels, semiTransparentPixels: 0,
    paletteUsed: [...used.keys()].sort(), elapsedMs, mode: paletteMode,
  };
}
