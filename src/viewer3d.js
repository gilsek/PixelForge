// PixelForge - Interactive 3D exploded optical stack viewer.
// Pure Canvas 2D + orthographic 3D projection. No external libraries, no imports.
// Accepts both the normalized setData() shape and the raw solveOpticalImage()
// return value (stacks / previewRgba / palette.filaments / recessLayers).

const DEFAULT_FILAMENTS = [
  { id: 'T1', name: 'Cyan',    hex: '#00C3FF' },
  { id: 'T2', name: 'Magenta', hex: '#F54399' },
  { id: 'T3', name: 'Yellow',  hex: '#FAE727' },
  { id: 'T4', name: 'White',   hex: '#F5F4F2' },
];
const FILAMENT_GRAY = { id: 'T4', name: 'Gray', hex: '#9199A4' };

const THEMES = {
  dark:  { bg0: '#111722', bg1: '#0a0e16', grid: 'rgba(148,180,255,0.10)', text: '#dbe7ff', sub: '#8fa3c4', leader: 'rgba(155,190,255,0.75)', labelBg: 'rgba(13,20,34,0.72)', labelEdge: 'rgba(130,170,240,0.35)' },
  light: { bg0: '#f2f5fa', bg1: '#dde5ef', grid: 'rgba(40,70,120,0.12)',  text: '#16233a', sub: '#5b6f8c', leader: 'rgba(45,85,150,0.7)',    labelBg: 'rgba(255,255,255,0.78)', labelEdge: 'rgba(60,100,160,0.35)' },
};

const clamp = (v, lo, hi) => (v < lo ? lo : v > hi ? hi : v);
const lerp = (a, b, t) => a + (b - a) * t;

function hexRgb(hex, fallback = [128, 128, 128]) {
  if (Array.isArray(hex) && hex.length >= 3) return [hex[0] | 0, hex[1] | 0, hex[2] | 0];
  const m = /^#?([0-9a-fA-F]{6}|[0-9a-fA-F]{3})$/.exec(String(hex ?? '').trim());
  if (!m) return fallback.slice();
  let h = m[1];
  if (h.length === 3) h = [...h].map((c) => c + c).join('');
  return [parseInt(h.slice(0, 2), 16), parseInt(h.slice(2, 4), 16), parseInt(h.slice(4, 6), 16)];
}
function shade(rgb, f) {
  return `rgb(${clamp(Math.round(rgb[0] * f), 0, 255)},${clamp(Math.round(rgb[1] * f), 0, 255)},${clamp(Math.round(rgb[2] * f), 0, 255)})`;
}
function rgbaStr(rgb, a) { return `rgba(${rgb[0] | 0},${rgb[1] | 0},${rgb[2] | 0},${a})`; }
function fmtMm(v) { return Number(v).toFixed(2) + 'mm'; }

function makeCanvas(w, h) {
  const c = document.createElement('canvas');
  c.width = Math.max(1, w | 0); c.height = Math.max(1, h | 0);
  const g = c.getContext('2d');
  g.imageSmoothingEnabled = false;
  return c;
}

