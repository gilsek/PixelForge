// PixelForge v2 - Snapmaker U1 Full Spectrum optical core.
// Pure standard ES module: no imports, no npm dependencies.
// Works identically in browsers and Node >= 18.

export const FILAMENTS = [
  { id: 'T1', name: 'Cyan',    hex: '#00C3FF', sku: '34267', tdMm: 5.5, toolhead: 0, key: 'cyan' },
  { id: 'T2', name: 'Magenta', hex: '#F54399', sku: '34268', tdMm: 5.5, toolhead: 1, key: 'magenta' },
  { id: 'T3', name: 'Yellow',  hex: '#FAE727', sku: '34269', tdMm: 9.5, toolhead: 2, key: 'yellow' },
  { id: 'T4', name: 'White',   hex: '#F5F4F2', sku: '34266', tdMm: 6.5, toolhead: 3, key: 'white', bundleKey: 'cmyw' },
];
export const FILAMENT_GRAY = { id: 'T4', name: 'Gray', hex: '#9199A4', sku: '34265', tdMm: 8.8, toolhead: 3, key: 'gray', bundleKey: 'cmyg' };
// v2.1: opaque matte black (Snapmaker PLA Matte / SnapSpeed Black class, TD 0.6mm).
export const FILAMENT_BLACK = { id: 'T4', name: 'Black', hex: '#181A1F', sku: 'MATTE-BLACK', tdMm: 0.6, toolhead: 3, key: 'black', bundleKey: 'cmyk_dark' };
export const FILAMENT_WHITE_DIFFUSER = { id: 'T4', name: 'White_Diffuser', hex: '#F5F4F2', sku: '34266', tdMm: 6.5, toolhead: 3, key: 'white', bundleKey: 'backlit_cmyw' };
// v2.2 Z-Split: T4 spool is Matte Black K (stack index 4) for Zone A layers
// L1..kZoneLayers, then ONE M600 pause swaps it to Official White (index 3)
// for Zone B + reflector + backing. K(4) and W(3) are never interchangeable.
export const FILAMENT_BLACK_K = { id: 'T4', name: 'Black', hex: '#181A1F', sku: 'MATTE-BLACK', tdMm: 0.6, toolhead: 3, key: 'black', bundleKey: 'zsplit_cmykw', stackIndex: 4 };
export const FILAMENT_WHITE_34266 = { id: 'T4', name: 'White', hex: '#F5F4F2', sku: '34266', tdMm: 6.5, toolhead: 3, key: 'white', bundleKey: 'zsplit_cmykw', stackIndex: 3 };
export const ZSPLIT_DEFAULT_KZONE_LAYERS = 1;
export function resolveKZoneLayers(options = {}) {
  const v = options.kZoneLayers ?? options.zSplitLayers ?? options.zoneLayers ?? options.kzoneLayers ?? ZSPLIT_DEFAULT_KZONE_LAYERS;
  const n = Math.round(Number(v));
  return Number.isFinite(n) && n >= 1 ? Math.min(2, n) : ZSPLIT_DEFAULT_KZONE_LAYERS;
}

export const PROCESS_PRESETS = {
  u1_04_color_mixing: {
    id: 'u1_04_color_mixing', nozzleMm: 0.4, layerHeight: 0.10, firstLayerHeight: 0.10,
    opticalLayers: 10, opticalLayerOptions: [5, 8, 10, 12], reflectorHeight: 0.40,
    wallGenerator: 'classic', primeTowerVolume: 27, swapTimeSec: 5, bedMm: [270, 270],
  },
  u1_02_hq: {
    id: 'u1_02_hq', nozzleMm: 0.2, layerHeight: 0.08, firstLayerHeight: 0.10,
    opticalLayers: 10, opticalLayerOptions: [5, 8, 10, 12], reflectorHeight: 0.40,
    wallGenerator: 'classic', primeTowerVolume: 18, swapTimeSec: 5, bedMm: [270, 270],
  },
};
export const U1_04_COLOR_MIXING = PROCESS_PRESETS.u1_04_color_mixing;
export const U1_02_HQ = PROCESS_PRESETS.u1_02_hq;

// TD-linked scattering scale: S = KM_SCALE / TD (per mm). Larger => a single
// 0.1 mm layer attenuates more strongly. Calibrated so one layer of a
// saturated filament already tints the white reflector visibly, while
// 5 same-colour layers approach (but never exceed) rho-infinity.
export const KM_SCALE = 5.0;

const clamp = (v, lo, hi) => v < lo ? lo : v > hi ? hi : v;
const isFiniteNum = (v) => typeof v === 'number' && Number.isFinite(v);

// ---------- colour basics ----------

