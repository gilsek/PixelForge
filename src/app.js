// PixelForge studio app — pure ES module, no build step, no CDN.
// Wiring only: algorithm cores live in pixelize.js / optical.js / mesher.js /
// export3mf.js / calibration.js / viewer3d.js (unchanged).
import { SWORD_PRESETS } from './presets.js';
import { RAW_ARTWORK_SAMPLE } from './raw_sample.js';
import { detectNeedsPixelize, pixelizeArtwork } from './pixelize.js';
import {
  FILAMENTS, FILAMENT_GRAY, FILAMENT_BLACK, PROCESS_PRESETS, bundleFilaments,
  solveOpticalImage, solveSolid4Image, compareBundles,
  estimateU1VsSingleNozzle, deltaE2000, rgbToLab,
} from './optical.js';
import { buildToolheadMeshes, verifyMeshResult } from './mesher.js';
import { exportU13mf, exportBinarySTL } from './export3mf.js';
import { solveNativeMixImage, buildNativeMixMeshes, exportNativeMix3mf } from './native_mix.js';
import { generateCalibrationTile, parseCalibrationLut } from './calibration.js';
import { createExplodedViewer } from './viewer3d.js';

const $ = (id) => document.getElementById(id);
const TOOL_LETTER = ['C', 'M', 'Y', 'W'];
const clamp = (v, lo, hi) => Math.max(lo, Math.min(hi, v));
const fmt = (v, n = 2) => (typeof v === 'number' && Number.isFinite(v) ? v.toFixed(n) : '—');
const hexOf = (rgba, i) => '#' + [0, 1, 2].map((c) => rgba[i * 4 + c].toString(16).padStart(2, '0')).join('').toUpperCase();

const state = {
  raw: null,          // {rgba,w,h,name,isRawArtwork}
  processed: null,    // {rgba,w,h,detect}
  solved: null,       // optical result (or synthetic for solid4)
  solidResult: null,
  compare: null,
  mesh: null,
  meshVerify: null,
  bundle: 'zsplit_cmykw',
  kZoneLayers: 1,
  lut: null,
  calibManifest: null,
  viewer: null,
  timer: 0,
  pendingRawSync: false,
};

function download(bytes, name, mime = 'application/octet-stream') {
  const blob = bytes instanceof Blob ? bytes : new Blob([bytes], { type: mime });
  const url = URL.createObjectURL(blob);
  const a = document.createElement('a');
  a.href = url; a.download = name;
  document.body.appendChild(a); a.click(); a.remove();
  setTimeout(() => URL.revokeObjectURL(url), 4000);
}
const slug = (s) => String(s || 'pixelforge').toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, '');

// ---------------------------------------------------------------- image input
function decodeImage(dataUrl) {
  return new Promise((resolve, reject) => {
    const img = new Image();
    img.onload = () => {
      const c = document.createElement('canvas');
      c.width = img.naturalWidth; c.height = img.naturalHeight;
      const g = c.getContext('2d', { willReadFrequently: true });
      g.drawImage(img, 0, 0);
      const d = g.getImageData(0, 0, c.width, c.height);
      resolve({ rgba: new Uint8ClampedArray(d.data), w: c.width, h: c.height });
    };
    img.onerror = () => reject(new Error('Could not decode image'));
    img.src = dataUrl;
  });
}

function setStage1Collapsed(collapsed) {
  const body = $('stage1Body'), btn = $('btnStage1Toggle');
  if (!body) return;
  body.hidden = !!collapsed;
  if (btn) { btn.textContent = collapsed ? 'Expand' : 'Collapse'; btn.setAttribute('aria-expanded', collapsed ? 'false' : 'true'); }
}
function activateView(view) {
  document.querySelectorAll('.view-tab').forEach((tab) => tab.classList.toggle('active', tab.dataset.view === view));
  $('viewStudio').hidden = view !== 'studio';
  $('viewPipeline').hidden = view !== 'pipeline';
  $('viewZmap').hidden = view !== 'zmap';
  if (view === 'studio' && state.viewer) state.viewer.resize();
}
function applyBundle(bundleId) {
  state.bundle = bundleId;
  const orientEl = $('optOrientation');
  if (orientEl) {
    const locked = bundleId === 'zsplit_cmykw';
    if (locked) orientEl.value = 'face-down';
    orientEl.disabled = locked;
    orientEl.title = locked ? 'Z-Split requires Face-Down PEI' : '';
    const oh = $('orientHint'); if (oh) oh.textContent = locked ? 'Z-Split requires Face-Down PEI (Face-Up locked)' : 'Face-Down PEI recommended for flat sprites';
  }
  document.querySelectorAll('.bundle-btn').forEach((b) => b.classList.toggle('active', b.dataset.bundle === bundleId));
  updateBundleHint();
}

async function loadDataUrl(dataUrl, name, isRawArtwork) {
  const { rgba, w, h } = await decodeImage(dataUrl);
  const needsRawPipeline = !!isRawArtwork || !(w === 128 && h === 192);
  state.raw = { rgba, w, h, name, isRawArtwork: !!isRawArtwork };
  if (needsRawPipeline) {
    $('optPixelize').checked = true;
    setStage1Collapsed(false);
    state.pendingRawSync = true;
    activateView('pipeline');
  } else {
    $('optPixelize').checked = false;
    setStage1Collapsed(true);
    state.pendingRawSync = false;
  }
  document.querySelectorAll('.preset-card').forEach((el) => {
    el.classList.toggle('active', el.dataset.name === name);
  });
  $('sourceInfo').textContent = `${name} · ${w}×${h}px`;
  recompute();
}

async function loadFile(file) {
  if (!file || !file.type.startsWith('image/')) return;
  const url = await new Promise((res) => {
    const r = new FileReader();
    r.onload = () => res(r.result);
    r.readAsDataURL(file);
  });
  await loadDataUrl(url, file.name.replace(/\.[^.]+$/, ''), false);
}

function buildPresetGallery() {
  const gal = $('presetGallery');
  const items = [
    ...SWORD_PRESETS.map((p) => ({ name: p.name, dataUrl: p.dataUrl, raw: false, code: p.code || '' })),
    { name: RAW_ARTWORK_SAMPLE.name, dataUrl: RAW_ARTWORK_SAMPLE.dataUrl, raw: true, code: 'RAW' },
  ];
  for (const it of items) {
    const b = document.createElement('button');
    b.type = 'button'; b.className = 'preset-card'; b.dataset.name = it.name;
    b.title = it.name;
    const img = document.createElement('img');
    img.src = it.dataUrl; img.alt = it.name; img.loading = 'lazy'; img.draggable = false;
    const nm = document.createElement('span'); nm.className = 'pname'; nm.textContent = it.name;
    const cd = document.createElement('span'); cd.className = 'pcode'; cd.textContent = it.code;
    b.append(img, nm, cd);
    b.addEventListener('click', () => loadDataUrl(it.dataUrl, it.name, it.raw));
    gal.appendChild(b);
  }
}

// ------------------------------------------------------------------- pipeline
function readPixelizeOptions() {
  return {
    bgMode: $('optBgMode').value,
    targetHeight: Number($('optGridHeight').value),
    fitCanvas128x192: $('optFitCanvas').checked,
    paletteMode: $('optPalette').value,
    maxColors: Number($('optMaxColors').value),
    selOut: $('optSelOut').checked,
  };
}
function readOpticalOptions(bundleId) {
  return {
    bundleId,
    processId: $('optProcess').value,
    opticalLayers: Number($('optOpticalLayers').value),
    microRecessLayers: bundleId === 'zsplit_cmykw' ? 0 : Number($('optRecess').value),
    outlineNoDither: $('optPreserveOutlines').checked,
    customLut: state.lut || undefined,
    kZoneLayers: state.kZoneLayers,
  };
}
function processPreset() { return PROCESS_PRESETS[$('optProcess').value] || PROCESS_PRESETS.u1_04_color_mixing; }