// ---------------------------------------------------------------------------
// Data normalization: normalized spec OR raw solveOpticalImage() output.
// ---------------------------------------------------------------------------
function normalizeData(raw) {
  if (!raw || typeof raw !== 'object') return null;
  const w = Math.round(raw.width || 0), h = Math.round(raw.height || 0);
  if (!(w > 0 && h > 0)) return null;
  const nPx = w * h;

  let filaments = (raw.filaments || raw.palette?.filaments || []).map((f) => ({ ...f }));
  if (filaments.length < 4) {
    const base = DEFAULT_FILAMENTS.map((f) => ({ ...f }));
    const bundle0 = String(raw.bundleId || raw.bundle || '').toLowerCase();
    if (bundle0.includes('cmyg') || bundle0.includes('gray') || bundle0.includes('grey')) base[3] = { ...FILAMENT_GRAY };
    for (let i = 0; i < filaments.length; i++) base[i] = { ...base[i], ...filaments[i] };
    filaments = base;
  }
  const bundleRaw0 = String(raw.bundleId || raw.bundle || (raw.stackPlan && raw.stackPlan.bundleId) || '').toLowerCase();
  const isZSplit0 = bundleRaw0.includes('zsplit');
  filaments = filaments.slice(0, isZSplit0 ? 5 : 4);
  while (filaments.length < 4) filaments.push({ ...DEFAULT_FILAMENTS[filaments.length] });
  if (isZSplit0 && filaments.length < 5) filaments.push({ id: 'T4', name: 'Black', hex: '#181A1F' });
  const kZoneLayers = isZSplit0 ? clamp(Math.round(raw.kZoneLayers ?? raw.zoneLayers ?? (raw.stackPlan && raw.stackPlan.kZoneLayers) ?? (raw.pauseInfo && raw.pauseInfo.pauseAfterLayer) ?? 1) || 1, 1, 99) : null;
  const pauseInfo = isZSplit0 ? (raw.pauseInfo || (raw.stackPlan && raw.stackPlan.pauseInfo) || {
    enabled: true, toolhead: 'T4', fromFilament: 'Matte Black (K)',
    toFilament: 'Full Spectrum White (34266)', pauseAfterLayer: kZoneLayers,
    pauseBeforeLayer: kZoneLayers + 1,
    pauseZMm: +(kZoneLayers * (Number(raw.layerHeightMm || raw.layerHeight) || 0.10)).toFixed(2),
  }) : null;

  // Optical layers as Int8Array per layer (tool 0..3, -1 void/recess, -2 empty pixel).
  let layers = null;
  let opticalCount = 0;
  if (Array.isArray(raw.layers) && raw.layers.length) {
    layers = raw.layers.map((l) => {
      if (l && l.length >= nPx) return Int8Array.from(l.subarray ? l.subarray(0, nPx) : l);
      const a = new Int8Array(nPx).fill(-2);
      if (l) for (let i = 0; i < Math.min(nPx, l.length); i++) a[i] = l[i];
      return a;
    });
    opticalCount = layers.length;
  } else if (Array.isArray(raw.stacks)) {
    opticalCount = Math.max(0, raw.opticalLayers || raw.opticalCount ||
      (raw.stacks.find((s) => s && s.length) || []).length || 0);
    layers = Array.from({ length: opticalCount }, () => new Int8Array(nPx).fill(-2));
    for (let p = 0; p < nPx; p++) {
      const s = raw.stacks[p];
      if (!s) continue;
      for (let li = 0; li < opticalCount; li++) layers[li][p] = (s[li] === undefined ? -1 : s[li]);
    }
  }
  if (!layers || !opticalCount) return null;
  if (typeof raw.opticalCount === 'number' && raw.opticalCount > 0) {
    opticalCount = clamp(Math.round(raw.opticalCount), 1, layers.length);
  }

  const mask = new Uint8Array(nPx);
  for (let p = 0; p < nPx; p++) {
    for (let li = 0; li < opticalCount; li++) if (layers[li][p] >= -1) { mask[p] = 1; break; }
  }
  // If mask still empty (e.g. layers use -1 for empty), fall back to composite alpha.
  const comp = raw.compositeRgba || raw.previewRgba || raw.composite || raw.preview || null;
  if (!mask.some(Boolean) && comp && comp.length >= nPx * 4) {
    for (let p = 0; p < nPx; p++) if (comp[p * 4 + 3] >= 128) mask[p] = 1;
  }

  let recess = null;
  if (raw.recessLayers && raw.recessLayers.length >= nPx) recess = Uint8Array.from(raw.recessLayers.subarray ? raw.recessLayers.subarray(0, nPx) : raw.recessLayers);
  else if (Array.isArray(raw.recessLayers)) recess = Uint8Array.from(raw.recessLayers.slice(0, nPx));

  const layerHeightMm = raw.layerHeightMm || raw.layerHeight ||
    (Array.isArray(raw.zLevels) && raw.zLevels[0] ? zRangeOf(raw.zLevels[0]) : null)?.[1] || 0.10;
  const reflectorMm = raw.reflectorHeightMm || raw.reflectorHeight || 0.40;

  return {
    width: w, height: h,
    layers: layers.slice(0, opticalCount), opticalCount,
    filaments, mask, recessLayers: recess,
    bundleId: raw.bundleId || raw.bundle || (String(filaments[3].name).toLowerCase().includes('gray') ? 'cmyg' : 'cmyw'),
    faceDown: raw.faceDown !== undefined ? !!raw.faceDown : true,
    zLevels: Array.isArray(raw.zLevels) ? raw.zLevels : null,
    layerHeightMm: Number(layerHeightMm) || 0.10,
    reflectorHeightMm: Number(reflectorMm) || 0.40,
    backingHeightMm: Number(raw.backingHeightMm || raw.backingHeight) || (raw.totalDepthMm ? Math.max(0.1, Number(raw.totalDepthMm) - opticalCount * (Number(layerHeightMm) || 0.10) - (Number(reflectorMm) || 0.40)) : 1.10),
    compositeRgba: comp && comp.length >= nPx * 4 ? comp : null,
    toolSwaps: raw.toolSwaps ?? raw.stats ?? null,
    isZSplit: isZSplit0, kZoneLayers, pauseInfo,
  };
}
function zRangeOf(z) {
  if (Array.isArray(z)) return [Number(z[0]) || 0, Number(z[1]) || 0];
  if (z && typeof z === 'object') {
    const a = z.z0 ?? z.min ?? z.start ?? z.from ?? z.bottom;
    const b = z.z1 ?? z.max ?? z.end ?? z.to ?? z.top;
    if (a !== undefined || b !== undefined) return [Number(a) || 0, Number(b) || 0];
  }
  return null;
}

