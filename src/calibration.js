// PixelForge v2 - Day-1 Snapmaker U1 calibration tile + measured-LUT parsing.
// Pure ES module; imports the optical/mesher/exporter cores.

import { buildOpticalPalette, normalizeBundleId, rgbToLab, getProcessPreset, canonicalStacks, buildZSplitStacks } from './optical.js';
import { buildToolheadMeshes, verifyMeshResult } from './mesher.js';
import { exportU13mf } from './export3mf.js';

function systematicStacks(N = 10, palette = null, bundleId = null) {
  const stacks = [];
  const add = (s) => { if (s.length === N) stacks.push(s.slice()); };
  const reps = [...new Set([1, Math.ceil(N * 0.25), Math.ceil(N * 0.5), Math.ceil(N * 0.75), N])];
  // monochrome ramps: 4 tools x representative depths (rest filled with tool 3)
  for (let t = 0; t < 4; t++) for (const k of reps) {
    add([...Array(k).fill(t), ...Array(N - k).fill(3)]);
  }
  // two-colour mixes: 3 CMY pairs x 4 splits (proportional to N)
  for (const [a, b] of [[0, 1], [0, 2], [1, 2]]) {
    for (const fa of [0.8, 0.6, 0.4, 0.2]) {
      const ka = Math.max(1, Math.round(N * fa));
      add([...Array(ka).fill(a), ...Array(N - ka).fill(b)]);
    }
  }
  // three-colour mixes: 4 triples x 4 distributions (proportional to N)
  for (const [a, b, c] of [[0, 1, 2], [0, 1, 3], [0, 2, 3], [1, 2, 3]]) {
    for (const [fa, fb] of [[0.4, 0.4], [0.2, 0.4], [0.4, 0.2], [0.2, 0.6]]) {
      const na = Math.max(1, Math.round(N * fa)), nb = Math.max(1, Math.round(N * fb));
      const nc = Math.max(0, N - na - nb);
      add([...Array(na).fill(a), ...Array(nb).fill(b), ...Array(nc).fill(c)]);
    }
  }
  // reflector tints: single colour layer over/under reflector
  for (let t = 0; t < 4; t++) {
    add([t, ...Array(N - 1).fill(3)]);
    add([...Array(N - 1).fill(3), t]);
  }
  // dark / mixed neutrals: repeating balanced patterns truncated to N
  const darkSeeds = [[0, 1, 2, 3], [2, 1, 0, 3], [0, 2, 1, 0], [1, 0, 2, 1],
                     [3, 0, 1, 2], [2, 0, 1, 3], [1, 2, 0, 2], [0, 0, 1, 2]];
  for (const seed of darkSeeds) add(Array.from({ length: N }, (_, i) => seed[i % seed.length]));
  // Dedupe, keep only stacks the palette can predict (deep canonical set),
  // then fill remaining slots with a deterministic stride over canonicalStacks.
  const seen = new Set(), out = [];
  for (const s of stacks) {
    const k = s.join(',');
    if (seen.has(k)) continue;
    if (palette && !palette.byStack.has(k)) continue;
    seen.add(k); out.push(s);
  }
  if (bundleId === 'zsplit_cmykw') {
    const zpool = buildZSplitStacks(N).filter((s) => s[0] !== 3 && s.includes(4) && (!palette || palette.byStack.has(s.join(','))));
    out.length = 0; seen.clear();
    const step = Math.max(1, Math.floor(zpool.length / 64));
    for (let i = 0; out.length < 64 && i < zpool.length; i += step) {
      const k = zpool[i].join(','); if (!seen.has(k)) { seen.add(k); out.push(zpool[i].slice()); }
    }
    for (let i = 0; out.length < 64 && i < zpool.length; i++) {
      const k = zpool[i].join(','); if (!seen.has(k)) { seen.add(k); out.push(zpool[i].slice()); }
    }
    return out.slice(0, 64);
  }
  const pool = canonicalStacks(N);
  for (let i = 0; out.length < 64 && i < pool.length; i += 37) {
    const k = pool[i].join(',');
    if (!seen.has(k)) { seen.add(k); out.push(pool[i].slice()); }
  }
  for (let i = 0; out.length < 64 && i < pool.length; i++) {
    const k = pool[i].join(',');
    if (!seen.has(k)) { seen.add(k); out.push(pool[i].slice()); }
  }
  return out.slice(0, 64);
}