function currentPitch() {
  if (!state.processed) return 1;
  const len = Number($('optSwordLength').value) || 120;
  return len / Math.max(1, state.processed.h);
}

function buildMeshFor(solved) {
  const proc = processPreset();
  const optical = state.bundle !== 'solid4';
  const stackPlan = solved.stackPlan || { width: solved.width, height: solved.height, stack: solved.stacks, recessLayers: solved.recessLayers ? Array.from(solved.recessLayers) : undefined, bundleId: solved.bundleId };
  return buildToolheadMeshes(stackPlan, {
    pitchMm: currentPitch(),
    nozzleMm: proc.nozzleMm,
    layerHeightMm: proc.layerHeight,
    reflectorHeightMm: proc.reflectorHeight,
    totalDepthMm: Number($('optTotalDepth').value),
    bundleId: optical ? solved.bundleId : 'cmyw',
    faceUp: state.bundle !== 'zsplit_cmykw' && $('optOrientation').value === 'face-up',
    printabilityGuard: $('optGuard').checked,
    keyringLoop: $('optKeyring').checked,
    kZoneLayers: solved.kZoneLayers ?? solved.stackPlan?.kZoneLayers ?? state.kZoneLayers,
  });
}

function syntheticSolid(solid, opt) {
  const N = opt.opticalLayers || 5;
  const stacks = new Array(solid.width * solid.height).fill(null);
  for (let i = 0; i < stacks.length; i++) {
    const ci = solid.assignments ? solid.assignments[i] : -1;
    if (ci != null && ci >= 0) stacks[i] = new Array(N).fill(ci);
  }
  return {
    width: solid.width, height: solid.height, bundleId: 'solid4', opticalLayers: N,
    stacks, recessLayers: new Uint8Array(solid.width * solid.height),
    previewRgba: solid.previewRgba, stats: solid.stats,
    layerStats: null,
    stackPlan: { width: solid.width, height: solid.height, stack: stacks, bundleId: 'solid4', opticalLayers: N },
  };
}

function recompute() {
  if (!state.raw) return;
  clearTimeout(state.timer);
  $('computeStatus').textContent = 'computing…';
  state.timer = setTimeout(runPipeline, 30);
}

function runPipeline() {
  try {
    const { rgba, w, h } = state.raw;
    const detect = detectNeedsPixelize(rgba, w, h);
    const wantsPixelize = $('optPixelize').checked && detect.needsPixelize;
    let processed;
    if (wantsPixelize) {
      const out = pixelizeArtwork(rgba, w, h, readPixelizeOptions());
      processed = { rgba: out.rgba, w: out.width, h: out.height, detect };
    } else {
      processed = { rgba, w, h, detect };
    }
    state.processed = processed;
    updateAutoBadge(processed, wantsPixelize);

    const optBase = readOpticalOptions(state.bundle);
    const t0 = performance.now();
    const cmp = compareBundles(processed.rgba, processed.w, processed.h, optBase);
    state.compare = cmp;
    if (state.pendingRawSync) {
      // Raw-art showcase: flagship Z-Split 5-Color CMYKW (1x M600, No LED).
      applyBundle('zsplit_cmykw');
      state.pendingRawSync = false;
    }

    if (state.bundle === 'solid4') {
      state.solidResult = cmp.solid;
      state.solved = syntheticSolid(cmp.solid, optBase);
    } else {
      state.solved = state.bundle === 'cmyg' ? cmp.cmygResult
        : state.bundle === 'cmyk_dark' ? cmp.cmykDarkResult
        : state.bundle === 'backlit_cmyw' ? cmp.backlitResult
        : state.bundle === 'zsplit_cmykw' ? cmp.zsplitResult : cmp.cmywResult;
      state.solidResult = cmp.solid;
    }

    // Lazy export: interactive refresh stays light (pixelize + optical solve +
    // compare + 2D/3D slab previews + analytic swap/dimension/pitch/warning
    // math only). The heavy 200k-340k-triangle manifold mesh is built and
    // verified on demand at export time (see ensureMesh), so every
    // interaction stays well under 300ms instead of paying full meshing cost.
    state.mesh = null;
    state.meshVerify = null;

    drawCanvases();
    updateQuantCards();
    updateBestBadges();
    updateBundleHint();
    buildZMap();
    feedViewer();
    $('computeStatus').textContent = `computed in ${Math.round(performance.now() - t0)}ms`;
  } catch (err) {
    console.error(err);
    $('computeStatus').textContent = `Error: ${err.message}`;
  }
}

function updateAutoBadge(processed, active) {
  const badge = $('autoBadge');
  const d = processed.detect;
  if (!d.needsPixelize) {
    badge.textContent = 'Native Pixel Art · 1:1 Preserved';
    badge.className = 'badge badge-info';
  } else if (active) {
    badge.textContent = `High-Res Artwork · Dot Pipeline Active (${processed.w}×${processed.h})`;
    badge.className = 'badge badge-info';
  } else {
    badge.textContent = `High-Res Artwork · Pixelizer Off (${d.width}×${d.height} raw)`;
    badge.className = 'badge badge-warn';
  }
  $('rawStageBadge').hidden = !(state.raw && state.raw.isRawArtwork);
}

// -------------------------------------------------------------------- drawing
function paintCanvas(canvas, rgba, w, h) {
  if (!rgba) return;
  canvas.width = w; canvas.height = h;
  const g = canvas.getContext('2d');
  g.imageSmoothingEnabled = false;
  const img = new ImageData(new Uint8ClampedArray(rgba), w, h);
  g.putImageData(img, 0, 0);
}

function drawCanvases() {
  const p = state.processed, s = state.solved;
  if (!p || !s) return;
  const isBacklit = state.bundle === 'backlit_cmyw';
  const pf = $('previewFigure'), bb = $('backlitBadge');
  if (pf) pf.classList.toggle('backlit-glow', isBacklit);
  if (bb) bb.hidden = !isBacklit;
  const pv = $('canvasPreview'); if (pv) pv.classList.toggle('backlit-canvas', isBacklit);
  paintCanvas($('canvasSource'), p.rgba, p.w, p.h);
  paintCanvas($('canvasPreview'), s.previewRgba, s.width, s.height);
  $('capSource').textContent = state.raw && state.raw.isRawArtwork && $('optPixelize').checked && p.detect.needsPixelize
    ? 'SwordForge pixelized' : 'Source (dot-preserved)';
  if (state.raw) paintCanvas($('canvasRawStage'), state.raw.rgba, state.raw.w, state.raw.h);
  paintCanvas($('canvasPixelStage'), p.rgba, p.w, p.h);
  paintCanvas($('canvasSimStage'), s.previewRgba, s.width, s.height);
}