// ---------------------------------------------------------------------------
export function createExplodedViewer(canvas, viewerOptions = {}) {
  if (!canvas || typeof canvas.getContext !== 'function') throw new TypeError('createExplodedViewer: canvas required');
  const ctx = canvas.getContext('2d');

  const state = {
    yaw: -0.62, pitch: 0.44, zoom: 1.32,
    explode: 0.55,
    activeLayer: -1,       // -1 | 0..N-1 | 'reflector' | 'backing'
    toolFilter: -1,        // -1 | 0..3
    showComposite: !!viewerOptions.showComposite,
    theme: THEMES.dark,
    data: null,            // normalized
    slabs: [],             // built bottom-up render slabs
    filteredCache: new Map(),
    cssW: 0, cssH: 0, dpr: 1,
    destroyed: false,
  };

  // ---- slab canvases -------------------------------------------------------
  function slabCanvasFor(slab) {
    const d = state.data;
    if (!d) return null;
    const { width: w, height: h } = d;
    const c = makeCanvas(w, h);
    const g = c.getContext('2d');
    g.imageSmoothingEnabled = false;
    const img = g.createImageData(w, h);
    const px = img.data;
    const filRgb = d.filaments.map((f) => hexRgb(f.hex));
    const t4 = filRgb[3];

    if (slab.kind === 'optical') {
      const layer = d.layers[slab.index];
      const rec = d.recessLayers;
      for (let p = 0; p < w * h; p++) {
        if (!d.mask[p]) continue;
        const t = layer[p];
        const k = p * 4;
        if (t >= 0 && t <= 4) {
          const rgb = (d.isZSplit && t === 4) ? [24, 26, 31] : (d.isZSplit && t === 3) ? [245, 244, 242] : filRgb[t];
          if (!rgb) continue;
          px[k] = rgb[0]; px[k + 1] = rgb[1]; px[k + 2] = rgb[2]; px[k + 3] = 255;
        } else { // void / micro-recess groove: dark translucent glass
          px[k] = 18; px[k + 1] = 30; px[k + 2] = 44; px[k + 3] = 110;
        }
      }
    } else if (slab.kind === 'reflector' || slab.kind === 'backing') {
      // Uniform frost white (#dde3ec): no checker / rib pattern, so no
      // vertical-stripe artifacts on the top face.
      for (let p = 0; p < w * h; p++) {
        if (!d.mask[p]) continue;
        const k = p * 4;
        px[k] = 221; px[k + 1] = 227; px[k + 2] = 236; px[k + 3] = 255;
      }
    } else if (slab.kind === 'composite') {
      if (d.compositeRgba) {
        for (let p = 0; p < w * h; p++) {
          if (!d.mask[p]) continue;
          const k = p * 4;
          px[k] = d.compositeRgba[k]; px[k + 1] = d.compositeRgba[k + 1];
          px[k + 2] = d.compositeRgba[k + 2]; px[k + 3] = 255;
        }
      }
    }
    g.putImageData(img, 0, 0);
    // Zone A black (T4A K, stack index 4): bright 1px boundary highlight so the
    // near-black layer stays visible against the dark viewer background.
    if (d.isZSplit && slab.kind === 'optical' && d.kZoneLayers && slab.index < d.kZoneLayers) {
      const layer = d.layers[slab.index];
      for (let y = 0; y < h; y++) for (let x = 0; x < w; x++) {
        const p = y * w + x;
        if (layer[p] !== 4) continue;
        const edge = x === 0 || y === 0 || x === w - 1 || y === h - 1 ||
          layer[p - 1] !== 4 || layer[p + 1] !== 4 || layer[p - w] !== 4 || layer[p + w] !== 4;
        if (edge) { const k = p * 4; px[k] = 128; px[k + 1] = 138; px[k + 2] = 155; }
      }
      g.putImageData(img, 0, 0);
    }
    return c;
  }

  function filteredCanvasFor(slab) {
    const key = `${slab.kind}:${slab.index}:${state.toolFilter}`;
    if (state.filteredCache.has(key)) return state.filteredCache.get(key);
    const src = slab.canvas;
    const c = makeCanvas(src.width, src.height);
    const g = c.getContext('2d');
    g.imageSmoothingEnabled = false;
    g.drawImage(src, 0, 0);
    if (slab.kind === 'optical' && state.toolFilter >= 0) {
      // Dim pixels that are not the selected toolhead (keep ghost context).
      const img = g.getImageData(0, 0, c.width, c.height);
      const px = img.data;
      const d = state.data;
      const layer = d.layers[slab.index];
      for (let p = 0; p < px.length / 4; p++) {
        const isT4Hit = state.toolFilter === 3 && d.isZSplit && layer[p] === 4;
        if (!isT4Hit && layer[p] !== state.toolFilter && px[p * 4 + 3] > 0) px[p * 4 + 3] = Math.round(px[p * 4 + 3] * 0.14);
      }
      g.putImageData(img, 0, 0);
    }
    state.filteredCache.set(key, c);
    return c;
  }

  function peiCanvas() {
    const S = 512;
    const c = makeCanvas(S, S);
    const g = c.getContext('2d');
    g.imageSmoothingEnabled = false;
    g.fillStyle = 'rgba(46,58,78,0.55)';
    g.fillRect(0, 0, S, S);
    // Snapmaker-style textured PEI: 27mm cells over 270mm + fine hatch.
    const cell = S / 10;
    g.strokeStyle = 'rgba(190,215,255,0.35)';
    g.lineWidth = 1;
    for (let i = 0; i <= S; i += cell) {
      g.beginPath(); g.moveTo(i + 0.5, 0); g.lineTo(i + 0.5, S); g.stroke();
      g.beginPath(); g.moveTo(0, i + 0.5); g.lineTo(S, i + 0.5); g.stroke();
    }
    g.strokeStyle = 'rgba(160,190,235,0.13)';
    const fine = cell / 3;
    for (let i = fine; i < S; i += fine) {
      g.beginPath(); g.moveTo(i + 0.5, 0); g.lineTo(i + 0.5, S); g.stroke();
      g.beginPath(); g.moveTo(0, i + 0.5); g.lineTo(S, i + 0.5); g.stroke();
    }
    g.strokeStyle = 'rgba(220,238,255,0.55)';
    g.lineWidth = 3;
    g.strokeRect(1.5, 1.5, S - 3, S - 3);
    return c;
  }
  const peiTex = peiCanvas();

  // ---- slab model ----------------------------------------------------------
  function buildSlabs() {
    const d = state.data;
    state.slabs = [];
    state.filteredCache.clear();
    if (!d) return;
    const lh = d.layerHeightMm;
    const t4name = d.filaments[3].name || 'White';

    const mk = (kind, index, label, sub, thickUnits, edgeRgb) => ({
      kind, index, label, sub, thick: thickUnits, edgeRgb,
      zBot: 0, zTop: 0, canvas: slabCanvasFor({ kind, index }),
    });
    const optical = [];
    for (let i = 0; i < d.opticalCount; i++) {
      let z0 = i * lh, z1 = (i + 1) * lh;
      if (d.zLevels && d.zLevels[i]) { const r = zRangeOf(d.zLevels[i]); if (r) [z0, z1] = r; }
      optical.push(mk('optical', i, `L${i + 1}`, `${fmtMm(z0)}–${fmtMm(z1)}`, 1, hexRgb(d.filaments[0]?.hex)));
    }
    const rIdx = d.opticalCount;
    let rz0 = d.opticalCount * lh, rz1 = rz0 + d.reflectorHeightMm;
    if (d.zLevels && d.zLevels[rIdx]) { const r = zRangeOf(d.zLevels[rIdx]); if (r) [rz0, rz1] = r; }
    const bid = String(d.bundleId).toLowerCase();
    const t4Short = bid.includes('cmyk_dark') ? 'K' : (bid.includes('cmyg') || String(t4name).toLowerCase().includes('gray')) ? 'G' : 'W';
    const reflector = mk('reflector', -1, `Reflector (T4 ${t4Short})`, `${rz0.toFixed(2)}–${rz1.toFixed(2)}mm`, 4, hexRgb(d.filaments[3].hex));
    const bIdx = d.opticalCount + 1;
    let bz0 = rz1, bz1 = bz0 + d.backingHeightMm;
    if (d.zLevels && d.zLevels[bIdx]) { const r = zRangeOf(d.zLevels[bIdx]); if (r) [bz0, bz1] = r; }
    reflector.sub = `${rz0.toFixed(2)}–${rz1.toFixed(2)}mm`;
    const backing = mk('backing', -1, 'Backing (T4)', `${fmtMm(bz0)}–${fmtMm(bz1)}`, 4, [221, 227, 236]);

    // Bottom-up order. Face-down: L1 sits on the PEI (printed first, flipped to view).
    const ordered = d.faceDown
      ? [...optical, reflector, backing]
      : [backing, reflector, ...optical.slice().reverse()];

    const gapU = state.explode * 12; // optical-thickness units per interface at full explode
    let z = 0;
    ordered.forEach((s, i) => {
      if (i > 0) z += gapU * 0.55;
      s.zBot = z; s.zTop = z + s.thick;
      z = s.zTop;
      state.slabs.push(s);
    });

    if (d.faceDown) {
      state.slabs.unshift({
        kind: 'pei', index: -1, label: 'PEI Bed (Viewing Face)', sub: 'Smooth PEI · 270×270mm',
        thick: 1.6, edgeRgb: [120, 145, 185], canvas: peiTex, scaleXY: 1.22,
        zBot: -state.explode * 6 - 1.6, zTop: -state.explode * 6,
      });
    }
    if (state.showComposite && d.compositeRgba) {
      const top = state.slabs[state.slabs.length - 1];
      const comp = mk('composite', -1, 'Simulated Front Composite', 'Composite preview', 0.6, [94, 209, 255]);
      comp.zBot = top.zTop + state.explode * 12 * 0.55 + 2;
      comp.zTop = comp.zBot + comp.thick;
      comp.hologram = true;
      state.slabs.push(comp);
    }
  }

  // ---- projection ----------------------------------------------------------
  function projectRaw(x, y, z) {
    const cy = Math.cos(state.yaw), sy = Math.sin(state.yaw);
    const cp = Math.cos(state.pitch), sp = Math.sin(state.pitch);
    const xr = x * cy - y * sy;
    const yd = x * sy + y * cy;
    return { x: xr, y: yd * sp - z * cp, depth: yd * cp + z * sp };
  }

  function slabCorners(s) {
    const d = state.data;
    const sc = s.scaleXY || 1;
    const hw = (d.width * sc) / 2, hh = (d.height * sc) / 2;
    const pts = [];
    for (const z of [s.zBot, s.zTop]) {
      pts.push(projectRaw(-hw, -hh, z), projectRaw(hw, -hh, z),
               projectRaw(hw, hh, z), projectRaw(-hw, hh, z));
    }
    return pts;
  }

  function fitTransform(boundsW, boundsH, reserveRight) {
    const W = Math.max(50, state.cssW), H = Math.max(50, state.cssH);
    const availW = Math.max(60, W - reserveRight - 36);
    const availH = Math.max(60, H - 84);
    const s = state.zoom * Math.min(availW / Math.max(1, boundsW), availH / Math.max(1, boundsH));
    return {
      s,
      cx: 18 + availW / 2 - 0, // bounds already centered at raw origin
      cy: 52 + availH / 2,
    };
  }

  function computeFit() {
    const d = state.data;
    let pts = [];
    if (d && state.slabs.length) {
      for (const s of state.slabs) pts.push(...slabCorners(s));
    } else {
      const hw = 60, hh = 45;
      for (const z of [0, 18, 36]) pts.push(
        projectRaw(-hw, -hh, z), projectRaw(hw, -hh, z), projectRaw(hw, hh, z), projectRaw(-hw, hh, z));
    }
    let minX = Infinity, maxX = -Infinity, minY = Infinity, maxY = -Infinity;
    for (const p of pts) {
      minX = Math.min(minX, p.x); maxX = Math.max(maxX, p.x);
      minY = Math.min(minY, p.y); maxY = Math.max(maxY, p.y);
    }
    const reserveRight = d ? 252 : 0;
    const fit = fitTransform(Math.max(1, maxX - minX), Math.max(1, maxY - minY), reserveRight);
    fit.minX = minX; fit.minY = minY;
    fit.P = (x, y, z) => {
      const p = projectRaw(x, y, z);
      return { x: fit.cx + (p.x - (minX + maxX) / 2) * fit.s, y: fit.cy + (p.y - (minY + maxY) / 2) * fit.s, depth: p.depth };
    };
    return fit;
  }

  // ---- drawing -------------------------------------------------------------
  function slabAlpha(s) {
    const a = state.activeLayer;
    let alpha = 1;
    // Frosted translucency for Reflector/Backing in full view; opaque when solo-selected.
    if (s.kind === 'reflector' || s.kind === 'backing') {
      alpha = a === s.kind ? 0.92 : (a === -1 ? 0.34 : alpha);
    }
    if (a !== -1) {
      const hit = (s.kind === 'optical' && a === s.index) ||
        (s.kind === 'reflector' && a === 'reflector') ||
        (s.kind === 'backing' && a === 'backing');
      if (!hit && s.kind !== 'pei') alpha = 0.22;
      else if (s.kind === 'pei') alpha = 0.5;
    }
    if (state.toolFilter >= 0) {
      if (s.kind === 'reflector' || s.kind === 'backing') alpha *= (state.toolFilter === 3 || state.toolFilter === 4 ? 1 : 0.3);
    }
    return alpha;
  }

  function drawSlab(s, fit) {
    const d = state.data;
    const sc = s.scaleXY || 1;
    const hw = (d.width * sc) / 2, hh = (d.height * sc) / 2;
    const P = fit.P;
    const cTL = P(-hw, -hh, s.zTop), cTR = P(hw, -hh, s.zTop), cBR = P(hw, hh, s.zTop), cBL = P(-hw, hh, s.zTop);
    const alpha = slabAlpha(s);

    const isBoxSlab = s.kind === 'pei' || s.hologram;
    // drop shadow (screen-space offset silhouette) — PEI plate only; full-rect
    // shadows/outlines on optical slabs read as stacked wireframe boxes.
    if (isBoxSlab) { ctx.save();
    ctx.globalAlpha = 0.16 * alpha;
    ctx.fillStyle = '#000';
    ctx.beginPath();
    const ox = 7 * fit.s * 0.14 + 6, oy = 10 * fit.s * 0.14 + 8;
    for (const [i, p] of [cTL, cTR, cBR, cBL].entries()) {
      if (i === 0) ctx.moveTo(p.x + ox, p.y + oy); else ctx.lineTo(p.x + ox, p.y + oy);
    }
    ctx.closePath(); ctx.fill();
    ctx.restore(); }

    // side faces (thickness): PEI plate only — full-rect skirts on optical
    // slabs formed the stacked wireframe boxes and stripe artifacts.
    if (isBoxSlab) {
    const bTL = P(-hw, -hh, s.zBot), bTR = P(hw, -hh, s.zBot), bBR = P(hw, hh, s.zBot), bBL = P(-hw, hh, s.zBot);
    const faces = [
      { quad: [cBL, cBR, bBR, bBL], f: 0.62 }, // south (y=+hh)
      { quad: [cTR, cBR, bBR, bTR], f: 0.78 }, // east  (x=+hw)
      { quad: [cTL, cTR, bTR, bTL], f: 0.5 },  // north
      { quad: [cTL, cBL, bBL, bTL], f: 0.7 },  // west
    ];
    // visible if its outward normal faces viewer: use screen-space winding/depth heuristic
    ctx.save();
    ctx.globalAlpha = alpha;
    for (const fc of faces) {
      const [a2, b2, c2, d2] = fc.quad;
      // normal z of cross(b-a, d-a) in screen space correlates with facing for these quads
      const nz = (b2.x - a2.x) * (d2.y - a2.y) - (b2.y - a2.y) * (d2.x - a2.x);
      if (nz <= 0) continue;
      ctx.fillStyle = shade(s.edgeRgb || [90, 100, 120], fc.f);
      ctx.beginPath();
      ctx.moveTo(a2.x, a2.y); ctx.lineTo(b2.x, b2.y); ctx.lineTo(c2.x, c2.y); ctx.lineTo(d2.x, d2.y);
      ctx.closePath(); ctx.fill();
    }
    ctx.restore(); }

    // top face via affine transform (single clean drawImage from the offscreen
    // slab canvas, smoothing off — no overlapping skirt repainting the top)
    ctx.save();
    ctx.globalAlpha = s.hologram ? 0.82 * alpha : alpha;
    const src = (state.toolFilter >= 0 && s.kind === 'optical' && s.canvas) ? filteredCanvasFor(s) : s.canvas;
    if (src) {
      const u = { x: (cTR.x - cTL.x) / d.width, y: (cTR.y - cTL.y) / d.width };
      const v = { x: (cBL.x - cTL.x) / d.height, y: (cBL.y - cTL.y) / d.height };
      // u/v computed per-image-pixel from the full-width corners but src maps the
      // (scaled) slab; normalize by canvas pixels instead for PEI scaling:
      const ux = (cTR.x - cTL.x) / src.width, uy = (cTR.y - cTL.y) / src.width;
      const vx = (cBL.x - cTL.x) / src.height, vy = (cBL.y - cTL.y) / src.height;
      void u; void v;
      ctx.setTransform(state.dpr * ux, state.dpr * uy, state.dpr * vx, state.dpr * vy,
        state.dpr * cTL.x, state.dpr * cTL.y);
      ctx.imageSmoothingEnabled = false;
      ctx.drawImage(src, 0, 0, src.width, src.height);
    }
    ctx.restore();

    // top outline + hologram sheen — PEI / hologram only (no per-layer boxes)
    if (!isBoxSlab) return;
    ctx.save();
    ctx.globalAlpha = alpha;
    ctx.strokeStyle = s.hologram ? 'rgba(94,209,255,0.95)' : 'rgba(10,16,28,0.18)';
    ctx.lineWidth = s.hologram ? 1.6 : 1;
    ctx.setTransform(state.dpr, 0, 0, state.dpr, 0, 0);
    ctx.beginPath();
    ctx.moveTo(cTL.x, cTL.y); ctx.lineTo(cTR.x, cTL.y); ctx.lineTo(cBR.x, cBR.y); ctx.lineTo(cBL.x, cBL.y);
    ctx.closePath(); ctx.stroke();
    if (s.hologram) {
      ctx.fillStyle = 'rgba(94,209,255,0.07)';
      ctx.fill();
    }
    ctx.restore();
  }

  function drawLabels(fit) {
    const d = state.data;
    if (!d || !state.slabs.length) return;
    const items = [];
    for (const s of state.slabs) {
      const pts = slabCorners(s);
      // anchor: rightmost top-face corner
      const sc = s.scaleXY || 1;
      const hw = (d.width * sc) / 2, hh = (d.height * sc) / 2;
      const top = [fit.P(-hw, -hh, s.zTop), fit.P(hw, -hh, s.zTop), fit.P(hw, hh, s.zTop), fit.P(-hw, hh, s.zTop)];
      let anchor = top[0];
      for (const p of top) if (p.x > anchor.x) anchor = p;
      const text = s.sub ? `${s.label} · ${s.sub}` : s.label;
      const isActive = (s.kind === 'optical' && state.activeLayer === s.index) || state.activeLayer === s.kind;
      // Crowded stacks (>=9 optical layers): label only L1, L5, L10 (+active) to avoid overlap.
      // NOTE: must `continue`, not `return` — returning here aborted every
      // remaining right-side callout (Reflector/Backing/PEI) at 10 layers.
      if (s.kind === 'optical' && d.opticalCount >= 9) {
        const keep = new Set([0, 4, d.opticalCount - 1]);
        if (d.isZSplit && d.kZoneLayers) { keep.add(d.kZoneLayers - 1); keep.add(d.kZoneLayers); }
        if (!keep.has(s.index) && !isActive) continue;
      }
      items.push({ s, anchor, text, isActive, alpha: slabAlpha(s) });
    }
    items.sort((a, b) => a.anchor.y - b.anchor.y);
    const labelX = state.cssW - 236;
    const minGap = 17;
    let prevY = -Infinity;
    for (const it of items) {
      it.ly = clamp(Math.max(it.anchor.y, prevY + minGap), 34, state.cssH - 30);
      prevY = it.ly;
      it.fade = clamp(1 - Math.abs(it.ly - it.anchor.y) / 220, 0.35, 1);
    }
    const th = state.theme;
    ctx.save();
    ctx.font = '11px system-ui, -apple-system, "Segoe UI", sans-serif';
    for (const it of items) {
      const a = clamp(it.alpha, 0.25, 1) * it.fade;
      const active = it.isActive && state.activeLayer !== -1;
      ctx.globalAlpha = a;
      const tw = ctx.measureText(it.text).width;
      const lx = Math.min(labelX, Math.max(8, state.cssW - tw - 20));
      // leader: horizontal from anchor, elbow, horizontal to label
      const midX = it.anchor.x + 14;
      ctx.strokeStyle = active ? '#5ed1ff' : th.leader;
      ctx.lineWidth = active ? 1.6 : 1;
      ctx.beginPath();
      ctx.moveTo(it.anchor.x, it.anchor.y);
      ctx.lineTo(it.anchor.x + 10, it.anchor.y);
      ctx.lineTo(it.anchor.x + 10, it.ly);
      ctx.lineTo(lx - 6, it.ly);
      ctx.stroke();
      ctx.fillStyle = th.labelBg;
      ctx.fillRect(lx - 4, it.ly - 10, tw + 12, 17);
      ctx.strokeStyle = active ? '#5ed1ff' : th.labelEdge;
      ctx.strokeRect(lx - 4, it.ly - 10, tw + 12, 17);
      ctx.fillStyle = active ? '#7ddcff' : th.text;
      ctx.textBaseline = 'middle';
      ctx.fillText(it.text, lx + 2, it.ly - 1);
    }
    ctx.restore();
  }

  function drawPausePlane(fit, phase) {
    const d = state.data;
    if (!d || !d.isZSplit || !d.pauseInfo || !d.kZoneLayers) return;
    const k = d.kZoneLayers;
    const slabA = state.slabs.find((s) => s.kind === 'optical' && s.index === k - 1);
    const slabB = state.slabs.find((s) => s.kind === 'optical' && s.index === k);
    if (!slabA || !slabB) return;
    const zMid = (slabA.zTop + slabB.zBot) / 2;
    const P = fit.P;
    // Compact plane: silhouette mask bounding box (+3px margin), not full frame.
    if (!state._bboxFor || state._bboxFor !== d.mask) {
      let bx0 = d.width, by0 = d.height, bx1 = -1, by1 = -1;
      for (let y = 0; y < d.height; y++) for (let x = 0; x < d.width; x++) {
        if (!d.mask[y * d.width + x]) continue;
        if (x < bx0) bx0 = x; if (x > bx1) bx1 = x;
        if (y < by0) by0 = y; if (y > by1) by1 = y;
      }
      state._bboxFor = d.mask;
      state._bbox = bx1 >= 0 ? [Math.max(0, bx0 - 3), Math.max(0, by0 - 3), Math.min(d.width - 1, bx1 + 3), Math.min(d.height - 1, by1 + 3)] : null;
    }
    const bb = state._bbox;
    if (!bb) return;
    const wx = (px) => px - d.width / 2, wy = (py) => py - d.height / 2;
    const corners = [P(wx(bb[0]), wy(bb[1]), zMid), P(wx(bb[2]), wy(bb[1]), zMid), P(wx(bb[2]), wy(bb[3]), zMid), P(wx(bb[0]), wy(bb[3]), zMid)];
    const pauseZ = Number(d.pauseInfo.pauseZMm ?? k * d.layerHeightMm) || k * d.layerHeightMm;
    const label = `M600 Pause (${pauseZ.toFixed(2)}mm) · Swap T4: K \u2192 W`;
    ctx.save();
    ctx.beginPath();
    corners.forEach((p, i) => (i ? ctx.lineTo(p.x, p.y) : ctx.moveTo(p.x, p.y)));
    ctx.closePath();
    if (phase !== 'callout') { ctx.fillStyle = 'rgba(250, 204, 21, 0.16)';
    ctx.fill();
    ctx.setLineDash([7, 5]);
    ctx.strokeStyle = 'rgba(250, 204, 21, 0.45)';
    ctx.lineWidth = 1.6;
    ctx.stroke();
    ctx.setLineDash([]);
    }
    if (phase !== 'callout') { ctx.restore(); return; }
    // Right-side HUD callout (drawn AFTER slab labels so nothing paints over it), clamped fully inside the canvas (no right clipping).
    ctx.font = '600 11px system-ui, -apple-system, "Segoe UI", sans-serif';
    const tw = ctx.measureText(label).width;
    let anchor = corners[0];
    for (const p of corners) if (p.x > anchor.x) anchor = p;
    const boxW = tw + 14, boxH = 19;
    const lx = Math.max(8, Math.min(state.cssW - 14 - boxW, state.cssW - boxW - 10));
    const ly = clamp(54, 30, Math.max(30, state.cssH - boxH - 8));
    ctx.strokeStyle = 'rgba(250, 204, 21, 0.9)';
    ctx.lineWidth = 1.2;
    ctx.beginPath();
    ctx.moveTo(anchor.x, anchor.y);
    ctx.lineTo(anchor.x + 10, anchor.y);
    ctx.lineTo(anchor.x + 10, ly + boxH / 2);
    ctx.lineTo(lx - 4, ly + boxH / 2);
    ctx.stroke();
    ctx.fillStyle = 'rgba(32, 26, 8, 0.88)';
    ctx.fillRect(lx, ly, boxW, boxH);
    ctx.strokeStyle = 'rgba(250, 204, 21, 0.95)';
    ctx.strokeRect(lx, ly, boxW, boxH);
    ctx.fillStyle = '#fde68a';
    ctx.textBaseline = 'middle'; ctx.textAlign = 'left';
    ctx.fillText(label, lx + 7, ly + boxH / 2 + 0.5);
    ctx.restore();
  }

  function drawEmpty(fit) {
    const th = state.theme;
    const P = fit.P;
    ctx.save();
    ctx.strokeStyle = th.grid;
    ctx.lineWidth = 1;
    const hw = 62, hh = 48;
    for (let i = -6; i <= 6; i++) {
      const x = (i / 6) * hw, y = (i / 6) * hh;
      let a = P(x, -hh, 0), b = P(x, hh, 0);
      ctx.beginPath(); ctx.moveTo(a.x, a.y); ctx.lineTo(b.x, b.y); ctx.stroke();
      a = P(-hw, y, 0); b = P(hw, y, 0);
      ctx.beginPath(); ctx.moveTo(a.x, a.y); ctx.lineTo(b.x, b.y); ctx.stroke();
    }
    // ghost wireframe slabs
    ctx.strokeStyle = 'rgba(130,170,240,0.18)';
    for (let li = 0; li < 5; li++) {
      const z = li * 9;
      const pts = [P(-hw, -hh, z), P(hw, -hh, z), P(hw, hh, z), P(-hw, hh, z)];
      ctx.beginPath();
      pts.forEach((p, i) => (i ? ctx.lineTo(p.x, p.y) : ctx.moveTo(p.x, p.y)));
      ctx.closePath(); ctx.stroke();
    }
    ctx.fillStyle = th.sub;
    ctx.font = '13px system-ui, sans-serif';
    ctx.textAlign = 'center'; ctx.textBaseline = 'middle';
    ctx.fillText('Load data to display the exploded optical stack', state.cssW / 2, state.cssH - 34);
    ctx.restore();
  }

  function drawGroundGrid(fit) {
    const d = state.data;
    if (!d) return;
    const th = state.theme;
    const P = fit.P;
    const sc = 1.45;
    const hw = (d.width * sc) / 2, hh = (d.height * sc) / 2;
    ctx.save();
    ctx.strokeStyle = th.grid;
    ctx.lineWidth = 1;
    const N = 12;
    for (let i = 0; i <= N; i++) {
      const x = -hw + (2 * hw * i) / N, y = -hh + (2 * hh * i) / N;
      let a = P(x, -hh, -2), b = P(x, hh, -2);
      ctx.beginPath(); ctx.moveTo(a.x, a.y); ctx.lineTo(b.x, b.y); ctx.stroke();
      a = P(-hw, y, -2); b = P(hw, y, -2);
      ctx.beginPath(); ctx.moveTo(a.x, a.y); ctx.lineTo(b.x, b.y); ctx.stroke();
    }
    ctx.restore();
  }

  let raf = 0;
  function render() {
    if (state.destroyed) return;
    const W = state.cssW, H = state.cssH;
    if (!(W > 0 && H > 0)) return;
    ctx.setTransform(state.dpr, 0, 0, state.dpr, 0, 0);
    ctx.imageSmoothingEnabled = false;
    const th = state.theme;
    const grad = ctx.createLinearGradient(0, 0, 0, H);
    grad.addColorStop(0, th.bg0); grad.addColorStop(1, th.bg1);
    ctx.fillStyle = grad;
    ctx.fillRect(0, 0, W, H);

    const fit = computeFit();
    drawGroundGrid(fit);

    if (state.data && state.slabs.length) {
      const sorted = state.slabs
        .map((s) => ({ s, depth: projectRaw(0, 0, (s.zBot + s.zTop) / 2).depth }))
        .sort((a, b) => a.depth - b.depth);
      let pauseDrawn = false;
      const kPause = state.data.isZSplit && state.data.kZoneLayers ? state.data.kZoneLayers : -1;
      for (const { s } of sorted) {
        drawSlab(s, fit);
        // Painter's order: pause plane immediately after Zone A last layer
        // (index k-1), before Zone B first layer and everything above it.
        if (!pauseDrawn && kPause > 0 && s.kind === 'optical' && s.index === kPause - 1) {
          drawPausePlane(fit, 'plane');
          pauseDrawn = true;
        }
      }
      if (!pauseDrawn && kPause > 0) drawPausePlane(fit, 'plane');
      drawLabels(fit);
      drawPausePlane(fit, 'callout');
    } else {
      drawEmpty(fit);
    }

    // HUD title / hints
    ctx.save();
    ctx.textAlign = 'left'; ctx.textBaseline = 'top';
    ctx.fillStyle = th.text;
    ctx.font = '600 13px system-ui, sans-serif';
    const d = state.data;
    ctx.fillText(d ? `Exploded Optical Stack · ${d.width}×${d.height}px` : 'Exploded Optical Stack', 16, 14);
    ctx.fillStyle = th.sub;
    ctx.font = '11px system-ui, sans-serif';
    if (d) {
      const toolNames = ['T1', 'T2', 'T3', 'T4B W', 'T4A K'];
      const tool = state.toolFilter >= 0 ? ` · ${toolNames[state.toolFilter] || 'T' + (state.toolFilter + 1)} only` : '';
      const actLabel = state.activeLayer === 'backing' ? 'Backing' : state.activeLayer === 'reflector' ? 'Reflector' : state.activeLayer === 'composite' ? 'Composite' : 'L' + (state.activeLayer + 1);
      const act = state.activeLayer === -1 ? '' : ` · active: ${actLabel}`;
      ctx.fillText(`${d.bundleId} · ${d.opticalCount} optical layers${tool}${act} · explode ${Math.round(state.explode * 100)}%`, 16, 34);
      if (d.toolSwaps && typeof d.toolSwaps === 'object' && d.toolSwaps.totalToolChanges !== undefined) {
        ctx.fillText(`tool swaps ${d.toolSwaps.totalToolChanges}`, 16, 50);
      }
    }
    ctx.restore();
  }
  function schedule() {
    if (raf || state.destroyed) return;
    raf = requestAnimationFrame(() => { raf = 0; render(); });
  }

  // ---- sizing --------------------------------------------------------------
  function resize() {
    if (state.destroyed) return;
    const rect = canvas.getBoundingClientRect();
    const parent = canvas.parentElement ? canvas.parentElement.getBoundingClientRect() : rect;
    const w = Math.round(rect.width || parent.width || canvas.clientWidth || 640);
    const h = Math.round(rect.height || parent.height || canvas.clientHeight || 420);
    state.cssW = Math.max(2, w); state.cssH = Math.max(2, h);
    state.dpr = clamp(window.devicePixelRatio || 1, 1, 3);
    canvas.width = Math.round(state.cssW * state.dpr);
    canvas.height = Math.round(state.cssH * state.dpr);
    render();
  }
  let ro = null;
  if (typeof ResizeObserver !== 'undefined') {
    ro = new ResizeObserver(() => resize());
    ro.observe(canvas);
    if (canvas.parentElement) ro.observe(canvas.parentElement);
  }
  if (typeof window !== 'undefined') window.addEventListener('resize', resize);

  // ---- interaction ---------------------------------------------------------
  const pointers = new Map();
  let lastX = 0, lastY = 0, pinchDist = 0;

  function onPointerDown(e) {
    canvas.setPointerCapture && e.pointerId !== undefined && canvas.setPointerCapture(e.pointerId);
    pointers.set(e.pointerId, { x: e.clientX, y: e.clientY });
    lastX = e.clientX; lastY = e.clientY;
    if (pointers.size === 2) {
      const [a, b] = [...pointers.values()];
      pinchDist = Math.hypot(a.x - b.x, a.y - b.y);
    }
    canvas.style.cursor = 'grabbing';
  }
  function onPointerMove(e) {
    if (!pointers.has(e.pointerId)) return;
    pointers.set(e.pointerId, { x: e.clientX, y: e.clientY });
    if (pointers.size === 2) {
      const [a, b] = [...pointers.values()];
      const nd = Math.hypot(a.x - b.x, a.y - b.y);
      if (pinchDist > 0 && nd > 0) {
        state.zoom = clamp(state.zoom * (nd / pinchDist), 0.6, 2.2);
      }
      pinchDist = nd;
      schedule();
      return;
    }
    const dx = e.clientX - lastX, dy = e.clientY - lastY;
    lastX = e.clientX; lastY = e.clientY;
    state.yaw = clamp(state.yaw + dx * 0.006, -Math.PI, Math.PI);
    state.pitch = clamp(state.pitch + dy * 0.006, 0.08, 1.35);
    schedule();
  }
  function onPointerUp(e) {
    pointers.delete(e.pointerId);
    pinchDist = 0;
    if (!pointers.size) canvas.style.cursor = 'grab';
  }
  function onWheel(e) {
    e.preventDefault();
    const f = Math.exp(-e.deltaY * 0.0012);
    state.zoom = clamp(state.zoom * f, 0.6, 2.2);
    schedule();
  }
  canvas.addEventListener('pointerdown', onPointerDown);
  canvas.addEventListener('pointermove', onPointerMove);
  canvas.addEventListener('pointerup', onPointerUp);
  canvas.addEventListener('pointercancel', onPointerUp);
  canvas.addEventListener('wheel', onWheel, { passive: false });
  canvas.style.cursor = 'grab';
  canvas.style.touchAction = 'none';

  // ---- public API ----------------------------------------------------------
  const api = {
    setData(data) {
      const norm = normalizeData(data);
      state.data = norm;
      buildSlabs();
      schedule();
      return norm;
    },
    setExplode(v) {
      state.explode = clamp(Number(v) || 0, 0, 1);
      if (state.data) buildSlabs();
      schedule();
    },
    setActiveLayer(index) {
      if (index === 'reflector' || index === 'backing' || index === 'composite') state.activeLayer = index;
      else if (typeof index === 'number' && Number.isFinite(index)) state.activeLayer = clamp(Math.round(index), -1, Math.max(0, (state.data?.opticalCount || 1) - 1));
      else if (typeof index === 'string' && index.trim() !== '' && Number.isFinite(Number(index))) state.activeLayer = clamp(Math.round(Number(index)), -1, Math.max(0, (state.data?.opticalCount || 1) - 1));
      else state.activeLayer = -1;
      schedule();
    },
    setToolFilter(toolIdx) {
      // 0..2 = T1/T2/T3, 3 = T4B (White zone), 4 = T4A (Black K zone, zsplit only).
      // Clicking 'T4' in the UI passes 3 and app.js fans it out to both zones.
      state.toolFilter = (typeof toolIdx === 'number' && toolIdx >= 0 && toolIdx <= 4) ? toolIdx : -1;
      state.filteredCache.clear();
      schedule();
    },
    setShowComposite(v) { state.showComposite = !!v; if (state.data) buildSlabs(); schedule(); },
    setCompositeVisible(v) { api.setShowComposite(v); },
    toggleComposite() { api.setShowComposite(!state.showComposite); },
    resetView() {
      state.yaw = -0.62; state.pitch = 0.44; state.zoom = 1.32;
      schedule();
    },
    setTheme(theme) {
      if (typeof theme === 'string' && THEMES[theme]) state.theme = THEMES[theme];
      else if (theme && typeof theme === 'object') state.theme = { ...THEMES.dark, ...theme };
      schedule();
    },
    resize,
    render,
    getState() {
      return {
        yaw: state.yaw, pitch: state.pitch, zoom: state.zoom, explode: state.explode,
        activeLayer: state.activeLayer, toolFilter: state.toolFilter,
        showComposite: state.showComposite,
        data: state.data ? { width: state.data.width, height: state.data.height, opticalCount: state.data.opticalCount, bundleId: state.data.bundleId, faceDown: state.data.faceDown, isZSplit: !!state.data.isZSplit, kZoneLayers: state.data.kZoneLayers ?? null, pauseInfo: state.data.pauseInfo ?? null } : null,
      };
    },
    destroy() {
      state.destroyed = true;
      if (raf) cancelAnimationFrame(raf);
      if (ro) ro.disconnect();
      if (typeof window !== 'undefined') window.removeEventListener('resize', resize);
      canvas.removeEventListener('pointerdown', onPointerDown);
      canvas.removeEventListener('pointermove', onPointerMove);
      canvas.removeEventListener('pointerup', onPointerUp);
      canvas.removeEventListener('pointercancel', onPointerUp);
      canvas.removeEventListener('wheel', onWheel);
    },
  };

  resize();
  return api;
}

export default createExplodedViewer;