/**
 * Generate the 64-patch (8x8) calibration tile.
 * Each patch is 6x6 cells with a 1px gap; default pitch 1.0mm -> ~59mm tile.
 * Returns Promise<{bytes, manifest, meshResult, stackPlan, verification}>.
 */
export async function generateCalibrationTile(bundleId = 'cmyw', processId = 'u1_04_color_mixing', options = {}) {
  const bundle = normalizeBundleId(bundleId);
  const proc = getProcessPreset(processId);
  const pitchMm = options.pitchMm ?? options.cellMm ?? 1.0;
  const layerHeightMm = options.layerHeightMm ?? proc.layerHeight;
  const reflectorHeightMm = options.reflectorHeightMm ?? proc.reflectorHeight;
  const opticalLayers = options.opticalLayers ?? proc.opticalLayers;
  const totalDepthMm = options.totalDepthMm ?? (opticalLayers * layerHeightMm + reflectorHeightMm + 1.0);

  const palette = buildOpticalPalette(bundle, { processId, opticalLayers, layerHeight: layerHeightMm, customLut: options.customLut });

  const stacks64 = systematicStacks(opticalLayers, palette, bundle);
  if (stacks64.length !== 64) throw new Error(`calibration stack generation produced ${stacks64.length} patches, expected 64`);

  const patchCells = options.patchCells ?? 6;
  const gapPx = 1;
  const marginPx = 2;
  const cols = 8, rows = 8;
  const W = marginPx * 2 + cols * patchCells + (cols - 1) * gapPx;
  const H = marginPx * 2 + rows * patchCells + (rows - 1) * gapPx;

  const pixStacks = new Array(W * H).fill(null);
  const patches = [];
  stacks64.forEach((stack, i) => {
    const row = Math.floor(i / cols), col = i % cols;
    const x0 = marginPx + col * (patchCells + gapPx);
    const y0 = marginPx + row * (patchCells + gapPx);
    for (let dy = 0; dy < patchCells; dy++) for (let dx = 0; dx < patchCells; dx++) {
      pixStacks[(y0 + dy) * W + (x0 + dx)] = stack.slice();
    }
    const entry = palette.byStack.get(stack.join(','));
    patches.push({
      id: i, patchId: i, row, col,
      stack: stack.slice(), layers: stack.slice(),
      toolSequence: stack.map((t) => t + 1), // 1-based extruder numbers
      hex: entry ? entry.hex : null,
      theoreticalHex: entry ? entry.hex : null,
      rgb: entry ? entry.rgb.slice() : null,
      lab: entry ? entry.lab.slice() : null,
    });
  });

  // Orientation notch: cut a 3x3 square from the top-left corner.
  const notch = options.notchPx ?? 3;
  for (let y = 0; y < notch; y++) for (let x = 0; x < notch; x++) pixStacks[y * W + x] = null;

  const stackPlan = { width: W, height: H, stack: pixStacks, bundleId: bundle, processId };
  const meshResult = buildToolheadMeshes(stackPlan, {
    pitchMm, layerHeightMm, reflectorHeightMm: options.reflectorHeightMm ?? proc.reflectorHeight,
    totalDepthMm, bundleId: bundle, nozzleMm: options.nozzleMm ?? proc.nozzleMm,
  });
  const verification = verifyMeshResult(meshResult);
  const bytes = await exportU13mf(meshResult, { bundleId: bundle, title: 'PixelForge Calibration Tile' });

  const manifest = {
    format: 'pixelforge-calibration-lut/v1',
    bundleId: bundle, processId,
    patchCount: patches.length, patches,
    grid: { cols, rows, patchCells, gapPx, marginPx, widthPx: W, heightPx: H },
    pitchMm, cellMm: pitchMm, totalDepthMm,
    widthMm: W * pitchMm, heightMm: H * pitchMm,
    opticalLayers, layerHeightMm, reflectorHeightMm,
    notch: { corner: 'top-left', sizePx: notch },
    filaments: palette.filaments.map((f) => ({ id: f.id, name: f.name, hex: f.hex, sku: f.sku, tdMm: f.tdMm })),
    verification: { ok: verification.ok, totalTriangles: verification.totalTriangles },
  };
  return { bytes, manifest, meshResult, stackPlan, verification, palette };
}