function feedViewer() {
  if (!state.viewer || !state.solved) return;
  const s = state.solved;
  const fils = state.bundle === 'solid4' ? FILAMENTS : bundleFilaments(s.bundleId);
  state.viewer.setData({
    width: s.width, height: s.height,
    stacks: s.stacks,
    recessLayers: s.recessLayers ? Array.from(s.recessLayers) : undefined,
    bundleId: s.bundleId === 'solid4' ? 'cmyw' : s.bundleId,
    opticalCount: s.opticalLayers,
    compositeRgba: s.previewRgba,
    filaments: fils,
    faceDown: state.bundle === 'zsplit_cmykw' || $('optOrientation').value !== 'face-up',
    layerHeightMm: processPreset().layerHeight,
    reflectorHeightMm: processPreset().reflectorHeight,
    kZoneLayers: s.kZoneLayers ?? s.stackPlan?.kZoneLayers ?? state.kZoneLayers,
    pauseInfo: s.pauseInfo ?? s.stackPlan?.pauseInfo ?? null,
    backingHeightMm: state.mesh ? state.mesh.backingHeightMm : undefined,
    totalDepthMm: state.mesh ? state.mesh.totalDepthMm : Number($('optTotalDepth').value),
    zLevels: state.mesh ? state.mesh.zLevels : undefined,
  });
  state.viewer.setExplode(Number($('optExplode').value) / 100);
  state.viewer.setShowComposite($('optComposite').checked);
  buildLayerFilter(s.opticalLayers);
}

function toolColor(t, bundleId) {
  const fils = bundleFilaments(bundleId === 'solid4' ? 'cmyw' : (bundleId || state.bundle));
  if (t === 4) return '#181A1F'; // T4A K (zsplit Zone A)
  return fils[t] ? fils[t].hex : '#888';
}
const isZSplitBundle = (b) => String(b || '').toLowerCase().replace(/[^a-z0-9]/g, '').includes('zsplit');

function buildZMap() {
  const grid = $('zmapGrid');
  grid.innerHTML = '';
  const s = state.solved;
  if (!s) return;
  const N = s.opticalLayers;
  const proc = processPreset();
  const lh = proc.layerHeight || 0.10;
  const reflH = proc.reflectorHeight || 0.40;
  const effBundle = state.bundle === 'solid4' ? 'cmyw' : s.bundleId;
  const isGray = effBundle === 'cmyg';
  const isDark = effBundle === 'cmyk_dark';
  const isZSplit = isZSplitBundle(effBundle);
  const kz = isZSplit ? (s.kZoneLayers ?? state.kZoneLayers ?? 1) : null;
  const t4Short = isZSplit ? 'W' : isDark ? 'K' : isGray ? 'G' : 'W';
  const t4Label = isDark ? 'T4 Black (#181A1F)' : isGray ? 'T4 Gray (#9199A4)' : 'T4 White (#F5F4F2)';
  const t4Hex = isDark ? '#181A1F' : isGray ? '#9199A4' : '#F5F4F2';
  const legendEl = $('zmapLegend');
  if (legendEl) {
    legendEl.innerHTML = '';
    const items = isZSplit ? [
      ['T1 Cyan (#00C3FF)', '#00C3FF'], ['T2 Magenta (#F54399)', '#F54399'],
      ['T3 Yellow (#FAE727)', '#FAE727'],
      ['T4A Black K (#181A1F)', '#181A1F'], ['T4B White W (#F5F4F2)', '#F5F4F2'],
    ] : [
      ['T1 Cyan (#00C3FF)', '#00C3FF'], ['T2 Magenta (#F54399)', '#F54399'],
      ['T3 Yellow (#FAE727)', '#FAE727'],
      [t4Label, t4Hex],
    ];
    for (const [txt, hex] of items) {
      const sp = document.createElement('span'); sp.className = 'lg';
      sp.innerHTML = `<span class="sw" style="background:${hex};${(isDark || txt.startsWith('T4A')) ? 'border-color:#e8ebf0' : ''}"></span>${txt}`;
      legendEl.appendChild(sp);
    }
    if (isZSplit) {
      const sp = document.createElement('span'); sp.className = 'lg';
      sp.innerHTML = `<span class="m600-badge">T4A Black K (L1${kz === 2 ? '–L2' : ''}) → M600 Pause → T4B White W (L${kz + 1}–L${N})</span>`;
      legendEl.appendChild(sp);
    }
  }
  const zfmt = (v) => `${v.toFixed(2)}`;
  const mk = (title, sub, fillFn) => {
    const cell = document.createElement('div'); cell.className = 'zmap-cell';
    const c = document.createElement('canvas'); c.width = s.width; c.height = s.height;
    const g = c.getContext('2d'); g.imageSmoothingEnabled = false;
    const img = g.createImageData(s.width, s.height);
    for (let i = 0; i < s.width * s.height; i++) {
      const hex = fillFn(i);
      if (!hex) continue;
      const r = parseInt(hex.slice(1, 3), 16), gg = parseInt(hex.slice(3, 5), 16), b = parseInt(hex.slice(5, 7), 16);
      img.data[i * 4] = r; img.data[i * 4 + 1] = gg; img.data[i * 4 + 2] = b; img.data[i * 4 + 3] = 255;
    }
    g.putImageData(img, 0, 0);
    const cap = document.createElement('figcaption');
    cap.innerHTML = `${title}<span class="zrange">${sub}</span>`;
    cell.append(c, cap); grid.appendChild(cell);
  };
  for (let l = 0; l < N; l++) {
    if (isZSplit && l === kz) {
      const badge = document.createElement('div'); badge.className = 'zmap-cell zmap-pause';
      badge.innerHTML = `<span class="m600-badge">⚙ M600 Swap</span><span class="tiny muted">T4: K → W · ${(kz * lh).toFixed(2)}mm</span>`;
      grid.appendChild(badge);
    }
    mk(`L${l + 1}`, `L${l + 1} · ${zfmt(l * lh)}–${zfmt((l + 1) * lh)}mm`, (i) => {
      const st = s.stacks[i];
      if (!st) return null;
      const t = st[l];
      return t >= 0 ? toolColor(t, state.bundle === 'solid4' ? 'cmyw' : s.bundleId) : '#101c28';
    });
  }
  const reflZ0 = N * lh, reflZ1 = reflZ0 + reflH;
  mk(`Reflector (T4 ${t4Short})`, `Reflector (T4 ${t4Short}) · ${zfmt(reflZ0)}–${zfmt(reflZ1)}mm`, (i) => (s.stacks[i] ? toolColor(3, state.bundle === 'solid4' ? 'cmyw' : s.bundleId) : null));
  const totalDepthMm = state.mesh ? state.mesh.totalDepthMm : Number($('optTotalDepth').value) || 2.4;
  const backingH = Math.max(0, totalDepthMm - reflZ1);
  mk(`Backing (T4 ${t4Short})`, `Backing (T4 ${t4Short}) · ${zfmt(reflZ1)}–${zfmt(reflZ1 + backingH)}mm`, (i) => (s.stacks[i] ? '#4A5668' : null));
}

// ----------------------------------------------------------------- quant cards
function updateBestBadges() {
  const rec = state.compare ? state.compare.recommendedBundle : null;
  document.querySelectorAll('[data-best-for]').forEach((el) => {
    el.hidden = el.dataset.bestFor !== rec;
  });
}