export function hexToRgb(hex) {
  if (Array.isArray(hex)) return [hex[0] | 0, hex[1] | 0, hex[2] | 0];
  let h = String(hex).replace(/^#/, '');
  if (h.length === 3) h = [...h].map((c) => c + c).join('');
  if (!/^[0-9a-fA-F]{6}$/.test(h)) throw new TypeError(`Invalid hex colour: ${hex}`);
  return [parseInt(h.slice(0, 2), 16), parseInt(h.slice(2, 4), 16), parseInt(h.slice(4, 6), 16)];
}
export function rgbToHex(r, g, b) {
  const p = (v) => clamp(Math.round(v), 0, 255).toString(16).padStart(2, '0').toUpperCase();
  return `#${p(r)}${p(g)}${p(b)}`;
}
export function srgbToLinear(c255) {
  const c = clamp(c255 / 255, 0, 1);
  return c <= 0.04045 ? c / 12.92 : Math.pow((c + 0.055) / 1.055, 2.4);
}
export function linearToSrgb(c) {
  const v = clamp(c, 0, 1);
  const s = v <= 0.0031308 ? 12.92 * v : 1.055 * Math.pow(v, 1 / 2.4) - 0.055;
  return clamp(Math.round(s * 255), 0, 255);
}
export function rgbToLinearRgb(rgb) { return rgb.map(srgbToLinear); }
export function linearRgbToRgb(lin) { return lin.map(linearToSrgb); }

const D65 = [0.95047, 1.0, 1.08883];
function linearRgbToXyz(lin) {
  const [r, g, b] = lin;
  return [
    0.4124564 * r + 0.3575761 * g + 0.1804375 * b,
    0.2126729 * r + 0.7151522 * g + 0.0721750 * b,
    0.0193339 * r + 0.1191920 * g + 0.9503041 * b,
  ];
}
export function rgbToLab(rgb) {
  const xyz = linearRgbToXyz(rgbToLinearRgb(rgb));
  const f = xyz.map((v, i) => {
    const t = v / D65[i];
    return t > 0.008856 ? Math.cbrt(t) : 7.787 * t + 16 / 116;
  });
  return [116 * f[1] - 16, 500 * (f[0] - f[1]), 200 * (f[1] - f[2])];
}
export function linearRgbToLab(lin) {
  const xyz = linearRgbToXyz(lin);
  const f = xyz.map((v, i) => {
    const t = v / D65[i];
    return t > 0.008856 ? Math.cbrt(t) : 7.787 * t + 16 / 116;
  });
  return [116 * f[1] - 16, 500 * (f[0] - f[1]), 200 * (f[1] - f[2])];
}
export function labDistance2(a, b) {
  const dl = a[0] - b[0], da = a[1] - b[1], db = a[2] - b[2];
  return dl * dl + da * da + db * db;
}

/** CIEDE2000 between two CIELAB triples. */
export function deltaE2000(lab1, lab2) {
  const [L1, a1, b1] = lab1, [L2, a2, b2] = lab2;
  const rad = Math.PI / 180;
  const C1 = Math.hypot(a1, b1), C2 = Math.hypot(a2, b2);
  const Cbar = (C1 + C2) / 2;
  const Cbar7 = Cbar ** 7;
  const G = 0.5 * (1 - Math.sqrt(Cbar7 / (Cbar7 + 25 ** 7)));
  const ap1 = (1 + G) * a1, ap2 = (1 + G) * a2;
  const Cp1 = Math.hypot(ap1, b1), Cp2 = Math.hypot(ap2, b2);
  const hp = (ap, b) => {
    if (ap === 0 && b === 0) return 0;
    const h = Math.atan2(b, ap) / rad;
    return h < 0 ? h + 360 : h;
  };
  const hp1 = hp(ap1, b1), hp2 = hp(ap2, b2);
  const dLp = L2 - L1, dCp = Cp2 - Cp1;
  let dhp;
  if (Cp1 * Cp2 === 0) dhp = 0;
  else {
    dhp = hp2 - hp1;
    if (dhp > 180) dhp -= 360; else if (dhp < -180) dhp += 360;
  }
  const dHp = 2 * Math.sqrt(Cp1 * Cp2) * Math.sin(rad * dhp / 2);
  const Lbarp = (L1 + L2) / 2, Cbarp = (Cp1 + Cp2) / 2;
  let hbarp;
  if (Cp1 * Cp2 === 0) hbarp = hp1 + hp2;
  else if (Math.abs(hp1 - hp2) <= 180) hbarp = (hp1 + hp2) / 2;
  else if (hp1 + hp2 < 360) hbarp = (hp1 + hp2 + 360) / 2;
  else hbarp = (hp1 + hp2 - 360) / 2;
  const T = 1
    - 0.17 * Math.cos(rad * (hbarp - 30)) + 0.24 * Math.cos(rad * 2 * hbarp)
    + 0.32 * Math.cos(rad * (3 * hbarp + 6)) - 0.20 * Math.cos(rad * (4 * hbarp - 63));
  const dTheta = 30 * Math.exp(-(((hbarp - 275) / 25) ** 2));
  const Cbarp7 = Cbarp ** 7;
  const Rc = 2 * Math.sqrt(Cbarp7 / (Cbarp7 + 25 ** 7));
  const Sl = 1 + (0.015 * (Lbarp - 50) ** 2) / Math.sqrt(20 + (Lbarp - 50) ** 2);
  const Sc = 1 + 0.045 * Cbarp;
  const Sh = 1 + 0.015 * Cbarp * T;
  const Rt = -Math.sin(rad * 2 * dTheta) * Rc;
  const v = (dLp / Sl) ** 2 + (dCp / Sc) ** 2 + (dHp / Sh) ** 2 + Rt * (dCp / Sc) * (dHp / Sh);
  return Math.sqrt(Math.max(0, v));
}
export const deltaE00 = deltaE2000;

// ---------- bundles / filaments ----------

export function normalizeBundleId(bundleId) {
  const s = String(bundleId ?? 'cmyw').toLowerCase().replace(/[^a-z0-9]/g, '');
  if (s.includes('zsplit')) return 'zsplit_cmykw';
  if (s.includes('backlit')) return 'backlit_cmyw';
  if (s.includes('cmykdark') || s.includes('cmykblack') || s === 'cmyk' || s.includes('matteblack')) return 'cmyk_dark';
  if (s.includes('cmyg') || s.includes('gray') || s.includes('grey')) return 'cmyg';
  return 'cmyw'; // cmyw, fullspectrum, default
}

/** Bundle viewing mode: backlit_cmyw is transmissive (LED behind the stack). */
export function bundleMode(bundleId) {
  const b = normalizeBundleId(bundleId);
  return {
    bundleId: b,
    transmissiveMode: b === 'backlit_cmyw',
    mode: b === 'backlit_cmyw' ? 'transmissive' : 'reflective',
  };
}

export function bundleFilaments(bundleId, overrides) {
  const b = normalizeBundleId(bundleId);
  if (b === 'zsplit_cmykw') {
    // 5-slot stack alphabet: 0=C 1=M 2=Y 3=W(34266, Zone B) 4=K(black, Zone A)
    const list = [
      { ...FILAMENTS[0] }, { ...FILAMENTS[1] }, { ...FILAMENTS[2] },
      { ...FILAMENT_WHITE_34266 }, { ...FILAMENT_BLACK_K },
    ];
    if (overrides) applyFilamentOverrides(list, overrides);
    return list;
  }
  const list = FILAMENTS.map((f) => ({ ...f }));
  if (b === 'cmyg') list[3] = { ...FILAMENT_GRAY };
  if (b === 'cmyk_dark') list[3] = { ...FILAMENT_BLACK };
  if (b === 'backlit_cmyw') list[3] = { ...FILAMENT_WHITE_DIFFUSER };
  if (overrides) applyFilamentOverrides(list, overrides);
  return list;
}

function overrideHexFor(list, key) {
  if (!key) return null;
  const k = String(key).toLowerCase();
  const byId = { t1: 0, t2: 1, t3: 2, t4: 3, cyan: 0, magenta: 1, yellow: 2, white: 3, gray: 3, grey: 3 };
  let idx = null;
  if (/^\d+$/.test(k)) idx = parseInt(k, 10) - 1; // 1-based human slots
  else if (k in byId) idx = byId[k];
  if (idx === null || idx < 0 || idx > 3) return null;
  const v = typeof overrides === 'object' ? overrides[key] : null;
  return v ? String(v) : null;
}
function applyFilamentOverrides(list, overrides) {
  if (!overrides || typeof overrides !== 'object') return;
  if (Array.isArray(overrides)) {
    overrides.forEach((h, i) => { if (h && list[i]) list[i].hex = normalizeHex(h); });
    return;
  }
  for (const [key, val] of Object.entries(overrides)) {
    const hex = val && typeof val === 'object' ? (val.hex ?? val.color ?? val.value) : val;
    if (!hex) continue;
    const byId = { t1: 0, t2: 1, t3: 2, t4: 3, cyan: 0, magenta: 1, yellow: 2, white: 3, gray: 3, grey: 3 };
    const k = String(key).toLowerCase();
    let idx = null;
    if (/^[0-3]$/.test(k)) idx = parseInt(k, 10); // 0-based toolhead index from calibration LUTs
    else if (/^\d+$/.test(k)) idx = parseInt(k, 10) - 1;
    else if (k in byId) idx = byId[k];
    if (idx !== null && list[idx]) list[idx].hex = normalizeHex(hex);
  }
}
function normalizeHex(h) {
  const rgb = hexToRgb(h);
  return rgbToHex(rgb[0], rgb[1], rgb[2]);
}

// ---------- Kubelka-Munk 2-flux layer ----------

/**
 * @param rhoInf linear reflectance of an optically thick layer, per channel
 * @param tdMm translucent depth (mm) of the filament
 * @param dMm layer thickness (mm)
 * @returns {[r[], t[]]} per-channel layer reflectance/transmittance
 */
export function kubelkaMunkLayer(rhoInf, tdMm, dMm) {
  const S = KM_SCALE / tdMm;
  const r = new Array(3), t = new Array(3);
  for (let c = 0; c < 3; c++) {
    const rho = clamp(Number.isFinite(rhoInf[c]) ? rhoInf[c] : 0.5, 0.015, 0.985);
    const KS = ((1 - rho) ** 2) / (2 * rho);
    const a = 1 + KS;
    const b = Math.sqrt(Math.max(0, a * a - 1)); // = sqrt(KS^2 + 2KS)
    const x = b * S * dMm;
    if (x < 1e-9) { r[c] = 0; t[c] = 1; continue; }
    if (x > 20) { // asymptotic, avoids overflow in sinh/cosh
      const denom = a + b;
      r[c] = 1 / denom;
      t[c] = (2 * b * Math.exp(-x)) / denom;
    } else {
      const sh = Math.sinh(x), ch = Math.cosh(x);
      const denom = a * sh + b * ch;
      r[c] = sh / denom;
      t[c] = b / denom;
    }
    r[c] = clamp(r[c], 0, 1); t[c] = clamp(t[c], 0, 1);
    if (!Number.isFinite(r[c])) r[c] = 0;
    if (!Number.isFinite(t[c])) t[c] = 0;
  }
  return [r, t];
}

/**
 * Predict the linear RGB seen through an optical stack over a reflector.
 * stack[0] is the viewing-side (layer 1) layer; -1 / null entries are voids
 * (micro-recess) and are skipped. backingLin is the reflector reflectance.
 */
export function predictStackLinearRGB(stack, layerParams, backingLin, layerThicknessMm) {
  // layerParams: per-toolhead {rhoInf, tdMm}
  let Rprev = backingLin.slice();
  for (let i = stack.length - 1; i >= 0; i--) {
    const tool = stack[i];
    if (tool === -1 || tool === null || tool === undefined) continue;
    const p = layerParams[tool];
    const [r, t] = kubelkaMunkLayer(p.rhoInf, p.tdMm, layerThicknessMm);
    for (let c = 0; c < 3; c++) {
      const denom = 1 - r[c] * Rprev[c];
      const v = denom > 1e-12 ? r[c] + (t[c] * t[c] * Rprev[c]) / denom : r[c];
      Rprev[c] = clamp(Number.isFinite(v) ? v : 0, 0, 1);
    }
  }
  return Rprev.map((v) => clamp(v, 0, 1));
}

/**
 * Transmissive (backlit) 2-flux prediction: uniform white diffuser behind
 * the stack shines through; observed linear RGB is the product of every
 * layer's Kubelka-Munk transmittance (single pass, no reflector term).
 */
export function predictTransmissiveLinearRGB(stack, layerParams, layerThicknessMm) {
  const out = [1, 1, 1];
  for (const tool of stack) {
    if (tool === -1 || tool === null || tool === undefined) continue;
    const p = layerParams[tool];
    const [, t] = kubelkaMunkLayer(p.rhoInf, p.tdMm, layerThicknessMm);
    for (let c = 0; c < 3; c++) out[c] = clamp(out[c] * t[c], 0, 1);
  }
  return out;
}

// ---------- canonical deep stacks (v2.1, L >= 7) ----------

function expandCounts(counts, order) {
  const s = [];
  for (const t of order) for (let i = 0; i < counts[t]; i++) s.push(t);
  return s;
}
function interleaveCounts(counts, order = [0, 1, 2, 3]) {
  const rem = counts.slice();
  const s = [];
  let progress = true;
  while (progress) {
    progress = false;
    for (const t of order) {
      if (rem[t] > 0) { s.push(t); rem[t]--; progress = true; }
    }
  }
  return s;
}
/**
 * Canonical stack set for deep palettes: for every filament-count
 * composition (n0,n1,n2,n3) three optical orderings --
 * chromatic-front (saturation), balanced-interleave (midtones),
 * T4-front-tint (pastel/highlight) -- deduplicated.
 */
export function canonicalStacks(N) {
  const seen = new Set();
  const out = [];
  const add = (s) => {
    if (s.length !== N) return;
    const k = s.join(',');
    if (!seen.has(k)) { seen.add(k); out.push(s); }
  };
  // Shallow-padded family: every exhaustive 5-layer stack padded with T4
  // reflector layers at the back. White layers over the white backing are
  // the KM fixed point, so padded predictions reproduce the proven v2.0
  // shallow gamut exactly -- the deep palette can never regress vs 5-layer
  // (strict 3-order canonical measured worse on steel/e02: front-tool order
  // effects are not captured by grouped/interleaved orders alone).
  if (N > 5) {
    for (let code = 0; code < 4 ** 5; code++) {
      const s = new Array(N).fill(3);
      let rem = code;
      for (let i = 4; i >= 0; i--) { s[i] = rem % 4; rem = Math.floor(rem / 4); }
      add(s);
    }
  }
  for (let n0 = 0; n0 <= N; n0++) for (let n1 = 0; n1 <= N - n0; n1++) for (let n2 = 0; n2 <= N - n0 - n1; n2++) {
    const counts = [n0, n1, n2, N - n0 - n1 - n2];
    // Dominant chromatic tool leads: front layer dominates hue, so the most
    // abundant C/M/Y must face the viewer (a fixed C-first order stains
    // orange/red stacks pink via cyan's red absorption).
    const chromaOrder = [0, 1, 2].sort((a, b) => counts[b] - counts[a] || a - b);
    add(expandCounts(counts, [...chromaOrder, 3])); // chromatic-front
    add(interleaveCounts(counts, [...chromaOrder, 3])); // balanced-interleave
    add(expandCounts(counts, [3, ...chromaOrder])); // T4-front-tint
    // Front-tool rotations of the three canonical families: KM layer order
    // is not commutative, and measured deep palettes lost to the shallow
    // baseline without front-colour diversity (e.g. grey 1,3,3,0,2 padded).
    for (let r = 1; r < 4; r++) {
      const rot = [0, 1, 2, 3].map((_, i) => (i + r) % 4);
      add(expandCounts(counts, rot));
      add(interleaveCounts(counts, rot));
    }
  }
  return out;
}

// ---------- v2.2 Z-Split stack generation ----------
// Zone A (first k layers): alphabet {0,1,2,4} (C/M/Y/K, never W=3).
// Zone B (remaining layers): alphabet {0,1,2,3} (C/M/Y/W, never K=4).
const _zoneBRawCache = new Map();
function zoneBRawStacks(Lb) {
  const hit = _zoneBRawCache.get(Lb);
  if (hit) return hit;
  const v = zoneBRawStacksUncached(Lb);
  _zoneBRawCache.set(Lb, v);
  return v;
}
function zoneBRawStacksUncached(Lb) {
  if (Lb <= 0) return [[]];
  if (Lb <= 6) {
    const out = [];
    for (let code = 0; code < 4 ** Lb; code++) {
      const s = new Array(Lb); let rem = code;
      for (let i = Lb - 1; i >= 0; i--) { s[i] = rem % 4; rem = Math.floor(rem / 4); }
      out.push(s);
    }
    return out;
  }
  return canonicalStacks(Lb);
}
function strideSample(list, count, offset = 0) {
  if (count >= list.length) return list.slice();
  if (count <= 0) return [];
  const out = [];
  const step = list.length / count;
  for (let i = 0; i < count; i++) out.push(list[Math.floor(offset + i * step) % list.length]);
  return out;
}
/**
 * Z-Split palette stacks (~2000-3500): Zone A exhaustive (4^k) crossed with
 * evenly-strided Zone B canonical stacks, budget weighted by Zone A class:
 * no-K (bright) gets the richest Zone B, one-K mid, all-K (pure outline)
 * leans on a compact dark set. Different offsets per Zone A widen coverage.
 * Mandated families (bright no-K, L1=K black, jewel M/C/Y+K) are always in.
 */
export function buildZSplitStacks(N, kZoneLayers = ZSPLIT_DEFAULT_KZONE_LAYERS) {
  const k = clamp(Math.round(kZoneLayers) || 1, 1, Math.max(1, N - 1));
  const Lb = N - k;
  const zoneA = [];
  const totalA = 4 ** k;
  for (let code = 0; code < totalA; code++) {
    const s = new Array(k); let rem = code;
    for (let i = k - 1; i >= 0; i--) { s[i] = [0, 1, 2, 4][rem % 4]; rem = Math.floor(rem / 4); }
    zoneA.push(s);
  }
  const rawB = zoneBRawStacks(Lb);
  const seen = new Set(); const out = [];
  const add = (s) => { const key = s.join(','); if (!seen.has(key)) { seen.add(key); out.push(s); } };
  // Per-ZoneA Zone B budgets (sum targets ~2600-3200 total unique)
  const budgetFor = (a) => {
    const nK = a.filter((t) => t === 4).length;
    if (k === 1) return nK === 0 ? 720 : 400;
    // k === 2
    if (nK === 0) return 185;
    if (nK === 1) return 150;
    return 64;
  };
  zoneA.forEach((a, ai) => {
    const bCount = Math.min(rawB.length, budgetFor(a));
    const offset = Math.floor(ai * (rawB.length / Math.max(1, bCount)) * 0.37) % rawB.length;
    for (const b of strideSample(rawB, bCount, offset)) add([...a, ...b]);
  });
  // Mandated representatives (independent of striding luck)
  const B = (front, fill = 3) => { const s = new Array(Lb).fill(fill); front.forEach((t, i) => { if (i < Lb) s[i] = t; }); return s; };
  const mandatedB = [
    B([]), B([0]), B([1]), B([2]), B([0, 1, 2]), B([1, 0, 2]), B([2, 1, 0]),
    B([0, 0, 0]), B([1, 1, 1]), B([2, 2, 2]), B([3]), B([0, 1, 2, 0, 1, 2]),
    B([1, 2, 0, 1, 2, 0]), B([2, 0, 1, 2, 0, 1]), B([0, 3]), B([1, 3]), B([2, 3]),
    Array(Lb).fill(0), Array(Lb).fill(1), Array(Lb).fill(2),
  ];
  for (const a of zoneA) for (const b of mandatedB) add([...a, ...b]);
  return out;
}
export const buildZSplitPalette = buildZSplitStacks;

function resolveProcess(options = {}) {
  const preset = PROCESS_PRESETS[options.processId] ?? PROCESS_PRESETS.u1_04_color_mixing;
  return {
    ...preset,
    layerHeight: options.layerHeight ?? preset.layerHeight,
    opticalLayers: options.opticalLayers ?? options.layers ?? preset.opticalLayers,
    reflectorHeight: options.reflectorHeight ?? preset.reflectorHeight,
    nozzleMm: options.nozzleMm ?? preset.nozzleMm,
  };
}
export function getProcessPreset(processId) {
  return { ...(PROCESS_PRESETS[processId] ?? PROCESS_PRESETS.u1_04_color_mixing) };
}

function patchOverrideMap(customLut) {
  const map = new Map();
  if (!customLut || typeof customLut !== 'object') return map;
  const po = customLut.patchOverrides ?? customLut.patches ?? null;
  const add = (key, val) => {
    if (val === null || val === undefined) return;
    const hex = typeof val === 'object' ? (val.hex ?? val.color ?? val.value) : val;
    const rgb = Array.isArray(val) ? val : (val && Array.isArray(val.rgb) ? val.rgb : (hex ? hexToRgb(hex) : null));
    if (rgb) map.set(String(key), rgb.map((v) => clamp(Math.round(v), 0, 255)));
  };
  if (Array.isArray(po)) {
    for (const e of po) {
      if (e && Array.isArray(e.stack)) add(e.stack.join(','), e);
      if (e && e.id !== undefined && Array.isArray(e.stack)) add(`id:${e.id}`, e);
    }
  } else if (po && typeof po === 'object') {
    for (const [k, v] of Object.entries(po)) add(k, v);
  }
  // direct map entries from parseCalibrationLut are in patchOverrides object form above
  return map;
}

/**
 * Build the predicted palette for a bundle. L<=6: exhaustive 4^L.
 * L>=7 (v2.1 deep): canonicalStacks(L) (~800-1300 stacks, fast solver).
 * @returns {{bundleId, opticalLayers, layerHeightMm, filaments, entries, byStack:Map, byCode:Array}}
 */
const paletteCache = new Map();
export function buildOpticalPalette(bundleId = 'cmyw', options = {}) {
  const bundle = normalizeBundleId(bundleId);
  const { transmissiveMode } = bundleMode(bundle);
  const proc = resolveProcess(options);
  const N = clamp(Math.round(proc.opticalLayers) || 10, 1, 12);
  const filaments = bundleFilaments(bundle, options.customLut?.filaments ?? options.filamentOverrides);
  const isZSplit = bundle === 'zsplit_cmykw';
  const kZoneLayers = isZSplit ? clamp(resolveKZoneLayers(options), 1, Math.max(1, N - 1)) : null;
  const cacheKey = [bundle, N, proc.layerHeight, isZSplit ? `k${kZoneLayers}` : '',
    filaments.map((f) => f.hex).join(','),
    options.customLut ? JSON.stringify(options.customLut.patchOverrides ?? options.customLut.patches ?? null) : '',
  ].join('|');
  const hit = paletteCache.get(cacheKey);
  if (hit) return hit;
  const layerParams = filaments.map((f) => ({
    rhoInf: rgbToLinearRgb(hexToRgb(f.hex)).map((v) => clamp(v, 0.015, 0.985)),
    tdMm: f.tdMm,
  }));
  const backingLin = layerParams[3].rhoInf.slice();
  const overrides = patchOverrideMap(options.customLut);
  // Precompute per-tool KM (r,t) once (was recomputed per layer per stack).
  const layerRT = layerParams.map((p) => kubelkaMunkLayer(p.rhoInf, p.tdMm, proc.layerHeight));
  const predictLin = transmissiveMode
    ? (stack) => {
        const out = [1, 1, 1];
        for (const tool of stack) {
          if (tool < 0) continue;
          const [, t] = layerRT[tool];
          for (let c = 0; c < 3; c++) out[c] = clamp(out[c] * t[c], 0, 1);
        }
        return out;
      }
    : (stack) => {
        let Rprev = backingLin.slice();
        for (let i = stack.length - 1; i >= 0; i--) {
          const tool = stack[i];
          if (tool < 0) continue;
          const [r, t] = layerRT[tool];
          for (let c = 0; c < 3; c++) {
            const denom = 1 - r[c] * Rprev[c];
            const v = denom > 1e-12 ? r[c] + (t[c] * t[c] * Rprev[c]) / denom : r[c];
            Rprev[c] = clamp(Number.isFinite(v) ? v : 0, 0, 1);
          }
        }
        return Rprev;
      };
  let stackList;
  if (isZSplit) {
    stackList = buildZSplitStacks(N, kZoneLayers);
  } else if (N <= 6) {
    stackList = [];
    for (let code = 0; code < 4 ** N; code++) {
      const stack = new Array(N);
      let rem = code;
      // stack[0] changes slowest: decode base-4 with stack[N-1] as least significant
      for (let i = N - 1; i >= 0; i--) { stack[i] = rem % 4; rem = Math.floor(rem / 4); }
      stackList.push(stack);
    }
  } else {
    stackList = canonicalStacks(N);
  }
  const entries = new Array(stackList.length);
  const byStack = new Map();
  for (let code = 0; code < stackList.length; code++) {
    const stack = stackList[code];
    const lin = predictLin(stack);
    let rgb = linearRgbToRgb(lin);
    let overridden = false;
    const ov = overrides.get(stack.join(',')) ?? overrides.get(`id:${code}`);
    if (ov) { rgb = ov.slice(); overridden = true; }
    const entry = {
      code, stack, rgb, hex: rgbToHex(rgb[0], rgb[1], rgb[2]),
      lab: rgbToLab(rgb), linearRgb: rgbToLinearRgb(rgb), overridden,
    };
    entries[code] = entry;
    byStack.set(stack.join(','), entry);
  }
  const result = {
    bundleId: bundle, opticalLayers: N, layerHeightMm: proc.layerHeight,
    reflectorHeightMm: proc.reflectorHeight, processId: proc.id, nozzleMm: proc.nozzleMm,
    filaments, entries, byStack, layerParams, backingLin, transmissiveMode,
    mode: transmissiveMode ? 'transmissive' : 'reflective',
    kZoneLayers,
    zoneLayers: kZoneLayers,
    pauseInfo: isZSplit ? {
      enabled: true, toolhead: 'T4', fromFilament: 'Matte Black (K)', toFilament: 'Full Spectrum White (34266)',
      pauseAfterLayer: kZoneLayers, pauseBeforeLayer: kZoneLayers + 1,
      pauseZMm: +(kZoneLayers * proc.layerHeight).toFixed(2),
    } : null,
    solver: isZSplit ? 'zsplit' : (N <= 6 ? 'exhaustive' : 'canonical'),
    stackToCode(stack) {
      const e = byStack.get(stack.join(','));
      return e ? e.code : stack.reduce((a, t) => a * 4 + (t < 0 ? 0 : t), 0);
    },
    predict(stack) { return byStack.get(stack.join(',')) ?? null; },
    predictLinear(stack) { return predictLin(stack); },
  };
  paletteCache.set(cacheKey, result);
  return result;
}

export function predictStackHex(stack, bundleId = 'cmyw', options = {}) {
  const pal = (options.palette && options.palette.entries) ? options.palette : buildOpticalPalette(bundleId, options);
  const e = pal.byStack.get(stack.join(','));
  return e ? e.hex : null;
}

// ---------- image solving ----------

function mulberry32(seed) {
  let a = seed >>> 0;
  return function () {
    a |= 0; a = (a + 0x6D2B79F5) | 0;
    let t = Math.imul(a ^ (a >>> 15), 1 | a);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}
export function seededRng(seed = 42) { return mulberry32(seed); }

function isNearWhite(r, g, b, tol) { return r >= 255 - tol && g >= 255 - tol && b >= 255 - tol; }

function whiteBackgroundMask(rgba, w, h, tol = 15) {
  // Border-connected near-white flood fill: interior white highlights survive.
  const mask = new Uint8Array(w * h);
  const queue = [];
  const push = (x, y) => {
    const idx = y * w + x;
    if (mask[idx]) return;
    const k = idx * 4;
    if (!isNearWhite(rgba[k], rgba[k + 1], rgba[k + 2], tol)) return;
    mask[idx] = 1; queue.push(idx);
  };
  for (let x = 0; x < w; x++) { push(x, 0); push(x, h - 1); }
  for (let y = 0; y < h; y++) { push(0, y); push(w - 1, y); }
  while (queue.length) {
    const idx = queue.pop();
    const x = idx % w, y = (idx / w) | 0;
    if (x > 0) push(x - 1, y);
    if (x < w - 1) push(x + 1, y);
    if (y > 0) push(x, y - 1);
    if (y < h - 1) push(x, y + 1);
  }
  return mask;
}

function computeStats(errors) {
  if (!errors.length) return { meanDeltaE2000: 0, p95DeltaE2000: 0, maxDeltaE2000: 0, count: 0 };
  const sorted = [...errors].sort((a, b) => a - b);
  const sum = errors.reduce((a, v) => a + v, 0);
  return {
    meanDeltaE2000: sum / errors.length,
    p95DeltaE2000: sorted[Math.min(sorted.length - 1, Math.floor(0.95 * sorted.length))],
    maxDeltaE2000: sorted[sorted.length - 1],
    count: errors.length,
  };
}
function summarizeDeltaEs(errors) { return computeStats(errors); }

// Chroma-drift penalty (selection score only; reported mean/p95 dE00 stay pure CIEDE2000).
// For near-neutral targets (steel, white, gray, dark slate) a saturated magenta/green
// stack can win on raw dE00 because dE00 discounts chroma/hue at low chroma (Sc/Sh),
// producing hot-pink / lime contamination on achromatic pixels. Penalize predicted
// chroma above the target's own chroma (floor 4), harder the closer to neutral.
export function chromaDriftPenalty(targetLab, predLab) {
  const ct = Math.hypot(targetLab[1], targetLab[2]);
  if (ct >= 16) return 0;
  const cp = Math.hypot(predLab[1], predLab[2]);
  const excessC = Math.max(0, cp - Math.max(ct, 4));
  const w = ct < 8 ? 4.0 : ct < 12 ? 3.0 : 2.0;
  let pen = w * excessC;
  // Extra guard against magenta/green hue spikes on truly neutral pixels.
  if (ct < 10) {
    if (predLab[1] > 10) pen += 2.0 * (predLab[1] - 10);
    if (predLab[1] < -10) pen += 1.0 * (-10 - predLab[1]);
  }
  return pen;
}
// Viewing-Face Chromatic Coherence Penalty (zsplit_cmykw selection only;
// reported meanDeltaE00 stays pure CIEDE2000). stack[0] is L1, the viewing-side
// (face-down) front layer, so a magenta front layer tints the whole pixel pink
// on screen/print. Neutral/cool targets (a* <= 5: steel, silver, cyan, blue,
// green, grey) must never take T2 Magenta at L1; gold/yellow targets
// (b* > 20, a* < 15) prefer T3 Yellow at L1 for the same reason.
function viewingFacePenalty(targetLab, stack, bundleId) {
  if (bundleId !== 'zsplit_cmykw' || !stack || stack[0] !== 1) return 0;
  const a = targetLab[1], b = targetLab[2];
  if (a <= 5) return 20;
  if (b > 20 && a < 15) return 10;
  return 0;
}
function penalizedScore(targetLab, predLab, de, stack, bundleId) {
  return de + chromaDriftPenalty(targetLab, predLab) + viewingFacePenalty(targetLab, stack, bundleId);
}
function isNeutralOutcome(targetLab, predLab) {
  const ct = Math.hypot(targetLab[1], targetLab[2]);
  const cp = Math.hypot(predLab[1], predLab[2]);
  return cp <= Math.max(ct, 4) + 6 && predLab[1] <= 6;
}

function nearestPaletteEntry(palette, lab, topK = 32) {
  // Stage 1: cheap Lab-euclidean pre-ranking, stage 2: exact CIEDE2000 refine.
  // Near-neutral targets search a wider candidate pool so a clean neutral
  // stack is not crowded out of the top-8 by saturated near-ties.
  const ct = Math.hypot(lab[1], lab[2]);
  // zsplit viewing-face guard targets need a wide pool so a non-magenta-front
  // stack is actually among the CIEDE2000 candidates.
  const faceGuard = palette.bundleId === 'zsplit_cmykw' && (lab[1] <= 5 || (lab[2] > 20 && lab[1] < 15));
  const kEff = faceGuard ? Math.max(topK, 512) : (ct < 16 ? Math.max(topK, 96) : topK);
  const entries = palette.entries;
  let best = null, bestScore = Infinity;
  const cand = [];
  for (let i = 0; i < entries.length; i++) {
    const d = labDistance2(lab, entries[i].lab);
    if (d < bestScore) { bestScore = d; best = entries[i]; }
    if (cand.length < kEff || d < cand[cand.length - 1].d) {
      cand.push({ e: entries[i], d });
      cand.sort((a, b) => a.d - b.d);
      if (cand.length > kEff) cand.pop();
    }
  }
  let bestE = best, bestDE = Infinity, bestSel = Infinity;
  for (const { e } of cand) {
    const de = deltaE2000(lab, e.lab);
    const sel = penalizedScore(lab, e.lab, de, e.stack, palette.bundleId);
    if (sel < bestSel) { bestSel = sel; bestDE = de; bestE = e; }
  }
  return { entry: bestE, deltaE: bestDE };
}

function uniformDarkStack(palette, lab) {
  // Dark/outline pixels: no dithering; pick the best dark stack. Candidates are
  // uniform single-colour stacks (Cyan preferred on near-ties) plus every
  // stack mixing all three CMY tools, which can actually reach near-black.
  // Near-neutral targets additionally require a neutral outcome (low predicted
  // chroma, a* <= 6): balanced CMY / CMY+G slate, never magenta-dominant.
  const ct = Math.hypot(lab[1], lab[2]);
  const neutralOnly = ct < 16;
  let best = null, bestDE = Infinity, bestSel = Infinity;
  let fbBest = null, fbDE = Infinity, fbSel = Infinity;
  for (const e of palette.entries) {
    const present = new Set(e.stack);
    const uniform = present.size === 1;
    const fullCmy = present.has(0) && present.has(1) && present.has(2);
    if (!uniform && !fullCmy) continue;
    const de = deltaE2000(lab, e.lab);
    const sel = penalizedScore(lab, e.lab, de, e.stack, palette.bundleId);
    if (sel < fbSel - 1e-9) { fbSel = sel; fbDE = de; fbBest = e; }
    if (neutralOnly && !isNeutralOutcome(lab, e.lab)) continue;
    if (sel < bestSel - 1e-9) { bestSel = sel; bestDE = de; best = e; }
  }
  if (!best) { best = fbBest; bestDE = fbDE; bestSel = fbSel; }
  const cyan = palette.byStack.get(Array(palette.opticalLayers).fill(0).join(','));
  if (cyan && best && (!neutralOnly || isNeutralOutcome(lab, cyan.lab))) {
    const deCyan = deltaE2000(lab, cyan.lab);
    if (deCyan <= bestDE + 1.0 && penalizedScore(lab, cyan.lab, deCyan, cyan.stack, palette.bundleId) <= bestSel + 1.0) { best = cyan; bestDE = deCyan; }
  }
  return { entry: best, deltaE: bestDE };
}

/**
 * Solve an RGBA image into per-pixel optical stacks.
 * options: bundleId, processId, opticalLayers, layerHeight, alphaThreshold (128),
 *   removeWhiteBackground (false), whiteTolerance (15),
 *   microRecessLayers / microRecess / recessLayers (0), outlineNoDither (true),
 *   customLut, palette (prebuilt), darkLStar (22), borderDarkLStar (45)
 */
export function solveOpticalImage(rgba, w, h, options = {}) {
  if (!rgba || rgba.length < w * h * 4) throw new TypeError('rgba buffer too small for w*h');
  const bundle = normalizeBundleId(options.bundleId ?? options.bundle ?? 'cmyw');
  const proc = resolveProcess(options);
  const palette = options.palette?.entries ? options.palette : buildOpticalPalette(bundle, options);
  const N = palette.opticalLayers;
  const alphaThreshold = options.alphaThreshold ?? 128;
  const isZSplit = bundle === 'zsplit_cmykw';
  // Micro-recess would shift stacks across the Zone A/B boundary and break
  // the strict Z-constraint, so zsplit always solves with recess=0.
  const recessWanted = isZSplit ? 0 : clamp(Math.round(options.microRecessLayers ?? options.microRecess ?? options.recessLayers ?? 0), 0, Math.min(2, N));
  const darkL = options.darkLStar ?? 22;
  const borderDarkL = options.borderDarkLStar ?? 45;
  const stripWhite = options.removeWhiteBackground ?? options.stripWhiteBackground ?? options.removeWhite ?? false;
  const whiteMask = stripWhite ? whiteBackgroundMask(rgba, w, h, options.whiteTolerance ?? 15) : null;

  const stacks = new Array(w * h).fill(null);
  const recessLayers = new Uint8Array(w * h);
  const previewRgba = new Uint8ClampedArray(w * h * 4);
  const errors = [];
  const perColorCache = new Map();
  const usedCodes = new Set();
  const layerToolCounts = Array.from({ length: N }, () => new Array(palette.filaments?.length ?? 4).fill(0));

  const isTransparentAt = (x, y) => {
    if (x < 0 || y < 0 || x >= w || y >= h) return true;
    const idx = y * w + x;
    return rgba[idx * 4 + 3] < alphaThreshold || (whiteMask ? whiteMask[idx] === 1 : false);
  };

  for (let y = 0; y < h; y++) {
    for (let x = 0; x < w; x++) {
      const idx = y * w + x, k = idx * 4;
      const a = rgba[k + 3];
      if (a < alphaThreshold || (whiteMask && whiteMask[idx])) { stacks[idx] = null; continue; }
      const r = rgba[k], g = rgba[k + 1], b = rgba[k + 2];

      const nearTransparent = isTransparentAt(x - 1, y) || isTransparentAt(x + 1, y) || isTransparentAt(x, y - 1) || isTransparentAt(x, y + 1);
      const cacheKey = `${r},${g},${b},${nearTransparent ? 1 : 0}`;
      let solved = perColorCache.get(cacheKey);
      if (!solved) {
        const lab = rgbToLab([r, g, b]);
        const isOutline = lab[0] < darkL || (nearTransparent && lab[0] < borderDarkL);
        let pick;
        if (isOutline) {
          pick = uniformDarkStack(palette, lab);
          // Prefer Cyan-first uniform stack when it is close (spec: Cyan priority).
          const cyan = palette.byStack.get(Array(N).fill(0).join(','));
          if (cyan && (Math.hypot(lab[1], lab[2]) >= 16 || isNeutralOutcome(lab, cyan.lab))) {
            const deCyan = deltaE2000(lab, cyan.lab);
            if (deCyan <= pick.deltaE + 1.0 && penalizedScore(lab, cyan.lab, deCyan) <= penalizedScore(lab, pick.entry.lab, pick.deltaE) + 1.0) pick = { entry: cyan, deltaE: deCyan };
          }
        } else {
          pick = nearestPaletteEntry(palette, lab);
        }
        solved = { entry: pick.entry, deltaE: pick.deltaE, lab, isOutline };
        perColorCache.set(cacheKey, solved);
      }

      let stack = solved.entry.stack.slice();
      let predictedRgb = solved.entry.rgb;
      let recess = 0;
      if (solved.isOutline && recessWanted > 0) {
        recess = recessWanted;
        // Front recess layers become voids (-1). The remaining layers KEEP the
        // chosen stack's own tools (balanced CMY dark slate), NEVER replicated
        // from its first tool: replicating stack[0] (often T2 magenta in a
        // mixed CMY entry) turned every dark outline hot pink (a* ~ +47).
        // Re-score every palette entry by its recessed remainder (deepest
        // slots padded with the T4 reflector) under the same chroma-drift
        // penalty, so neutral targets can never drift magenta/lime.
        const atten = 0.82 ** recess;
        const neutralTarget = Math.hypot(solved.lab[1], solved.lab[2]) < 16;
        let bestRecess = null, bestRecessScore = Infinity, bestRecessRgb = predictedRgb;
        let fbRecess = null, fbRecessScore = Infinity, fbRecessRgb = predictedRgb;
        for (const e of palette.entries) {
          const lookupStack = [...e.stack.slice(recess), ...Array(recess).fill(3)].slice(0, N);
          const le = palette.byStack.get(lookupStack.join(','));
          // Deep canonical palettes (L>=7) do not contain every padded stack:
          // fall back to a direct optical prediction for off-palette remainders.
          const rgb0 = le ? le.rgb : (palette.predictLinear ? linearRgbToRgb(palette.predictLinear(lookupStack)) : null);
          if (!rgb0) continue;
          const rgb = rgb0.map((v) => Math.round(v * atten));
          const pl = rgbToLab(rgb);
          const sc = penalizedScore(solved.lab, pl, deltaE2000(solved.lab, pl));
          if (sc < fbRecessScore - 1e-9) { fbRecessScore = sc; fbRecess = e; fbRecessRgb = rgb; }
          // Hard neutral guard (deep palettes: penalized score alone still
          // allowed a*~10.5 magenta drift on #121524 at L=10/recess=1).
          if (neutralTarget && !isNeutralOutcome(solved.lab, pl)) continue;
          if (sc < bestRecessScore - 1e-9) { bestRecessScore = sc; bestRecess = e; bestRecessRgb = rgb; }
        }
        if (!bestRecess && fbRecess) { bestRecess = fbRecess; bestRecessRgb = fbRecessRgb; }
        const keep = bestRecess ? bestRecess.stack : stack;
        stack = Array.from({ length: N }, (_, i) => (i < recess ? -1 : keep[i]));
        predictedRgb = bestRecessRgb;
      }
      recessLayers[idx] = recess;
      stacks[idx] = stack;
      usedCodes.add(solved.entry.code);
      for (let li = 0; li < N; li++) if (stack[li] >= 0) layerToolCounts[li][stack[li]]++;
      previewRgba[k] = predictedRgb[0]; previewRgba[k + 1] = predictedRgb[1]; previewRgba[k + 2] = predictedRgb[2]; previewRgba[k + 3] = 255;
      errors.push(deltaE2000(solved.lab, rgbToLab(predictedRgb)));
    }
  }

  const stats = computeStats(errors);
  const uniqueOutputColors = new Set();
  for (const s of stacks) if (s) uniqueOutputColors.add(s.map((t) => (t < 0 ? '-' : t)).join(','));

  const layerStats = layerToolCounts.map((counts, layer) => ({
    layer, counts: { T1: counts[0], T2: counts[1], T3: counts[2], T4: counts[3], ...(counts.length > 4 ? { T4K: counts[4], K: counts[4] } : {}) },
    byToolhead: counts.slice(),
    toolChanges: Math.max(0, counts.filter((c) => c > 0).length - 1),
  }));

  return {
    width: w, height: h, bundleId: bundle, processId: proc.id,
    opticalLayers: N, layerHeightMm: proc.layerHeight, nozzleMm: proc.nozzleMm,
    kZoneLayers: palette.kZoneLayers ?? null, pauseInfo: palette.pauseInfo ?? null,
    stacks, recessLayers,
    stackPlan: { width: w, height: h, stack: stacks, recessLayers: Array.from(recessLayers), bundleId: bundle, processId: proc.id, opticalLayers: N, kZoneLayers: palette.kZoneLayers ?? null, pauseInfo: palette.pauseInfo ?? null },
    previewRgba, palette,
    stats: {
      ...stats, meanDeltaE00: stats.meanDeltaE2000, p95DeltaE00: stats.p95DeltaE2000,
      uniqueColors: uniqueOutputColors.size, uniquePaletteEntries: usedCodes.size,
      opaquePixels: errors.length,
    },
    layerStats,
    symmetryNote: 'stack[0] is the viewing-side layer (printed first, face-down)',
  };
}

/** 4-colour solid baseline: Lab k-means++ with a fixed seed. */
export function solveSolid4Image(rgba, w, h, options = {}) {
  if (!rgba || rgba.length < w * h * 4) throw new TypeError('rgba buffer too small for w*h');
  const alphaThreshold = options.alphaThreshold ?? 128;
  const stripWhite = options.removeWhiteBackground ?? options.stripWhiteBackground ?? false;
  const whiteMask = stripWhite ? whiteBackgroundMask(rgba, w, h, options.whiteTolerance ?? 15) : null;

  const colorsMap = new Map();
  const pixelColorKey = new Int32Array(w * h).fill(-1);
  const uniqRgb = [], uniqLab = [], uniqCount = [];
  for (let idx = 0; idx < w * h; idx++) {
    const k = idx * 4;
    if (rgba[k + 3] < alphaThreshold || (whiteMask && whiteMask[idx])) continue;
    const key = (rgba[k] << 16) | (rgba[k + 1] << 8) | rgba[k + 2];
    let ui = colorsMap.get(key);
    if (ui === undefined) {
      ui = uniqRgb.length;
      colorsMap.set(key, ui);
      uniqRgb.push([rgba[k], rgba[k + 1], rgba[k + 2]]);
      uniqLab.push(rgbToLab(uniqRgb[ui]));
      uniqCount.push(0);
    }
    uniqCount[ui]++;
    pixelColorKey[idx] = ui;
  }
  const K = 4;
  const assignments = new Int32Array(w * h).fill(-1);
  const previewRgba = new Uint8ClampedArray(w * h * 4);
  if (!uniqRgb.length) {
    return { width: w, height: h, assignments, paletteRgb: [], previewRgba, centroidsLab: [],
      stats: { meanDeltaE2000: 0, p95DeltaE2000: 0, meanDeltaE00: 0, p95DeltaE00: 0, uniqueColors: 0, opaquePixels: 0 } };
  }
  const rng = mulberry32(options.seed ?? 42);
  const total = uniqCount.reduce((a, v) => a + v, 0);
  const pickWeighted = (weights) => {
    let s = 0; for (const v of weights) s += v;
    if (s <= 0) return Math.floor(rng() * uniqRgb.length);
    let roll = rng() * s;
    for (let i = 0; i < weights.length; i++) { roll -= weights[i]; if (roll <= 0) return i; }
    return weights.length - 1;
  };

  let best = null;
  const restarts = options.restarts ?? 6;
  for (let restart = 0; restart < restarts; restart++) {
    const centersIdx = [pickWeighted(uniqCount)];
    while (centersIdx.length < Math.min(K, uniqRgb.length)) {
      const d2 = uniqLab.map((lab, i) => {
        let m = Infinity;
        for (const ci of centersIdx) m = Math.min(m, labDistance2(lab, uniqLab[ci]) * uniqCount[i]);
        return m;
      });
      centersIdx.push(pickWeighted(d2));
    }
    let centroids = centersIdx.map((i) => uniqLab[i].slice());
    let assign = new Int32Array(uniqRgb.length);
    for (let iter = 0; iter < 60; iter++) {
      let changed = false;
      const sums = centroids.map(() => [0, 0, 0]), cnts = centroids.map(() => 0);
      let cost = 0;
      for (let i = 0; i < uniqRgb.length; i++) {
        let bi = 0, bd = Infinity;
        for (let c = 0; c < centroids.length; c++) {
          const d = labDistance2(uniqLab[i], centroids[c]);
          if (d < bd) { bd = d; bi = c; }
        }
        if (assign[i] !== bi) changed = true;
        assign[i] = bi; cost += bd * uniqCount[i];
        sums[bi][0] += uniqLab[i][0] * uniqCount[i];
        sums[bi][1] += uniqLab[i][1] * uniqCount[i];
        sums[bi][2] += uniqLab[i][2] * uniqCount[i];
        cnts[bi] += uniqCount[i];
      }
      centroids = centroids.map((c, ci) => cnts[ci] ? sums[ci].map((v) => v / cnts[ci]) : c);
      if (!changed) break;
      if (restart === 0 && iter === 59) { /* keep last */ }
      best = best && best.cost <= cost ? best : { cost, centroids: centroids.map((c) => c.slice()), assign: assign.slice() };
    }
    const finalCost = (() => {
      let cost = 0;
      for (let i = 0; i < uniqRgb.length; i++) cost += labDistance2(uniqLab[i], centroids[assign[i]]) * uniqCount[i];
      return cost;
    })();
    if (!best || finalCost < best.cost) best = { cost: finalCost, centroids: centroids.map((c) => c.slice()), assign: assign.slice() };
  }

  // Palette colour per cluster. Default (snapToFilaments): each k-means
  // centroid is snapped to the nearest real Snapmaker filament colour, so
  // the baseline is "the same 4 filaments printed solid, no mixing" - the
  // physically honest 4-colour comparator. Pass {snapToFilaments:false}
  // (or solidPalette:'ideal') for the unconstrained ideal-centroid palette.
  const snap = options.snapToFilaments ?? (options.solidPalette === 'ideal' ? false : true);
  let paletteRgb;
  if (snap) {
    const fils = bundleFilaments(options.bundleId ?? 'cmyw', options.customLut?.filaments);
    const filRgb = fils.map((f) => hexToRgb(f.hex));
    const filLab = filRgb.map(rgbToLab);
    const snapped = [];
    const seenFil = new Set();
    for (const cen of best.centroids) {
      let bi = 0, bd = Infinity;
      filLab.forEach((fl, i) => { const d = labDistance2(cen, fl); if (d < bd) { bd = d; bi = i; } });
      if (!seenFil.has(bi)) { seenFil.add(bi); snapped.push(filRgb[bi].slice()); }
    }
    // Fill any filament no centroid snapped to, so the solid baseline can
    // use all four real filaments (merged-centroid palettes would be a
    // straw-man with fewer than 4 colours).
    filRgb.forEach((rgb) => {
      if (!snapped.some((s) => s[0] === rgb[0] && s[1] === rgb[1] && s[2] === rgb[2])) snapped.push(rgb.slice());
    });
    paletteRgb = snapped;
  } else {
    paletteRgb = best.centroids.map((cen, ci) => {
      let bi = -1, bd = Infinity;
      for (let i = 0; i < uniqRgb.length; i++) {
        if (best.assign[i] !== ci) continue;
        const d = labDistance2(uniqLab[i], cen);
        if (d < bd) { bd = d; bi = i; }
      }
      return bi >= 0 ? uniqRgb[bi].slice() : [128, 128, 128];
    });
  }
  const paletteLab = paletteRgb.map(rgbToLab);
  const errors = [];
  const uniqAssign = new Int32Array(uniqRgb.length).fill(-1);
  for (let idx = 0; idx < w * h; idx++) {
    const ui = pixelColorKey[idx];
    if (ui < 0) continue;
    let ci = uniqAssign[ui];
    if (ci < 0) {
      ci = 0;
      if (snap) {
        let bd = Infinity;
        paletteLab.forEach((pl, pi) => { const d = labDistance2(uniqLab[ui], pl); if (d < bd) { bd = d; ci = pi; } });
      } else ci = best.assign[ui];
      uniqAssign[ui] = ci;
    }
    assignments[idx] = ci;
    const k = idx * 4;
    previewRgba[k] = paletteRgb[ci][0]; previewRgba[k + 1] = paletteRgb[ci][1]; previewRgba[k + 2] = paletteRgb[ci][2]; previewRgba[k + 3] = 255;
    errors.push(deltaE2000(uniqLab[ui], paletteLab[ci]));
  }
  const st = computeStats(errors);
  return {
    width: w, height: h, assignments, paletteRgb, centroidsLab: best.centroids, previewRgba,
    stats: { ...st, meanDeltaE00: st.meanDeltaE2000, p95DeltaE00: st.p95DeltaE2000,
      uniqueColors: new Set(paletteRgb.map((c) => c.join(','))).size, opaquePixels: errors.length },
  };
}

/** Benchmark solid4 vs cmyw vs cmyg vs cmyk_dark vs backlit_cmyw vs zsplit_cmykw (+ shallow5 baseline). */
export function compareBundles(rgba, w, h, options = {}) {
  const solid = solveSolid4Image(rgba, w, h, { ...options, bundleId: 'cmyw' });
  const cmyw = solveOpticalImage(rgba, w, h, { ...options, bundleId: 'cmyw' });
  const cmyg = solveOpticalImage(rgba, w, h, { ...options, bundleId: 'cmyg' });
  const cmykDark = solveOpticalImage(rgba, w, h, { ...options, bundleId: 'cmyk_dark' });
  const backlit = solveOpticalImage(rgba, w, h, { ...options, bundleId: 'backlit_cmyw' });
  const shallow5 = solveOpticalImage(rgba, w, h, { ...options, bundleId: 'cmyw', opticalLayers: 5 });
  const zsplit = solveOpticalImage(rgba, w, h, { ...options, bundleId: 'zsplit_cmykw' });
  // Recommended = best reflective bundle (backlit is a different illumination
  // condition, reported separately). zsplit is stock U1 (1x M600, no LED).
  const reflective = [cmyw, cmyg, cmykDark, zsplit];
  const bestBundle = reflective.reduce((a, b) => (b.stats.meanDeltaE2000 < a.stats.meanDeltaE2000 ? b : a));
  const bestReflectiveBundle = bestBundle.bundleId;
  const recommendedBundle = bestBundle.bundleId;
  const solidMean = solid.stats.meanDeltaE2000;
  const shallowImprovement = shallow5.stats.meanDeltaE2000 > 0
    ? (shallow5.stats.meanDeltaE2000 - cmyw.stats.meanDeltaE2000) / shallow5.stats.meanDeltaE2000 : 0;
  return {
    solid4: { stats: solid.stats, paletteRgb: solid.paletteRgb },
    cmyw: { stats: cmyw.stats, bundleId: 'cmyw' },
    cmyg: { stats: cmyg.stats, bundleId: 'cmyg' },
    cmyk_dark: { stats: cmykDark.stats, bundleId: 'cmyk_dark' },
    backlit_cmyw: { stats: backlit.stats, bundleId: 'backlit_cmyw', transmissiveMode: true },
    shallow5_cmyw: { stats: shallow5.stats, bundleId: 'cmyw', opticalLayers: 5 },
    zsplit_cmykw: { stats: zsplit.stats, bundleId: 'zsplit_cmykw', kZoneLayers: zsplit.kZoneLayers, pauseInfo: zsplit.pauseInfo },
    results: solid4Result(solid, cmyw, cmyg, cmykDark, backlit, shallow5, zsplit),
    recommendedBundle,
    bestReflectiveBundle,
    recommended: bestBundle,
    solidMeanDeltaE2000: solidMean,
    bestMeanDeltaE2000: bestBundle.stats.meanDeltaE2000,
    deepVsShallow: {
      shallow5MeanDeltaE00: shallow5.stats.meanDeltaE2000,
      deep10MeanDeltaE00: cmyw.stats.meanDeltaE2000,
      deltaMeanDeltaE00: shallow5.stats.meanDeltaE2000 - cmyw.stats.meanDeltaE2000,
      improvementRate: shallowImprovement,
      improvementPercent: shallowImprovement * 100,
    },
    improvementRate: solidMean > 0 ? (solidMean - bestBundle.stats.meanDeltaE2000) / solidMean : 0,
    improvementPercent: solidMean > 0 ? ((solidMean - bestBundle.stats.meanDeltaE2000) / solidMean) * 100 : 0,
    solid, cmywResult: cmyw, cmygResult: cmyg,
    cmykDarkResult: cmykDark, backlitResult: backlit, shallow5Result: shallow5, zsplitResult: zsplit,
  };
}
function solid4Result(solid, cmyw, cmyg, cmykDark, backlit, shallow5, zsplit) {
  const r = { solid4: solid.stats, cmyw: cmyw.stats, cmyg: cmyg.stats };
  if (cmykDark) r.cmyk_dark = cmykDark.stats;
  if (backlit) r.backlit_cmyw = backlit.stats;
  if (shallow5) r.shallow5_cmyw = shallow5.stats;
  if (zsplit) r.zsplit_cmykw = zsplit.stats;
  return r;
}

/**
 * Compare Snapmaker U1 tool-changes vs a single-nozzle AMS machine.
 * layerStats: array of per-layer {byToolhead|counts} or {layers:[...]} or an
 * object with totalToolChanges. Counts are ESTIMATES for the AMS side.
 */
export function estimateU1VsSingleNozzle(layerStats, totalDepthMm = 2.4, nozzleMm = 0.4, options = {}) {
  let layers = [];
  let explicitChanges = null;
  if (Array.isArray(layerStats)) layers = layerStats;
  else if (layerStats && Array.isArray(layerStats.layers)) layers = layerStats.layers;
  else if (layerStats && Array.isArray(layerStats.layerStats)) layers = layerStats.layerStats;
  else if (layerStats && isFiniteNum(layerStats.totalToolChanges)) explicitChanges = layerStats.totalToolChanges;
  else if (layerStats && typeof layerStats === 'object') {
    // object keyed by layer index
    layers = Object.values(layerStats).filter((v) => v && typeof v === 'object');
  }

  let totalChanges = 0;
  if (explicitChanges !== null) totalChanges = explicitChanges;
  else {
    let prevLast = -1;
    for (const layer of layers) {
      const counts = layer.byToolhead ?? layer.counts?.byToolhead ??
        (layer.counts ? [layer.counts.T1 || 0, layer.counts.T2 || 0, layer.counts.T3 || 0, layer.counts.T4 || 0] : null);
      if (!counts) continue;
      const present = counts.map((c, i) => (c > 0 ? i : -1)).filter((i) => i >= 0);
      if (!present.length) continue;
      totalChanges += Math.max(0, present.length - 1);
      if (prevLast >= 0 && present[0] !== prevLast) totalChanges += 1;
      prevLast = present[present.length - 1];
    }
  }

  const preset = PROCESS_PRESETS[options.processId] ?? PROCESS_PRESETS.u1_04_color_mixing;
  const u1SwapSec = options.u1SwapTimeSec ?? preset.swapTimeSec ?? 5;
  const amsSwapSec = options.amsSwapTimeSec ?? 90;
  const purgeGPerChange = options.amsPurgeGramsPerChange ?? 1.0; // midpoint of 0.8-1.2 estimate
  const density = 1.24; // g/cm3 PLA-ish, for U1 prime-tower estimate only
  const primeTowerMm3 = options.primeTowerVolume ?? preset.primeTowerVolume ?? 27;
  const u1PurgeGPerChange = (primeTowerMm3 / 1000) * density;

  const u1TimeSec = totalChanges * u1SwapSec;
  const amsTimeSec = totalChanges * amsSwapSec;
  const u1PurgeG = totalChanges * u1PurgeGPerChange;
  const amsPurgeG = totalChanges * purgeGPerChange;
  return {
    estimated: true,
    note: 'AMS swap time (~90s) and purge (0.8-1.2 g/change) are estimates, not measured values.',
    totalToolChanges: totalChanges,
    layerCount: layers.length,
    totalDepthMm, nozzleMm,
    u1: {
      swapTimeSecPerChange: u1SwapSec, totalSwapTimeSec: u1TimeSec,
      primeTowerVolume: primeTowerMm3, estimatedPurgeGrams: u1PurgeG,
      estimatedPurgeGramsPerChange: u1PurgeGPerChange,
    },
    singleNozzleAMS: {
      swapTimeSecPerChange: amsSwapSec, totalSwapTimeSec: amsTimeSec,
      estimatedPurgeGrams: amsPurgeG, estimatedPurgeGramsPerChange: purgeGPerChange,
      purgeRangeGrams: [totalChanges * 0.8, totalChanges * 1.2],
    },
    timeSavedSec: amsTimeSec - u1TimeSec,
    purgeSavedGramsEstimated: amsPurgeG - u1PurgeG,
  };
}

export function layerStatsFromStacks(stacks, opticalLayers) {
  const per = Array.from({ length: opticalLayers }, () => [0, 0, 0, 0]);
  for (const s of stacks) {
    if (!s) continue;
    for (let i = 0; i < opticalLayers; i++) if (s[i] >= 0 && s[i] <= 3) per[i][s[i]]++;
  }
  return per.map((counts, layer) => ({
    layer, byToolhead: counts,
    counts: { T1: counts[0], T2: counts[1], T3: counts[2], T4: counts[3] },
    toolChanges: Math.max(0, counts.filter((c) => c > 0).length - 1),
  }));
}