function parseHexColor(v) {
  if (Array.isArray(v)) {
    if (v.length < 3 || v.some((x) => typeof x !== 'number' || !Number.isFinite(x))) return null;
    return v.slice(0, 3).map((x) => Math.max(0, Math.min(255, Math.round(x))));
  }
  if (typeof v === 'string') {
    const h = v.replace(/^#/, '');
    if (/^[0-9a-fA-F]{6}$/.test(h)) return [parseInt(h.slice(0, 2), 16), parseInt(h.slice(2, 4), 16), parseInt(h.slice(4, 6), 16)];
    if (/^[0-9a-fA-F]{3}$/.test(h)) return [...h].map((c) => parseInt(c + c, 16));
  }
  return null;
}
const toHex = (rgb) => '#' + rgb.map((v) => v.toString(16).padStart(2, '0').toUpperCase()).join('');

/**
 * Parse and validate a measured calibration LUT JSON.
 * Accepted shapes:
 *   { filaments?: {...}, patches: [{id, stack:[...], hex|rgb|measuredHex}] }
 *   { filaments?: {...}, patchOverrides: { "0,1,2,3,3": "#hex" | [r,g,b] | {hex} } }
 *   [ {stack, hex}, ... ]
 * Throws TypeError on invalid JSON / non-object top level; per-entry problems
 * are collected in `errors` and the entry is skipped.
 * Returns a customLut-compatible object: {filaments, patchOverrides, entries, errors, ok}
 */
export function parseCalibrationLut(jsonText) {
  let data;
  if (typeof jsonText === 'string') {
    try { data = JSON.parse(jsonText); }
    catch (e) { throw new TypeError(`Invalid calibration LUT JSON: ${e.message}`); }
  } else data = jsonText;
  if (Array.isArray(data)) data = { patches: data };
  if (!data || typeof data !== 'object') throw new TypeError('Calibration LUT must be a JSON object or array');

  const errors = [], entries = [], patchOverrides = {};
  let filaments = data.filaments ?? null;
  if (filaments !== undefined && filaments !== null && typeof filaments !== 'object') {
    errors.push('filaments must be an object map');
    filaments = null;
  }
  // Validate filament hexes when present.
  const cleanFilaments = {};
  if (filaments && typeof filaments === 'object') {
    for (const [k, v] of Object.entries(filaments)) {
      const hexVal = v && typeof v === 'object' ? (v.hex ?? v.color) : v;
      const rgb = parseHexColor(hexVal);
      if (!rgb) { errors.push(`filament ${k}: invalid colour`); continue; }
      cleanFilaments[k] = toHex(rgb);
    }
  }

  const addEntry = (stackRaw, colorRaw, idRaw) => {
    let bad = false;
    if (!Array.isArray(stackRaw) || stackRaw.some((t) => !Number.isInteger(t) || t < 0 || t > 4)) {
      errors.push(`patch ${idRaw ?? '?'}: stack must be an array of toolheads 0..4, got ${JSON.stringify(stackRaw)}`);
      bad = true;
    }
    const rgb = parseHexColor(colorRaw);
    if (!rgb) {
      errors.push(`patch ${idRaw ?? (Array.isArray(stackRaw) ? stackRaw.join(',') : '?')}: invalid measured colour ${JSON.stringify(colorRaw)}`);
      bad = true;
    }
    if (bad) return;
    const hex = toHex(rgb);
    const entry = { id: idRaw ?? null, stack: stackRaw.slice(), hex, rgb, lab: rgbToLab(rgb) };
    entries.push(entry);
    patchOverrides[stackRaw.join(',')] = hex;
  };

  const patches = data.patches ?? data.patchOverridesRecords ?? null;
  if (Array.isArray(patches)) {
    for (const p of patches) {
      if (!p || typeof p !== 'object') { errors.push('patch entry must be an object'); continue; }
      addEntry(p.stack ?? p.layers ?? p.toolSequence, p.measuredHex || p.hex || p.color || p.rgb, p.id ?? p.patchId);
    }
  }
  const po = data.patchOverrides;
  if (po && typeof po === 'object' && !Array.isArray(po)) {
    for (const [k, v] of Object.entries(po)) {
      const stack = k.split(',').map((s) => parseInt(s.trim(), 10));
      addEntry(stack, (v && typeof v === 'object' && !Array.isArray(v)) ? (v.measuredHex || v.hex || v.color || v.rgb) : v, k);
    }
  }
  if (!entries.length && !errors.length) errors.push('no calibration patches found in LUT');

  return {
    ok: errors.length === 0,
    errors,
    filaments: Object.keys(cleanFilaments).length ? cleanFilaments : (filaments ?? undefined),
    patchOverrides,
    entries,
    bundleId: data.bundleId ?? data.bundle ?? undefined,
  };
}