function updateBundleHint() {
  const hints = {
    cmyw: 'Full Spectrum White (CMYW) — Reflective Deep · T4 White #F5F4F2. Best for vivid/saturated sprites.',
    cmyg: 'Full Spectrum Gray (CMYG) — Reflective Dark-Neutral · T4 Gray #9199A4. Darker, more muted; wins on neutral/dark art.',
    cmyk_dark: 'CMYK-Dark (K Black) — Matte Black · T4 Black #181A1F, deep #121524 outlines; highlights warm-tinted.',
    backlit_cmyw: 'Backlit CMYW (LED) — Transmissive Lightbox · same official CMYW spools backlit by LED diffuser — highest contrast & saturation!',
    solid4: '4-Color Solid (Baseline) — Legacy non-mixing 4-color baseline.',
    zsplit_cmykw: 'U1 Z-Split 5-Color CMYKW (1× M600 · No LED) — T4A Black K in L1, one M600 pause swaps T4 to White for L2–L24. Best reflective ΔE, $0 hardware mod.',
  };
  $('bundleHint').textContent = hints[state.bundle] || '';
  const isZS = state.bundle === 'zsplit_cmykw';
  const recessEl = $('optRecess'); if (recessEl) recessEl.disabled = isZS;
  const recessHint = $('recessHint'); if (recessHint) recessHint.hidden = !isZS;
  const kzEl = $('kzonePicker'); if (kzEl) kzEl.hidden = !isZS;
  const bar = $('zsplitBar');
  if (bar) { const Nloc = Number($('optOpticalLayers')?.value) || 10; const kz = state.kZoneLayers;
    bar.textContent = `T1 C · T2 M · T3 Y · T4A K (L1${kz === 2 ? '–L2' : ''}) → M600 → T4B W (L${kz + 1}–L${Nloc + 14})`; }
  document.querySelectorAll('.kzone-chip').forEach((c) => c.classList.toggle('active', Number(c.dataset.kzone) === state.kZoneLayers));
  document.querySelectorAll('.swatches .swatch[data-gray]')?.forEach(() => {});
  renderSwatches();
}

function renderSwatches() {
  const wrap = $('filamentSwatches');
  wrap.innerHTML = '';
  const base = [...FILAMENTS.slice(0, 3)];
  const t4 = state.bundle === 'cmyg' ? FILAMENT_GRAY : state.bundle === 'cmyk_dark' ? FILAMENT_BLACK : FILAMENTS[3];
  const isZS = state.bundle === 'zsplit_cmykw';
  const list = isZS ? [...base,
    { id: 'T4A', name: 'Black K', hex: '#181A1F', sku: 'MATTE-BLACK', tdMm: 0.6 },
    { id: 'T4B', name: 'White W', hex: '#F5F4F2', sku: '34266', tdMm: 6.5 }] : [...base, t4];
  for (const f of list) {
    const d = document.createElement('div'); d.className = 'swatch';
    const isT4 = f.id === 'T4' && f === t4;
    const isT4A = f.id === 'T4A';
    const swStyle = (isT4 && state.bundle === 'cmyk_dark') || isT4A ? 'background:#181A1F;border:2px solid #e8ebf0' : `background:${f.hex}`;
    d.innerHTML = `<span class="sw" style="${swStyle}"></span><strong>${f.id}</strong> ${f.name}${isT4 && state.bundle === 'backlit_cmyw' ? ' <span class="mini-badge backlit-badge">LED Backlit</span>' : ''}<br><span class="sku">SKU ${f.sku} · TD ${f.tdMm}</span>`;
    wrap.appendChild(d);
  }
  const note = document.createElement('div'); note.className = 'swatch';
  note.innerHTML = state.bundle === 'zsplit_cmykw'
    ? `<span class="sku">1× M600 before L${(state.kZoneLayers ?? 1) + 1} (Z ${(((state.kZoneLayers ?? 1) + 1) * 0.10).toFixed(2)}mm)<br>T4: Black K → White 34266</span>`
    : state.bundle === 'cmyg'
    ? '<span class="sku">T4 alternate<br>White 34266 · TD 6.5</span>'
    : state.bundle === 'cmyk_dark'
      ? '<span class="sku">T4 alternate<br>White 34266 · Gray 34265</span>'
      : '<span class="sku">T4 alternate<br>Gray 34265 · TD 8.8</span>';
  wrap.appendChild(note);
}

function updateQuantCards() {
  const cmp = state.compare, s = state.solved, mesh = state.mesh;
  if (!cmp || !s) return;
  const label = { solid4: '4-Color Solid', shallow5_cmyw: 'v2.0 Shallow CMYW (5L · 0.5mm)', cmyw: 'v2.1 Deep CMYW (10L)', cmyg: 'v2.1 Deep CMYG (10L)', cmyk_dark: 'CMYK-Dark (10L · K)', zsplit_cmykw: 'v2.2 Stock U1 Z-Split CMYKW (1× M600 · No LED)', backlit_cmyw: 'Backlit CMYW (10L · LED)' };
  const rows = [
    ['solid4', cmp.solid4.stats],
    ['shallow5_cmyw', cmp.shallow5_cmyw.stats],
    ['cmyw', cmp.cmyw.stats],
    ['cmyg', cmp.cmyg.stats],
    ['cmyk_dark', cmp.cmyk_dark.stats],
    ['zsplit_cmykw', cmp.zsplit_cmykw.stats],
    ['backlit_cmyw', cmp.backlit_cmyw.stats],
  ];
  const deepBadge = cmp.deepVsShallow && typeof cmp.deepVsShallow.improvementPercent === 'number'
    ? ` <span class="mini-badge deep-badge">-${cmp.deepVsShallow.improvementPercent.toFixed(1)}% vs 5L</span>` : '';
  const bestRefl = cmp.bestReflectiveBundle || cmp.recommendedBundle;
  const tbody = $('bundleTable').querySelector('tbody');
  tbody.innerHTML = rows.map(([key, st]) => {
    const rec = key === cmp.recommendedBundle;
    const isBestRefl = key === bestRefl;
    const badge = isBestRefl ? '<span class="mini-badge best-badge">Best Reflective ΔE</span>' : (rec ? '<span class="mini-badge best-badge">Best ΔE</span>' : '');
    return `<tr class="${rec || isBestRefl ? 'recommended' : ''}"><td>${label[key]}${key === 'cmyw' ? deepBadge : ''}</td><td class="mono">${fmt(st.meanDeltaE00)}</td><td class="mono">${fmt(st.p95DeltaE00)}</td><td class="mono">${st.uniqueColors}</td><td class="badge-cell">${badge}</td></tr>`;
  }).join('');

  const layerStats = s.layerStats || (cmp[state.bundle === 'solid4' ? 'solid4' : state.bundle]?.layerStats);
  const est = estimateU1VsSingleNozzle(layerStats || [], mesh ? mesh.totalDepthMm : Number($('optTotalDepth').value), processPreset().nozzleMm, { processId: $('optProcess').value });
  const mmss = (sec) => `${Math.floor(sec / 60)}m ${String(Math.round(sec % 60)).padStart(2, '0')}s`;
  $('swapCard').innerHTML = `
    <dt>Optical-layer swaps (${est.totalToolChanges})</dt><dd class="mono">${est.totalToolChanges}</dd>
    <dt>Full 3MF incl. preload &amp; T4 backing</dt><dd class="mono">~${est.totalToolChanges + 4}–${est.totalToolChanges + 6} swaps</dd>
    <dt>U1 SnapSwap (5s/swap)</dt><dd class="mono">${mmss(est.u1.totalSwapTimeSec)}</dd>
    <dt>Single-nozzle AMS (est. 90s/swap)</dt><dd class="mono">est. ${mmss(est.singleNozzleAMS.totalSwapTimeSec)}</dd>
    <dt>U1 purge (est.)</dt><dd class="mono">est. ${fmt(est.u1.estimatedPurgeGrams, 2)} g</dd>
    <dt>AMS purge waste (est. 0.8–1.2 g/change)</dt><dd class="mono">est. ${fmt(est.singleNozzleAMS.estimatedPurgeGrams, 1)} g</dd>
    <dt>Time saved (est.)</dt><dd class="mono">${mmss(Math.max(0, est.timeSavedSec))}</dd>`;

  {
    // Analytic (pre-mesh) dimensions: pitch from sword length, depth from the
    // Total Depth control. Triangle count appears only after export-time
    // meshing; before that it honestly reads "On export (strict 2-manifold)".
    const pitch = mesh ? mesh.pitchMm : currentPitch();
    const widthMm = mesh ? mesh.widthMm : s.width * pitch;
    const heightMm = mesh ? mesh.heightMm : s.height * pitch;
    const depthMm = mesh ? mesh.totalDepthMm : Number($('optTotalDepth').value);
    const tris = mesh ? (mesh.meshes || []).reduce((a, m) => a + (m.triangleCount || 0), 0) : null;
    $('fitCard').innerHTML = `
      <dt>Model W × H × D</dt><dd class="mono">${fmt(widthMm, 1)} × ${fmt(heightMm, 1)} × ${fmt(depthMm, 2)} mm</dd>
      <dt>Build plate</dt><dd class="mono">270 × 270 mm</dd>
      <dt>Pixel pitch</dt><dd class="mono">${fmt(pitch, 3)} mm/px</dd>
      <dt>Triangles</dt><dd class="mono">${tris != null ? tris.toLocaleString() : 'On export (strict 2-manifold)'}</dd>`;
    const warn = $('fitWarnings');
    warn.innerHTML = '';
    if (heightMm > 270 || widthMm > 270) {
      warn.innerHTML += '<span class="warn-badge">Exceeds 270×270mm plate</span>';
    }
    if (pitch < processPreset().nozzleMm * 1.5) {
      const span = document.createElement('span'); span.className = 'warn-badge';
      span.textContent = `Pitch < 1.5× nozzle (${fmt(processPreset().nozzleMm, 2)}mm) — thin features may not resolve`;
      warn.appendChild(span);
    }
    (mesh?.warnings || []).forEach((wn) => {
      if (wn.code === 'pitch_lt_nozzle' || wn.code === 'pitch_lt_1.5_nozzle') {
        const span = document.createElement('span'); span.className = 'warn-badge';
        span.textContent = wn.message; warn.appendChild(span);
      }
    });
  }
}

// ----------------------------------------------------------------------- loupe
function stackLabel(stack, bundleId) {
  if (!stack) return '<span class="muted">transparent / no stack</span>';
  const fils = bundleFilaments(bundleId === 'solid4' ? 'cmyw' : bundleId);
  const eff = bundleId === 'solid4' ? 'cmyw' : bundleId;
  const t4Letter = eff === 'cmyg' ? 'G' : eff === 'cmyk_dark' ? 'K' : 'W';
  const isZS = isZSplitBundle(eff);
  return stack.map((t, li) => {
    if (t < 0) return `<span class="stack-chip">void</span>`;
    const letter = t === 3 ? t4Letter : TOOL_LETTER[t];
    const name = isZS && t === 4 ? 'T4A K' : isZS && t === 3 ? 'T4B W'
      : (fils[t] ? `${fils[t].id} ${letter}` : `T${t + 1}`);
    const hex = t === 4 ? '#181A1F' : (fils[t] ? fils[t].hex : '#888');
    const isK = (t === 3 && eff === 'cmyk_dark') || (isZS && t === 4);
    const t4Style = t === 3 ? (isK ? `;background:#181A1F;color:#fff;border-color:#e8ebf0` : `;background:${hex};color:#111`) : '';
    const backlitMark = t === 3 && eff === 'backlit_cmyw' ? ' 💡' : '';
    return `<span class="stack-chip" title="layer ${li + 1}" style="border-color:${hex}${t4Style}">${name}${backlitMark}</span>`;
  }).join(' ');
}

function attachLoupe(canvas, isPreview) {
  const host = canvas.parentElement;
  let cursorBox = null;
  if (host) {
    cursorBox = document.createElement('div');
    cursorBox.className = 'loupe-cursor';
    host.appendChild(cursorBox);
  }
  canvas.addEventListener('pointermove', (e) => {
    const p = state.processed, s = state.solved;
    if (!p || !s) return;
    const rect = canvas.getBoundingClientRect();
    if (!rect.width || !rect.height) return;
    const x = clamp(Math.floor(((e.clientX - rect.left) / rect.width) * s.width), 0, s.width - 1);
    const y = clamp(Math.floor(((e.clientY - rect.top) / rect.height) * s.height), 0, s.height - 1);
    if (cursorBox && host) {
      const hr = host.getBoundingClientRect();
      const cr = canvas.getBoundingClientRect();
      const size = Math.max(12, cr.width / Math.max(1, s.width), cr.height / Math.max(1, s.height));
      cursorBox.style.width = `${size}px`; cursorBox.style.height = `${size}px`;
      cursorBox.style.left = `${cr.left - hr.left + ((x + 0.5) / s.width) * cr.width}px`;
      cursorBox.style.top = `${cr.top - hr.top + ((y + 0.5) / s.height) * cr.height}px`;
      cursorBox.style.display = 'block';
    }
    const idx = y * s.width + x;
    const srcRgba = p.rgba;
    const srcAlpha = srcRgba[idx * 4 + 3];
    const prevRgba = s.previewRgba;
    const stack = s.stacks ? s.stacks[idx] : null;
    let de = '—';
    if (srcAlpha >= 128 && stack) {
      de = fmt(deltaE2000(
        rgbToLab([srcRgba[idx * 4], srcRgba[idx * 4 + 1], srcRgba[idx * 4 + 2]]),
        rgbToLab([prevRgba[idx * 4], prevRgba[idx * 4 + 1], prevRgba[idx * 4 + 2]]),
      ));
    }
    const srcHex = srcAlpha < 128 ? 'transparent' : hexOf(srcRgba, idx);
    const outHex = stack ? hexOf(prevRgba, idx) : 'transparent';
    $('loupe').innerHTML =
      `<span>px (${x}, ${y})</span>` +
      `<span><span class="swchip" style="background:${srcAlpha >= 128 ? srcHex : 'transparent'}"></span>src ${srcHex}</span>` +
      `<span><span class="swchip" style="background:${stack ? outHex : 'transparent'}"></span>out ${outHex}</span>` +
      `<span>ΔE<sub>00</sub> <strong>${de}</strong></span>` +
      `<span>${stackLabel(stack, s.bundleId)}</span>`;
    void isPreview;
  });
  canvas.addEventListener('pointerleave', () => {
    if (cursorBox) cursorBox.style.display = 'none';
    $('loupe').innerHTML = '<span class="muted">Hover over the simulated print to inspect ΔE<sub>00</sub> &amp; exact optical-layer toolhead stack.</span>';
  });
}

// ------------------------------------------------------------------ layer chips
function buildLayerFilter(n) {
  const wrap = $('layerFilter');
  wrap.innerHTML = '';
  const mkChip = (txt, val) => {
    const b = document.createElement('button');
    b.type = 'button'; b.className = 'chip'; b.textContent = txt; b.dataset.layer = String(val);
    b.addEventListener('click', () => {
      wrap.querySelectorAll('.chip').forEach((c) => c.classList.toggle('active', c === b));
      if (!state.viewer) return;
      if (val === 'reflector' || val === 'backing') state.viewer.setActiveLayer(val);
      else if (val === -1) state.viewer.setActiveLayer(-1);
      else if (typeof val === 'string' && val.trim() !== '' && Number.isFinite(Number(val))) state.viewer.setActiveLayer(Number(val));
      else if (typeof val === 'number' && Number.isFinite(val)) state.viewer.setActiveLayer(val);
      else state.viewer.setActiveLayer(-1);
    });
    wrap.appendChild(b);
    return b;
  };
  mkChip('All', -1).classList.add('active');
  for (let l = 0; l < n; l++) mkChip(`L${l + 1}`, l);
  mkChip('Refl', 'reflector');
  mkChip('Back', 'backing');
}

// ---------------------------------------------------------------------- export
// Lazy full meshing: buildToolheadMeshes + verifyMeshResult run only here,
// at export time (Guard/Keyring checkbox state is read at build time), never
// on interactive refresh. The status text paints first via rAF + setTimeout(0)
// so the heavy synchronous mesh does not freeze the "Building..." label.
function setExportBusy(busy) {
  ['btnExport3mf', 'btnExportHeader', 'btnExportStl', 'btnExportNativeMix', 'optNativeMixOrient'].forEach((id) => {
    const el = $(id);
    if (el) el.disabled = busy;
  });
}
const nextPaint = () => new Promise((r) => requestAnimationFrame(() => setTimeout(r, 0)));

async function ensureMesh() {
  if (!state.solved) throw new Error('No artwork solved yet');
  if (!state.mesh) {
    $('exportStatus').textContent = 'Building manifold mesh...';
    await nextPaint();
    state.mesh = buildMeshFor(state.solved);
    state.meshVerify = verifyMeshResult(state.mesh);
  }
  return state.mesh;
}

async function onExport3mf() {
  const status = $('exportStatus');
  setExportBusy(true);
  try {
    status.textContent = 'Building manifold mesh...';
    await nextPaint();
    const mesh = await ensureMesh();
    const verify = state.meshVerify || verifyMeshResult(mesh);
    state.meshVerify = verify;
    const name = slug(state.raw ? state.raw.name : 'pixelforge');
    const bytes = await exportU13mf(mesh, {
      bundleId: state.bundle === 'solid4' ? 'cmyw' : state.bundle,
      title: `PixelForge ${state.raw ? state.raw.name : ''}`,
      processId: $('optProcess').value,
    });
    download(bytes, `${name}_u1_fullspectrum.3mf`);
    const tris = verify.totalTriangles ?? (mesh.meshes || []).reduce((a, m) => a + (m.triangleCount || 0), 0);
    const kb = (bytes.byteLength / 1024).toFixed(1);
    status.textContent = verify.ok
      ? `PASS (0 err) · ${tris.toLocaleString()} triangles · ${kb} KB`
      : `⚠ manifold warnings · ${tris.toLocaleString()} triangles · ${kb} KB`;
    updateQuantCards();
  } catch (err) {
    console.error(err);
    status.textContent = `Export failed: ${err.message}`;
  } finally {
    setExportBusy(false);
  }
}

async function onExportNativeMix() {
  const status = $('exportStatus');
  setExportBusy(true);
  try {
    if (!state.processed) { status.textContent = 'Solve an artwork first.'; return; }
    status.textContent = 'Building native ColorMix 3MF...';
    await nextPaint();
    const orientation = $('optNativeMixOrient').value === 'upright' ? 'upright' : 'flat';
    const bundleId = state.bundle === 'solid4' ? 'cmyw' : state.bundle;
    const p = state.processed;
    const mix = solveNativeMixImage(p.rgba, { width: p.w, height: p.h, bundleId });
    const slabMm = Number($('optTotalDepth').value) || 2.4;
    const mesh = buildNativeMixMeshes(mix, {
      lengthMm: Number($('optSwordLength').value) || 120,
      totalThicknessMm: slabMm,
      orientation,
      thicken: $('optGuard').checked,
      keyring: $('optKeyring').checked,
      bedMm: [270, 270],
    });
    if (!mesh.meshes || mesh.meshes.length === 0) {
      status.textContent = 'No opaque pixels to export.';
      return;
    }
    const bytes = await exportNativeMix3mf(mesh, {
      bundleId,
      title: `PixelForge ${state.raw ? state.raw.name : ''} (Native ColorMix ${orientation})`,
    });
    const name = slug(state.raw ? state.raw.name : 'pixelforge');
    download(bytes, `${name}_orca_colormix_${orientation}.3mf`);
    const parts = mesh.meshes.length;
    const kb = (bytes.byteLength / 1024).toFixed(1);
    status.textContent = `${mesh.verification.ok ? 'PASS (0 err)' : '⚠ manifold warnings'} · ${parts} parts · ${mix.stats.virtualCount} virtual filaments · ${kb} KB`;
    updateQuantCards();
  } catch (err) {
    console.error(err);
    status.textContent = `Native ColorMix export failed: ${err.message}`;
  } finally {
    setExportBusy(false);
  }
}

async function onExportStl() {
  const status = $('exportStatus');
  setExportBusy(true);
  try {
    if (!state.solved) { status.textContent = 'Solve an artwork first.'; return; }
    status.textContent = 'Building manifold mesh...';
    await nextPaint();
    const mesh = await ensureMesh();
    const verify = state.meshVerify;
    const bytes = exportBinarySTL(mesh);
    download(bytes, `${slug(state.raw ? state.raw.name : 'pixelforge')}_monochrome.stl`);
    const tris = verify?.totalTriangles ?? (mesh.meshes || []).reduce((a, m) => a + (m.triangleCount || 0), 0);
    status.textContent = `STL exported · ${tris.toLocaleString()} triangles · ${(bytes.byteLength / 1024).toFixed(1)} KB (monochrome — all toolheads merged)${verify?.ok ? ' · PASS (0 err)' : ''}`;
    updateQuantCards();
  } catch (err) {
    status.textContent = `STL export failed: ${err.message}`;
  } finally {
    setExportBusy(false);
  }
}

// ----------------------------------------------------------------- calibration
async function onCalibrationTile() {
  try {
    $('lutStatus').textContent = 'Generating 64-patch tile…';
    const res = await generateCalibrationTile(state.bundle === 'solid4' ? 'cmyw' : state.bundle, $('optProcess').value, {});
    state.calibManifest = res.manifest;
    download(res.bytes, 'pixelforge_64patch_calibration_tile.3mf');
    $('lutStatus').textContent = `Tile exported · ${res.manifest.patchCount} patches · ${fmt(res.manifest.widthMm, 1)}×${fmt(res.manifest.heightMm, 1)}mm · triangles ${res.manifest.verification.totalTriangles?.toLocaleString() ?? '—'}`;
  } catch (err) {
    $('lutStatus').textContent = `Tile failed: ${err.message}`;
  }
}

function downloadManifest(manifest) {
  const m = manifest || state.calibManifest;
  if (m) { download(new Blob([JSON.stringify(m, null, 2)], { type: 'application/json' }), 'pixelforge_calibration_manifest.json'); return; }
  // Generate manifest without re-exporting tile bytes to the user.
  generateCalibrationTile(state.bundle === 'solid4' ? 'cmyw' : state.bundle, $('optProcess').value, {}).then((res) => {
    state.calibManifest = res.manifest;
    download(new Blob([JSON.stringify(res.manifest, null, 2)], { type: 'application/json' }), 'pixelforge_calibration_manifest.json');
  });
}

// ------------------------------------------------------------------- benchmark
async function loadBenchmark() {
  const tbody = $('benchTable').querySelector('tbody');
  const intro = $('benchIntro');
  try {
    const res = await fetch('./benchmarks/u1_orca_benchmark.json', { cache: 'no-cache' });
    if (!res.ok) throw new Error(`HTTP ${res.status}`);
    const data = await res.json();
    const fmtTime = (sec) => {
      if (typeof sec !== 'number') return '—';
      const h = Math.floor(sec / 3600), m = Math.floor((sec % 3600) / 60), s = Math.round(sec % 60);
      return h ? `${h}h ${m}m ${s}s` : `${m}m ${s}s`;
    };
    const rows = [];
    const presets = Array.isArray(data.presets) ? data.presets : [];
    for (const p of presets) {
      const slices = Array.isArray(p.slices) && p.slices.length ? p.slices : [p.slice].filter(Boolean);
      const rec = slices.find((x) => x.note === 'recommended') || slices[0];
      if (!rec) continue;
      const sl = rec.slice && rec.slice.sliced ? rec.slice.sliced : null;
      const meshInfo = rec.mesh || {};
      const b = p.bundles || {};
      const solidMean = b.solid4 && b.solid4.meanDeltaE00;
      const recBundle = p.recommendedBundle || rec.bundleId;
      const recMean = b[recBundle] && b[recBundle].meanDeltaE00;
      const saved = (typeof solidMean === 'number' && typeof recMean === 'number' && solidMean > 0)
        ? `${(((solidMean - recMean) / solidMean) * 100).toFixed(1)}%` : '—';
      const vm = rec.manifold && rec.manifold.verifyMeshResult ? rec.manifold.verifyMeshResult : null;
      const nonMan = vm ? (vm.totalNonManifoldEdges ?? (vm.results || []).reduce((a, r) => a + (r.nonManifoldEdges || 0), 0)) : undefined;
      const manifoldTxt = vm && vm.ok === true && (nonMan === 0 || nonMan === undefined) ? '<span class="manifold-pass">PASS (0 err)</span>' : (vm ? 'Fail' : '—');
      const totalLayers = sl ? sl.totalLayers : undefined;
      const layersTxt = typeof totalLayers === 'number' ? `${totalLayers} (${meshInfo.opticalLayers ?? data.config?.opticalLayers ?? '—'} opt)` : `${meshInfo.opticalLayers ?? data.config?.opticalLayers ?? '—'} opt`;
      rows.push(`<tr><td>${escapeHtml(p.name || rec.name || p.id)}</td><td>${escapeHtml(recBundle)}</td><td class="mono">${layersTxt}</td><td class="mono">${sl ? sl.totalToolChanges : '—'}</td><td class="mono">${sl ? fmtTime(sl.estimatedTimeSec) : '—'}</td><td class="mono">${sl && typeof sl.totalFilamentG === 'number' ? sl.totalFilamentG.toFixed(2) + ' g' : '—'}</td><td class="mono">${manifoldTxt}</td><td class="mono">${typeof recMean === 'number' ? recMean.toFixed(2) : '—'}</td><td class="mono">${saved}</td></tr>`);
    }
    const cal = data.calibrationTile;
    if (cal) {
      const sl = cal.slice && cal.slice.sliced ? cal.slice.sliced : null;
      const mi = cal.mesh || {};
      const calVm = cal.manifold && cal.manifold.verifyMeshResult ? cal.manifold.verifyMeshResult : null;
      const calNonMan = calVm ? (calVm.totalNonManifoldEdges ?? (calVm.results || []).reduce((a, r) => a + (r.nonManifoldEdges || 0), 0)) : undefined;
      const calManifoldTxt = calVm && calVm.ok === true && (calNonMan === 0 || calNonMan === undefined) ? '<span class="manifold-pass">PASS (0 err)</span>' : (calVm ? 'Fail' : '—');
      const calLayersTxt = sl && typeof sl.totalLayers === 'number' ? `${sl.totalLayers} (${mi.opticalLayers ?? cal.opticalLayers ?? data.config?.opticalLayers ?? '—'} opt)` : `${mi.opticalLayers ?? cal.opticalLayers ?? data.config?.opticalLayers ?? '—'} opt`;
      rows.push(`<tr><td>64-Patch Calibration Tile</td><td>cmyw</td><td class="mono">${calLayersTxt}</td><td class="mono">${sl ? sl.totalToolChanges : '—'}</td><td class="mono">${sl ? fmtTime(sl.estimatedTimeSec) : '—'}</td><td class="mono">${sl && typeof sl.totalFilamentG === 'number' ? sl.totalFilamentG.toFixed(2) + ' g' : '—'}</td><td class="mono">${calManifoldTxt}</td><td class="mono">—</td><td class="mono">—</td></tr>`);
    }
    if (!rows.length) throw new Error('No preset slices in benchmark file');
    tbody.innerHTML = rows.join('');
    // Iteration log (Trial 1 → 2 → 3 → 4)
    const iterBody = document.querySelector('#iterationTable tbody');
    if (iterBody) {
      const ic = data.iterationComparison || {};
      const trialLabel = (key) => key.includes('v2_2') || key.includes('zsplit') ? 'Trial 4' : key.startsWith('v2_0') ? 'Trial 2' : key.startsWith('v2_1') ? 'Trial 3' : 'Trial 1';
      const irows = [];
      for (const p of presets) {
        const entry = ic[p.id];
        const cfgs = entry && Array.isArray(entry.configs) ? entry.configs : [];
        // Trial 1 row from preset bundles/slices (legacy 4-color)
        const b = p.bundles || {};
        // Trial 1 Legacy was only actually sliced/measured for the Steel anchor
        // (124 swaps · 1h 43m 39s · 3.72g); never duplicate it onto other presets.
        if (p.id === 'steel_anchor' && b.solid4) irows.push(`<tr><td>${escapeHtml(p.name || p.id)}</td><td class="mono">Trial 1</td><td>Legacy 4-Color</td><td class="mono">—</td><td class="mono">124</td><td class="mono">${fmtTime(1 * 3600 + 43 * 60 + 39)}</td><td class="mono">${fmt(b.solid4.meanDeltaE00)}</td><td class="mono">—</td></tr>`);
        for (const c of cfgs) {
          const sl = c.slice && c.slice.sliced ? c.slice.sliced : null;
          const vm = c.manifold && c.manifold.verifyMeshResult ? c.manifold.verifyMeshResult : null;
          const manTxt = vm && vm.ok ? '<span class="manifold-pass">PASS (0 err)</span>' : vm ? 'Fail' : '—';
          irows.push(`<tr><td>${escapeHtml(p.name || p.id)}</td><td class="mono">${trialLabel(c.key)}</td><td>${escapeHtml(c.label || c.key)}</td><td class="mono">${sl ? sl.totalLayers : '—'}</td><td class="mono">${sl ? sl.totalToolChanges : '—'}</td><td class="mono">${sl ? fmtTime(sl.estimatedTimeSec) : '—'}</td><td class="mono">${fmt(c.stats && c.stats.meanDeltaE00)}</td><td class="mono">${manTxt}</td></tr>`);
        }
      }
      iterBody.innerHTML = irows.length ? irows.join('') : '<tr><td colspan="8" class="muted">No iterationComparison data</td></tr>';
    }
    const fmtUtc = (iso) => {
      const d = new Date(iso);
      if (Number.isNaN(d.getTime())) return '';
      const p2 = (n) => String(n).padStart(2, '0');
      return `${d.getUTCFullYear()}-${p2(d.getUTCMonth() + 1)}-${p2(d.getUTCDate())} ${p2(d.getUTCHours())}:${p2(d.getUTCMinutes())} UTC`;
    };
    const when = data.generatedAt ? fmtUtc(data.generatedAt) : '';
    const ver = (data.presets && data.presets[0] && data.presets[0].slices && data.presets[0].slices[0] && data.presets[0].slices[0].slice && data.presets[0].slices[0].slice.sliced && data.presets[0].slices[0].slice.sliced.slicerVersion) || 'Snapmaker Orca 2.4.3';
    const verClean = ver.replace(/^generated by\s+/i, '').replace(/\s+on\s+\d{4}-\d{2}-\d{2}.*$/, '');
    intro.textContent = `${verClean.includes('Orca') ? verClean : 'Snapmaker Orca 2.4.3'}${when ? ' · ' + when : ''} — headless slicing of every preset + the 64-patch tile with official U1 profiles: printer "Snapmaker U1 (0.4 nozzle)", process "0.10mm Color Mixing @Snapmaker U1", filament "Snapmaker PLA Full Spectrum @U1".`;
  } catch (err) {
    tbody.innerHTML = `<tr><td colspan="9" class="muted">Benchmark data not loaded (${escapeHtml(err.message)}). Run <span class="mono">node scripts/benchmark_u1_orca.mjs</span> to generate benchmarks/u1_orca_benchmark.json, then reload — or view the numbers in the live ΔE strip above.</td></tr>`;
    intro.textContent = 'Verified benchmark file not available in this deployment yet.';
  }
}
function escapeHtml(s) {
  return String(s ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
}

// ------------------------------------------------------------------------ init
function syncOutputs() {
  $('outGridHeight').textContent = `${$('optGridHeight').value}px`;
  $('outMaxColors').textContent = $('optMaxColors').value;
  $('outSwordLength').textContent = `${$('optSwordLength').value}mm`;
  $('outTotalDepth').textContent = `${Number($('optTotalDepth').value).toFixed(2)}mm`;
  $('outExplode').textContent = `${$('optExplode').value}%`;
}

function wire() {
  buildPresetGallery();
  renderSwatches();

  state.viewer = createExplodedViewer($('viewer3d'), { showComposite: false });
  attachLoupe($('canvasSource'), false);
  attachLoupe($('canvasPreview'), true);

  $('btnTryRaw').addEventListener('click', async () => {
    applyBundle('zsplit_cmykw');
    $('optPixelize').checked = true;
    await loadDataUrl(RAW_ARTWORK_SAMPLE.dataUrl, RAW_ARTWORK_SAMPLE.name, true);
  });
  $('fileUpload').addEventListener('change', (e) => { loadFile(e.target.files[0]); e.target.value = ''; });
  $('btnTileTop').addEventListener('click', onCalibrationTile);
  $('btnTile').addEventListener('click', onCalibrationTile);
  $('btnManifest').addEventListener('click', () => downloadManifest());
  $('btnResetLut').addEventListener('click', () => {
    state.lut = null;
    $('lutStatus').textContent = 'LUT: theoretical TD restored (measured LUT cleared)';
    recompute();
  });
  $('fileLut').addEventListener('change', async (e) => {
    const f = e.target.files[0]; e.target.value = '';
    if (!f) return;
    try {
      const text = await f.text();
      const lut = parseCalibrationLut(text);
      state.lut = lut;
      const errs = lut.errors && lut.errors.length ? ` (${lut.errors.length} patch errors skipped)` : '';
      $('lutStatus').textContent = `Measured LUT imported · ${lut.entries ? lut.entries.length : 0} patches${errs}`;
      recompute();
    } catch (err) {
      $('lutStatus').textContent = `LUT import failed: ${err.message}`;
    }
  });

  document.querySelectorAll('.bundle-btn').forEach((btn) => {
    btn.addEventListener('click', () => {
      document.querySelectorAll('.bundle-btn').forEach((b) => b.classList.toggle('active', b === btn));
      state.bundle = btn.dataset.bundle;
      updateBundleHint();
      recompute();
    });
  });

  document.querySelectorAll('.kzone-chip').forEach((chip) => {
    chip.addEventListener('click', () => {
      state.kZoneLayers = Number(chip.dataset.kzone) || 1;
      document.querySelectorAll('.kzone-chip').forEach((c) => c.classList.toggle('active', c === chip));
      updateBundleHint();
      recompute();
    });
  });

  const recomputeIds = ['optBgMode', 'optPalette', 'optProcess', 'optOpticalLayers', 'optOrientation', 'optRecess'];
  recomputeIds.forEach((id) => $(id).addEventListener('change', () => { updateBundleHint(); recompute(); }));
  ['optPixelize', 'optFitCanvas', 'optSelOut', 'optPreserveOutlines', 'optGuard', 'optKeyring'].forEach((id) =>
    $(id).addEventListener('change', recompute));
  ['optGridHeight', 'optMaxColors', 'optSwordLength', 'optTotalDepth'].forEach((id) =>
    $(id).addEventListener('input', () => { syncOutputs(); recompute(); }));

  $('btnDownloadPixelized').addEventListener('click', () => {
    const p = state.processed;
    if (!p) return;
    const c = document.createElement('canvas'); c.width = p.w; c.height = p.h;
    const g = c.getContext('2d');
    g.putImageData(new ImageData(new Uint8ClampedArray(p.rgba), p.w, p.h), 0, 0);
    c.toBlob((blob) => { if (blob) download(blob, `${slug(state.raw ? state.raw.name : 'pixelized')}_pixelized.png`); }, 'image/png');
  });

  document.querySelectorAll('.view-tab').forEach((tab) => {
    tab.addEventListener('click', () => activateView(tab.dataset.view));
  });
  $('btnStage1Toggle')?.addEventListener('click', () => setStage1Collapsed(!$('stage1Body').hidden));

  $('optExplode').addEventListener('input', () => {
    syncOutputs();
    if (state.viewer) state.viewer.setExplode(Number($('optExplode').value) / 100);
  });
  $('optComposite').addEventListener('change', () => {
    if (state.viewer) state.viewer.setShowComposite($('optComposite').checked);
  });
  $('btnResetView').addEventListener('click', () => { if (state.viewer) state.viewer.resetView(); });
  $('toolFilter').addEventListener('click', (e) => {
    const b = e.target.closest('[data-tool]');
    if (!b || !state.viewer) return;
    $('toolFilter').querySelectorAll('.chip').forEach((c) => c.classList.toggle('active', c === b));
    state.viewer.setToolFilter(Number(b.dataset.tool));
  });

  $('btnExport3mf').addEventListener('click', onExport3mf);
  $('btnExportHeader')?.addEventListener('click', onExport3mf);
  $('btnExportStl').addEventListener('click', onExportStl);
  $('btnExportNativeMix')?.addEventListener('click', onExportNativeMix);
  $('btnPrintGuide')?.addEventListener('click', () => {
    const guide = $('printGuide'), btn = $('btnPrintGuide');
    guide.hidden = !guide.hidden;
    btn.setAttribute('aria-expanded', guide.hidden ? 'false' : 'true');
    btn.classList.toggle('btn-primary', !guide.hidden);
  });

  // drag & drop anywhere
  let dragDepth = 0;
  window.addEventListener('dragenter', (e) => {
    if (e.dataTransfer && [...e.dataTransfer.types].includes('Files')) {
      dragDepth++; $('dropOverlay').hidden = false; document.body.classList.add('dragging');
    }
  });
  window.addEventListener('dragleave', () => {
    dragDepth = Math.max(0, dragDepth - 1);
    if (!dragDepth) { $('dropOverlay').hidden = true; document.body.classList.remove('dragging'); }
  });
  window.addEventListener('dragover', (e) => { if (e.dataTransfer && [...e.dataTransfer.types].includes('Files')) e.preventDefault(); });
  window.addEventListener('drop', (e) => {
    e.preventDefault(); dragDepth = 0;
    $('dropOverlay').hidden = true; document.body.classList.remove('dragging');
    const f = e.dataTransfer && e.dataTransfer.files && e.dataTransfer.files[0];
    if (f) loadFile(f);
  });

  syncOutputs();
  updateBundleHint();
}

async function init() {
  wire();
  loadBenchmark();
  const hero = SWORD_PRESETS.find((p) => p.id === 'e02_fire') || SWORD_PRESETS[0];
  if (hero) await loadDataUrl(hero.dataUrl, hero.name, false);
}

init().catch((err) => {
  console.error(err);
  $('computeStatus').textContent = `Startup error: ${err.message}`;
});
