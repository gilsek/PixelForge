import { test } from 'node:test';
import assert from 'node:assert/strict';
import * as fs from 'node:fs';
import * as zlib from 'node:zlib';

import {
  buildOpticalPalette, deltaE2000, rgbToLab, hexToRgb,
  solveOpticalImage, solveSolid4Image, compareBundles,
  estimateU1VsSingleNozzle, layerStatsFromStacks, predictStackLinearRGB, kubelkaMunkLayer,
  PROCESS_PRESETS, FILAMENTS, bundleFilaments, canonicalStacks, predictTransmissiveLinearRGB,
  buildZSplitStacks, ZSPLIT_DEFAULT_KZONE_LAYERS,
} from '../src/optical.js';
import {
  buildToolheadMeshes, meshOccupancy, verifyManifold, verifyMeshResult,
  cropGrid, findThinPixels, fixSilhouetteDiagonals, thickenSilhouette, addKeyringLoop,
} from '../src/mesher.js';
import { SWORD_PRESETS } from '../src/presets.js';
import { exportU13mf, exportBinarySTL, zipDeflate, crc32, buildProjectSettingsConfig } from '../src/export3mf.js';
import { generateCalibrationTile, parseCalibrationLut } from '../src/calibration.js';
import {
  getNativeMixSpools, solveNativeMixImage, buildNativeMixMeshes, exportNativeMix3mf,
} from '../src/native_mix.js';


// ---------- helpers ----------

function makeSprite(w, h) {
  const rgba = new Uint8ClampedArray(w * h * 4);
  const palette = [
    [200, 40, 40], [40, 120, 220], [240, 200, 40], [40, 180, 90], [240, 140, 30],
    [150, 80, 200], [30, 30, 30], [245, 245, 245], [20, 200, 200], [230, 90, 160],
  ];
  for (let y = 0; y < h; y++) for (let x = 0; x < w; x++) {
    const inside = x > 4 && x < w - 4 && y > 4 && y < h - 4;
    if (!inside) continue;
    const border = x < 8 || x >= w - 8 || y < 8 || y >= h - 8;
    const circ = Math.hypot(x - w / 2, y - h / 2) < 10;
    const col = border ? [25, 25, 35] : circ ? palette[7] : palette[((x >> 2) + (y >> 4) * 3) % palette.length];
    const k = (y * w + x) * 4;
    rgba[k] = col[0]; rgba[k + 1] = col[1]; rgba[k + 2] = col[2]; rgba[k + 3] = 255;
  }
  return rgba;
}

function decodePng(buf) {
  let off = 8, w = 0, h = 0, bitDepth = 0, colorType = 0;
  const idat = [];
  while (off < buf.length) {
    const len = buf.readUInt32BE(off);
    const type = buf.toString('ascii', off + 4, off + 8);
    const data = buf.subarray(off + 8, off + 8 + len);
    if (type === 'IHDR') { w = data.readUInt32BE(0); h = data.readUInt32BE(4); bitDepth = data[8]; colorType = data[9]; }
    else if (type === 'IDAT') idat.push(data);
    else if (type === 'IEND') break;
    off += 8 + len + 4;
  }
  assert.equal(bitDepth, 8);
  const channels = colorType === 6 ? 4 : colorType === 2 ? 3 : colorType === 0 ? 1 : 4;
  const raw = zlib.inflateSync(Buffer.concat(idat));
  const stride = w * channels;
  const out = new Uint8ClampedArray(w * h * 4);
  const prev = new Uint8Array(stride);
  let pos = 0;
  const paeth = (a, b, c) => { const p = a + b - c, pa = Math.abs(p - a), pb = Math.abs(p - b), pc = Math.abs(p - c); return pa <= pb && pa <= pc ? a : pb <= pc ? b : c; };
  for (let y = 0; y < h; y++) {
    const filter = raw[pos++];
    const line = raw.subarray(pos, pos + stride); pos += stride;
    const recon = new Uint8Array(stride);
    for (let i = 0; i < stride; i++) {
      const a = i >= channels ? recon[i - channels] : 0, b = prev[i], c = i >= channels ? prev[i - channels] : 0;
      let v = line[i];
      if (filter === 1) v = (v + a) & 255;
      else if (filter === 2) v = (v + b) & 255;
      else if (filter === 3) v = (v + ((a + b) >> 1)) & 255;
      else if (filter === 4) v = (v + paeth(a, b, c)) & 255;
      recon[i] = v;
    }
    prev.set(recon);
    for (let x = 0; x < w; x++) {
      const s = x * channels, d = (y * w + x) * 4;
      if (channels === 4) { out[d] = recon[s]; out[d + 1] = recon[s + 1]; out[d + 2] = recon[s + 2]; out[d + 3] = recon[s + 3]; }
      else if (channels === 3) { out[d] = recon[s]; out[d + 1] = recon[s + 1]; out[d + 2] = recon[s + 2]; out[d + 3] = 255; }
      else { out[d] = out[d + 1] = out[d + 2] = recon[s]; out[d + 3] = 255; }
    }
  }
  return { rgba: out, w, h };
}

function readZip(bytes) {
  const files = new Map();
  const dv = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  let off = 0;
  while (off + 30 <= bytes.length && dv.getUint32(off, true) === 0x04034b50) {
    const method = dv.getUint16(off + 8, true);
    const crc = dv.getUint32(off + 14, true);
    const csize = dv.getUint32(off + 18, true);
    const usize = dv.getUint32(off + 22, true);
    const nlen = dv.getUint16(off + 26, true);
    const elen = dv.getUint16(off + 28, true);
    const name = new TextDecoder().decode(bytes.subarray(off + 30, off + 30 + nlen));
    const payload = bytes.subarray(off + 30 + nlen + elen, off + 30 + nlen + elen + csize);
    const data = method === 8 ? zlib.inflateRawSync(payload) : Buffer.from(payload);
    assert.equal(crc32(new Uint8Array(data)), crc, `CRC mismatch for ${name}`);
    assert.equal(data.length, usize, `size mismatch for ${name}`);
    files.set(name, { data: Buffer.from(data), method });
    off += 30 + nlen + elen + csize;
  }
  return files;
}

function assertManifoldResult(mr, label) {
  const v = verifyMeshResult(mr);
  assert.equal(v.ok, true, `${label}: ${JSON.stringify(v.results.filter((r) => !r.ok))}`);
  assert.equal(v.totalBoundaryEdges, 0, label);
  assert.equal(v.totalNonManifoldEdges, 0, label);
  return v;
}

// ---------- 1. Kubelka-Munk physics ----------

test('KM: physical range, no NaN, order sensitivity, saturation monotonicity', () => {
  for (const bundle of ['cmyw', 'cmyg']) {
    const pal = buildOpticalPalette(bundle, { opticalLayers: 5 });
    assert.equal(pal.entries.length, 1024);
    for (const e of pal.entries) {
      assert.ok(e.rgb.every((v) => Number.isFinite(v) && v >= 0 && v <= 255), `${bundle} ${e.stack}`);
      assert.ok(e.lab.every((v) => Number.isFinite(v)), `${bundle} ${e.stack}`);
    }
  }
  const pal6 = buildOpticalPalette('cmyw', { opticalLayers: 6 });
  assert.equal(pal6.entries.length, 4096);

  const pal = buildOpticalPalette('cmyw', { opticalLayers: 5 });
  const fwd = pal.byStack.get('0,1,2,3,0');
  const rev = pal.byStack.get('0,3,2,1,0');
  assert.notDeepEqual(fwd.rgb, rev.rgb, 'stack order must matter');

  // More cyan layers (front-loaded) -> red channel monotonically decreases.
  let prevRed = Infinity;
  for (let k = 1; k <= 5; k++) {
    const stack = [...Array(k).fill(0), ...Array(5 - k).fill(3)];
    const e = pal.byStack.get(stack.join(','));
    assert.ok(e.rgb[0] <= prevRed, `red channel should not increase at k=${k}: ${e.rgb[0]} !<= ${prevRed}`);
    prevRed = e.rgb[0];
  }

  // Direct KM layer: energy sanity at extreme thickness.
  const [r, t] = kubelkaMunkLayer([0.015, 0.5, 0.985], 5.5, 50);
  assert.ok(r.every((v) => v >= 0 && v <= 1) && t.every((v) => v >= 0 && v <= 1));
  assert.ok(r.every(Number.isFinite) && t.every(Number.isFinite));

  // Backing drives the zero-layer limit; white stack stays near white.
  const white = pal.byStack.get('3,3,3,3,3');
  assert.ok(white.rgb.every((v) => v > 230));
});

test('KM/process constants match the official Snapmaker U1 presets', () => {
  assert.deepEqual(FILAMENTS.map((f) => f.hex), ['#00C3FF', '#F54399', '#FAE727', '#F5F4F2']);
  assert.deepEqual(FILAMENTS.map((f) => f.sku), ['34267', '34268', '34269', '34266']);
  assert.deepEqual(FILAMENTS.map((f) => f.tdMm), [5.5, 5.5, 9.5, 6.5]);
  assert.equal(bundleFilaments('cmyg')[3].hex, '#9199A4');
  assert.equal(bundleFilaments('cmyg')[3].sku, '34265');
  assert.equal(bundleFilaments('cmyg')[3].tdMm, 8.8);
  const p4 = PROCESS_PRESETS.u1_04_color_mixing;
  assert.equal(p4.nozzleMm, 0.4); assert.equal(p4.layerHeight, 0.10); assert.equal(p4.firstLayerHeight, 0.10);
  assert.equal(p4.opticalLayers, 10); assert.deepEqual(p4.opticalLayerOptions, [5, 8, 10, 12]);
  assert.equal(p4.reflectorHeight, 0.40); assert.equal(p4.wallGenerator, 'classic');
  assert.equal(p4.primeTowerVolume, 27); assert.equal(p4.swapTimeSec, 5); assert.deepEqual(p4.bedMm, [270, 270]);
  const p2 = PROCESS_PRESETS.u1_02_hq;
  assert.equal(p2.nozzleMm, 0.2); assert.equal(p2.layerHeight, 0.08); assert.equal(p2.primeTowerVolume, 18);
});

test('custom LUT overrides filament and patch colours', () => {
  const pal = buildOpticalPalette('cmyw', {
    opticalLayers: 5,
    customLut: {
      filaments: { T1: '#FF0000' },
      patchOverrides: { '0,0,0,0,0': '#123456' },
    },
  });
  const plain = buildOpticalPalette('cmyw', { opticalLayers: 5 });
  assert.equal(pal.byStack.get('1,1,1,1,1').hex, plain.byStack.get('1,1,1,1,1').hex);
  assert.notEqual(pal.byStack.get('1,1,1,1,1').overridden, true);
  assert.equal(pal.byStack.get('0,0,0,0,0').hex, '#123456');
  assert.equal(pal.byStack.get('0,0,0,0,0').overridden, true);
});

// ---------- 2. CIEDE2000 ----------

test('CIEDE2000 unit checks', () => {
  assert.equal(deltaE2000([10, 20, 30], [10, 20, 30]), 0);
  const bw = deltaE2000(rgbToLab([0, 0, 0]), rgbToLab([255, 255, 255]));
  assert.ok(Math.abs(bw - 100) < 0.1, `black-white = ${bw}`);
  const a = rgbToLab([200, 40, 40]), b = rgbToLab([40, 120, 220]);
  assert.ok(Math.abs(deltaE2000(a, b) - deltaE2000(b, a)) < 1e-9, 'symmetry');
  // Sharma reference pair No.1 (Lab) -> dE00 = 4.3065
  const ref = deltaE2000([50, 2.5, 0], [50, 0, -2.5]);
  assert.ok(Math.abs(ref - 4.3065) < 0.01, `reference pair = ${ref}`);
});

// ---------- 3. Image solving benchmarks ----------

test('synthetic multicolour sprite: Full Spectrum beats solid-4 clearly', () => {
  const rgba = makeSprite(64, 48);
  const solid = solveSolid4Image(rgba, 64, 48, {});
  const opt = solveOpticalImage(rgba, 64, 48, { bundleId: 'cmyw' });
  const optG = solveOpticalImage(rgba, 64, 48, { bundleId: 'cmyg' });
  assert.ok(opt.stats.meanDeltaE2000 < solid.stats.meanDeltaE2000 * 0.85,
    `optical ${opt.stats.meanDeltaE2000.toFixed(2)} vs solid ${solid.stats.meanDeltaE2000.toFixed(2)}`);
  assert.ok(solid.stats.uniqueColors <= 4);
  assert.ok(optG.stats.meanDeltaE2000 > 0);
});

test('compareBundles recommends the better bundle', () => {
  const rgba = makeSprite(48, 36);
  const cmp = compareBundles(rgba, 48, 36, {});
  assert.ok(['cmyw', 'cmyg', 'cmyk_dark', 'zsplit_cmykw'].includes(cmp.recommendedBundle));
  assert.ok(cmp.improvementRate > 0);
  assert.ok(cmp.solid4.stats.meanDeltaE2000 > cmp.bestMeanDeltaE2000);
});

test('alpha threshold, white-strip, micro-recess flags behave', () => {
  const rgba = new Uint8ClampedArray(8 * 4 * 4);
  for (let i = 0; i < 8 * 4; i++) {
    const k = i * 4;
    rgba[k] = 200; rgba[k + 1] = 50; rgba[k + 2] = 50; rgba[k + 3] = i % 8 < 4 ? 255 : 100;
  }
  const sol = solveOpticalImage(rgba, 8, 4, {});
  for (let y = 0; y < 4; y++) for (let x = 0; x < 8; x++) {
    assert.equal(sol.stacks[y * 8 + x] === null, x >= 4, `alpha at ${x},${y}`);
  }
  const dark = new Uint8ClampedArray(4 * 4 * 4);
  for (let i = 0; i < 16; i++) { const k = i * 4; dark[k] = 15; dark[k + 1] = 15; dark[k + 2] = 20; dark[k + 3] = 255; }
  const rec = solveOpticalImage(dark, 4, 4, { microRecessLayers: 2 });
  for (const s of rec.stacks) {
    assert.equal(s[0], -1); assert.equal(s[1], -1);
    assert.ok(s.slice(2).every((t) => t >= 0));
  }
});

test('embedded steel_anchor preset PNG: optical beats solid-4, fast enough', () => {
  const preset = SWORD_PRESETS.find((p) => p.id === 'steel_anchor');
  assert.ok(preset, 'steel_anchor preset present');
  const b64 = preset.dataUrl.split(',')[1] || preset.dataUrl;
  const { rgba, w, h } = decodePng(Buffer.from(b64, 'base64'));
  assert.ok(w > 0 && h > 0);
  const unique = new Set();
  for (let i = 0; i < w * h; i++) if (rgba[i * 4 + 3] >= 128) unique.add((rgba[i * 4] << 16) | (rgba[i * 4 + 1] << 8) | rgba[i * 4 + 2]);
  assert.ok(unique.size >= 15 && unique.size <= 60, `unique colours ${unique.size}`);

  solveOpticalImage(rgba, w, h, { bundleId: 'cmyw' }); // warm palette cache
  const t0 = performance.now();
  const opt = solveOpticalImage(rgba, w, h, { bundleId: 'cmyw' });
  const elapsed = performance.now() - t0;
  const solid = solveSolid4Image(rgba, w, h, {});
  console.log(`    sword128x192: optical ${elapsed.toFixed(1)}ms mean dE00 ${opt.stats.meanDeltaE2000.toFixed(2)} vs solid ${solid.stats.meanDeltaE2000.toFixed(2)}`);
  assert.ok(opt.stats.meanDeltaE2000 < solid.stats.meanDeltaE2000 * 0.85,
    `optical ${opt.stats.meanDeltaE2000} vs solid ${solid.stats.meanDeltaE2000}`);
  assert.ok(elapsed < 50, `solve took ${elapsed}ms`);
});

test('regression: achromatic pixels never drift to hot magenta / lime (steel_anchor)', () => {
  const preset = SWORD_PRESETS.find((p) => p.id === 'steel_anchor');
  assert.ok(preset, 'steel_anchor preset present');
  const b64 = preset.dataUrl.split(',')[1] || preset.dataUrl;
  const { rgba, w, h } = decodePng(Buffer.from(b64, 'base64'));
  for (const bundle of ['cmyg', 'cmyw']) {
    const res = solveOpticalImage(rgba, w, h, { bundleId: bundle });
    let n = 0, sumC = 0, maxC = 0, maxA = -Infinity, minA = Infinity;
    for (let i = 0; i < w * h; i++) {
      const k = i * 4;
      if (rgba[k + 3] < 128) continue;
      const tl = rgbToLab([rgba[k], rgba[k + 1], rgba[k + 2]]);
      if (Math.hypot(tl[1], tl[2]) >= 10) continue;
      const pl = rgbToLab([res.previewRgba[k], res.previewRgba[k + 1], res.previewRgba[k + 2]]);
      const pc = Math.hypot(pl[1], pl[2]);
      n++; sumC += pc; maxC = Math.max(maxC, pc);
      maxA = Math.max(maxA, pl[1]); minA = Math.min(minA, pl[1]);
      assert.ok(pl[1] <= 15, `${bundle} magenta drift a*=${pl[1].toFixed(1)} at pixel ${i}`);
      assert.ok(pl[1] >= -15, `${bundle} lime/green drift a*=${pl[1].toFixed(1)} at pixel ${i}`);
    }
    assert.ok(n > 0, `${bundle}: low-chroma pixels present`);
    assert.ok(sumC / n < 10, `${bundle}: mean pred C* ${(sumC / n).toFixed(2)} < 10 (n=${n}, maxC=${maxC.toFixed(2)})`);
    assert.ok(maxA < 12, `${bundle}: max pred a* ${maxA.toFixed(2)} < 12`);
    console.log(`    achromatic ${bundle}: n=${n} meanC=${(sumC / n).toFixed(2)} maxC=${maxC.toFixed(2)} maxA=${maxA.toFixed(2)} minA=${minA.toFixed(2)}`);
  }
});

test('regression: steel_anchor cmyg + microRecess=1 never goes hot pink', () => {
  const preset = SWORD_PRESETS.find((p) => p.id === 'steel_anchor');
  assert.ok(preset, 'steel_anchor preset present');
  const b64 = preset.dataUrl.split(',')[1] || preset.dataUrl;
  const { rgba, w, h } = decodePng(Buffer.from(b64, 'base64'));
  for (const recess of [0, 1]) {
    const res = solveOpticalImage(rgba, w, h, { bundleId: 'cmyg', microRecessLayers: recess });
    let maxA = -Infinity;
    for (let i = 0; i < w * h; i++) {
      const k = i * 4;
      if (rgba[k + 3] < 128) continue;
      const tl = rgbToLab([rgba[k], rgba[k + 1], rgba[k + 2]]);
      if (Math.hypot(tl[1], tl[2]) >= 16) continue;
      const pl = rgbToLab([res.previewRgba[k], res.previewRgba[k + 1], res.previewRgba[k + 2]]);
      maxA = Math.max(maxA, pl[1]);
      assert.ok(pl[1] <= 10, `recess=${recess} magenta drift a*=${pl[1].toFixed(1)} at pixel ${i} input=${rgba[k]},${rgba[k + 1]},${rgba[k + 2]}`);
    }
    console.log(`    steel recess=${recess}: max pred a* ${maxA.toFixed(2)} (must be <= 10)`);
  }
  // explicit dark navy #121524 swatch must stay slate, not pink
  const sw = new Uint8ClampedArray(4 * 4 * 4);
  for (let i = 0; i < 16; i++) { sw.set([0x12, 0x15, 0x24, 255], i * 4); }
  const r1 = solveOpticalImage(sw, 4, 4, { bundleId: 'cmyg', microRecessLayers: 1 });
  const pl = rgbToLab([r1.previewRgba[0], r1.previewRgba[1], r1.previewRgba[2]]);
  assert.ok(pl[1] <= 10, `#121524 recess=1 drifted magenta a*=${pl[1].toFixed(1)}`);
});

// ---------- 4. Silhouette correction + mesher manifold ----------

test('silhouette helpers: crop, thin detection, thicken, diagonals, keyring', () => {
  const grid = [
    [-1, -1, -1, -1, -1],
    [-1, 0, 0, -1, -1],
    [-1, 0, -1, -1, -1],
    [-1, -1, -1, 1, -1],
    [-1, -1, -1, -1, -1],
  ];
  const cropped = cropGrid(grid);
  assert.equal(cropped.length, 3);
  assert.equal(cropped[0].length, 3);
  assert.ok(findThinPixels(grid).flat().some(Boolean), 'thin pixels detected');
  assert.ok(fixSilhouetteDiagonals([[0, -1], [-1, 0]]).length === 1);

  const thick = thickenSilhouette(grid);
  assert.ok(!findThinPixels(thick).flat().some(Boolean), 'no thin pixels after thicken');
  assert.equal(fixSilhouetteDiagonals(thick).length, 0);

  // Keyring loop: wall at least 2px - ring pixels form a closed annulus and
  // no ring pixel is 1px thin after thickening the combined silhouette.
  const base = Array.from({ length: 12 }, () => new Array(12).fill(0));
  const withRing = addKeyringLoop(base);
  assert.ok(withRing.length > 12, 'ring adds rows on top');
  assert.ok(withRing.flat().filter((v) => v >= 0).length > 12 * 12);
});

test('mesher: strict manifold in all modes', () => {
  const rgba = makeSprite(24, 18);
  const basePlan = solveOpticalImage(rgba, 24, 18, { bundleId: 'cmyw' }).stackPlan;

  const plain = buildToolheadMeshes(basePlan, { pitchMm: 1.0 });
  const v1 = assertManifoldResult(plain, 'plain');
  assert.ok(v1.totalTriangles > 0);
  // No internal overlap faces: volume is positive and each mesh is closed.
  for (const m of plain.meshes) {
    if (m.triangleCount) assert.ok(verifyManifold(m).signedVolume > 0, m.name);
  }
  assert.equal(plain.zLevels.length, 1 + 10 + 2);
  assert.ok(Math.abs(plain.zLevels[plain.zLevels.length - 1] - 2.4) < 1e-9);
  assert.ok(Math.abs(plain.totalDepthMm - 2.4) < 1e-9);

  const up = buildToolheadMeshes(basePlan, { pitchMm: 1.0, faceUp: true });
  assertManifoldResult(up, 'face-up');
  assert.equal(up.slabs[0].kind, 'backing');

  const recPlan = solveOpticalImage(rgba, 24, 18, { bundleId: 'cmyw', microRecessLayers: 2 }).stackPlan;
  const rec = buildToolheadMeshes(recPlan, { pitchMm: 1.0 });
  assertManifoldResult(rec, 'micro-recess');

  const guarded = buildToolheadMeshes(basePlan, { pitchMm: 1.0, printabilityGuard: true });
  assertManifoldResult(guarded, 'printability guard');

  const ring = buildToolheadMeshes(basePlan, { pitchMm: 1.0, keyringLoop: true });
  assertManifoldResult(ring, 'keyring loop');
  assert.ok(ring.height > 18);

  const guardedRing = buildToolheadMeshes(basePlan, { pitchMm: 1.0, printabilityGuard: true, keyringLoop: true, faceUp: true });
  assertManifoldResult(guardedRing, 'guard+keyring+face-up');

  const gray = buildToolheadMeshes(solveOpticalImage(rgba, 24, 18, { bundleId: 'cmyg' }).stackPlan, { pitchMm: 1.0, bundleId: 'cmyg' });
  assertManifoldResult(gray, 'cmyg');
  assert.equal(gray.meshes[3].name, 'T4_Gray_34265');
});

test('mesher warnings for pitch vs nozzle and bed overflow', () => {
  const plan = solveOpticalImage(makeSprite(16, 12), 16, 12, {}).stackPlan;
  const small = buildToolheadMeshes(plan, { pitchMm: 0.3, nozzleMm: 0.4 });
  assert.ok(small.warnings.some((w) => w.code === 'pitch_lt_nozzle'));
  assert.ok(small.warnings.some((w) => w.code === 'pitch_lt_1.5_nozzle'));
  const huge = buildToolheadMeshes(plan, { pitchMm: 30, nozzleMm: 0.4 });
  assert.ok(huge.warnings.some((w) => w.code === 'exceeds_bed'));
});

test('mesher: XZ/YZ/3D diagonal voxel pinches stay strict manifold', () => {
  const occOf = (cells) => {
    const occ = Array.from({ length: 2 }, () => Array.from({ length: 2 }, () => [false, false]));
    for (const [z, y, x] of cells) occ[z][y][x] = true;
    return occ;
  };
  const pinches = {
    'XZ pinch': [[0, 0, 0], [1, 0, 1]],
    'YZ pinch': [[0, 0, 0], [1, 1, 0]],
    '3D diagonal pinch': [[0, 0, 0], [1, 1, 1]],
    'XY pinch': [[0, 0, 0], [0, 1, 1]],
  };
  for (const [label, cells] of Object.entries(pinches)) {
    const mesh = meshOccupancy(occOf(cells), 1, [0, 1, 2]);
    const v = verifyManifold(mesh);
    assert.equal(v.ok, true, `${label}: ${JSON.stringify(v)}`);
    assert.equal(v.boundaryEdges, 0, label);
    assert.equal(v.nonManifoldEdges, 0, label);
  }
});

test('mesher: all 7 SWORD_PRESETS are strict manifold through optical stack', () => {
  assert.equal(SWORD_PRESETS.length, 7);
  for (const preset of SWORD_PRESETS) {
    const b64 = preset.dataUrl.split(',')[1] || preset.dataUrl;
    const { rgba, w, h } = decodePng(Buffer.from(b64, 'base64'));
    const plan = solveOpticalImage(rgba, w, h, { bundleId: 'cmyw' }).stackPlan;
    const mr = buildToolheadMeshes(plan, { pitchMm: 120 / Math.max(w, h) });
    assertManifoldResult(mr, preset.id);
  }
});

test('verifyManifold rejects an open mesh', () => {
  const open = { vertices: [[0, 0, 0], [1, 0, 0], [0, 1, 0]], triangles: [[0, 1, 2]] };
  const v = verifyManifold(open);
  assert.equal(v.ok, false);
  assert.ok(v.boundaryEdges > 0);
});

// ---------- 5. 3MF export ----------

test('exportU13mf: ZIP integrity, Snapmaker XML, extruder mapping', async () => {
  const plan = solveOpticalImage(makeSprite(20, 15), 20, 15, { bundleId: 'cmyw' }).stackPlan;
  const mr = buildToolheadMeshes(plan, { pitchMm: 1.2 });
  assertManifoldResult(mr, 'export source');
  const bytes = await exportU13mf(mr, { bundleId: 'cmyw', title: 'Test Sword' });
  assert.ok(bytes instanceof Uint8Array);
  const files = readZip(bytes);
  assert.equal(files.size, 7, [...files.keys()].join(','));
  for (const name of ['[Content_Types].xml', '_rels/.rels', '3D/_rels/3dmodel.model.rels', '3D/3dmodel.model', '3D/Objects/parts.model', 'Metadata/model_settings.config']) {
    assert.ok(files.has(name), `missing ${name}`);
  }
  const allText = [...files.values()].map((f) => f.data.toString('utf8')).join('\n');
  assert.ok(!/bambustudio/i.test(allText), 'BambuStudio must not appear');
  const model = files.get('3D/3dmodel.model').data.toString('utf8');
  assert.match(model, /Application">PixelForge \(Snapmaker U1 Full Spectrum\)</);
  assert.match(model, /<basematerials id="1">/);
  for (const hex of ['00C3FFFF', 'F54399FF', 'FAE727FF', 'F5F4F2FF']) {
    assert.ok(model.includes(`displaycolor="${hex}"`), `basematerial ${hex}`);
  }
  for (const nm of ['T1_Cyan_34267', 'T2_Magenta_34268', 'T3_Yellow_34269', 'T4_White_34266']) {
    assert.ok(model.includes(`name="${nm}"`), `object ${nm}`);
  }
  for (let t = 0; t < 4; t++) assert.ok(model.includes(`pid="1" pindex="${t}"`), `pindex ${t}`);
  assert.match(model, /<object id="5"[^>]*><components><component objectid="1"\/><component objectid="2"\/><component objectid="3"\/><component objectid="4"\/>/);
  // Vertex serialisation uses 3 decimal places.
  assert.match(model, /<vertex x="-?\d+\.\d{3}" y="-?\d+\.\d{3}" z="-?\d+\.\d{3}"\/>/);

  const cfg = files.get('Metadata/model_settings.config').data.toString('utf8');
  const extruders = [...cfg.matchAll(/<metadata key="extruder" value="(\d+)"\/>/g)].map((m) => m[1]);
  assert.deepEqual([...extruders].sort(), ['1', '2', '3', '4'], `extruders ${extruders}`);
  assert.equal(new Set(extruders).size, 4, 'no extruder collisions');
});

test('project_settings.config: standalone .3mf auto-loads U1 / 0.10mm / 4 colors', async () => {
  const plan = solveOpticalImage(makeSprite(12, 10), 12, 10, { bundleId: 'zsplit_cmykw' }).stackPlan;
  const mr = buildToolheadMeshes(plan, { pitchMm: 1.0, bundleId: 'zsplit_cmykw' });
  const files = readZip(await exportU13mf(mr, { bundleId: 'zsplit_cmykw' }));
  assert.ok(files.has('Metadata/project_settings.config'));
  const cfg = JSON.parse(files.get('Metadata/project_settings.config').data.toString('utf8'));
  assert.equal(cfg.printer_settings_id, 'Snapmaker U1 (0.4 nozzle)');
  assert.equal(cfg.print_settings_id, '0.10mm Color Mixing @Snapmaker U1 (0.4 nozzle)');
  assert.deepEqual(cfg.filament_settings_id, Array(4).fill('Snapmaker PLA Full Spectrum @U1 0.4 nozzle'));
  assert.deepEqual(cfg.filament_colour, ['#00C3FF', '#F54399', '#FAE727', '#181A1F']);
  assert.equal(cfg.layer_height, '0.1');
  assert.equal(cfg.initial_layer_print_height, '0.1');
  assert.equal(cfg.enable_prime_tower, '1');
  assert.deepEqual(cfg.compatible_printers, ['Snapmaker U1 (0.4 nozzle)']);
  assert.equal(cfg.bottom_shell_layers, '14');
  assert.equal(cfg.sparse_infill_density, '100%');
  assert.equal(Object.keys(cfg).length <= 25, true);
  for (const bad of ['type', 'inherits', 'instantiation', 'setting_id']) assert.ok(!(bad in cfg), bad);
  const direct = JSON.parse(buildProjectSettingsConfig({ bundleId: 'cmyw' }));
  assert.deepEqual(direct.filament_colour, ['#00C3FF', '#F54399', '#FAE727', '#F5F4F2']);
  const gray = JSON.parse(buildProjectSettingsConfig({ bundleId: 'cmyg' }));
  assert.equal(gray.filament_colour[3], '#9199A4');
});

test('exportU13mf cmyg bundle uses gray T4', async () => {
  const plan = solveOpticalImage(makeSprite(12, 10), 12, 10, { bundleId: 'cmyg' }).stackPlan;
  const mr = buildToolheadMeshes(plan, { pitchMm: 1.0, bundleId: 'cmyg' });
  const files = readZip(await exportU13mf(mr, { bundleId: 'cmyg' }));
  const model = files.get('3D/3dmodel.model').data.toString('utf8');
  assert.ok(model.includes('displaycolor="9199A4FF"'));
  assert.ok(model.includes('T4_Gray_34265'));
});

test('binary STL: header, count, unit outward normals', () => {
  const plan = solveOpticalImage(makeSprite(14, 11), 14, 11, {}).stackPlan;
  const mr = buildToolheadMeshes(plan, { pitchMm: 1.0 });
  const stl = exportBinarySTL(mr.meshes[3]);
  const dv = new DataView(stl.buffer, stl.byteOffset, stl.byteLength);
  const count = dv.getUint32(80, true);
  assert.equal(count, mr.meshes[3].triangleCount);
  assert.equal(stl.length, 84 + count * 50);
  for (let i = 0; i < Math.min(count, 25); i++) {
    const off = 84 + i * 50;
    const n = [dv.getFloat32(off, true), dv.getFloat32(off + 4, true), dv.getFloat32(off + 8, true)];
    const len = Math.hypot(...n);
    assert.ok(Math.abs(len - 1) < 1e-4, `normal ${i} len ${len}`);
  }
});

test('zipDeflate STORE fallback path produces readable archive', async () => {
  const payload = new TextEncoder().encode('hello pixelforge');
  const bytes = await zipDeflate([{ name: 'a.txt', data: payload }]);
  const files = readZip(bytes);
  assert.equal(files.get('a.txt').data.toString('utf8'), 'hello pixelforge');
});

// ---------- 6. Calibration tile + LUT ----------

test('calibration tile: 64 patches, manifold, intact 3MF, manifest', async () => {
  const { bytes, manifest, meshResult, verification } = await generateCalibrationTile('cmyw', 'u1_04_color_mixing');
  assert.equal(manifest.patchCount, 64);
  assert.equal(manifest.patches.length, 64);
  const seen = new Set(manifest.patches.map((p) => p.stack.join(',')));
  assert.equal(seen.size, 64, 'patch stacks unique');
  for (const p of manifest.patches) {
    assert.equal(p.stack.length, 10);
    assert.ok(p.stack.every((t) => t >= 0 && t <= 3));
    assert.match(p.hex, /^#[0-9A-F]{6}$/);
    assert.equal(p.toolSequence.length, 10);
  }
  assert.equal(verification.ok, true, JSON.stringify(verification.results.filter((r) => !r.ok)));
  assertManifoldResult(meshResult, 'calibration tile');
  assert.ok(Math.abs(manifest.widthMm - 59) < 1e-9);
  assert.ok(Math.abs(meshResult.totalDepthMm - 2.4) < 1e-9);
  assert.equal(manifest.opticalLayers, 10);

  const files = readZip(bytes);
  assert.equal(files.size, 7);
  const model = files.get('3D/3dmodel.model').data.toString('utf8');
  assert.ok(!/bambustudio/i.test(model));
  console.log(`    calibration tile: ${verification.totalTriangles} triangles, 3MF ${bytes.length} bytes`);
});

test('parseCalibrationLut validates and round-trips into a custom LUT', async () => {
  const { manifest } = await generateCalibrationTile('cmyg', 'u1_02_hq');
  const lut = parseCalibrationLut(JSON.stringify(manifest));
  assert.equal(lut.ok, true, lut.errors.join('; '));
  assert.equal(lut.entries.length, 64);
  const pal = buildOpticalPalette('cmyg', { processId: 'u1_02_hq', customLut: lut });
  const first = manifest.patches[0];
  assert.equal(pal.byStack.get(first.stack.join(',')).hex, first.hex);

  assert.throws(() => parseCalibrationLut('{not json'), TypeError);
  assert.throws(() => parseCalibrationLut('42'), TypeError);
  const bad = parseCalibrationLut(JSON.stringify({ patches: [{ id: 1, stack: [9, 9], hex: '#GGGGGG' }] }));
  assert.equal(bad.ok, false);
  assert.ok(bad.errors.length >= 2);
});

// ---------- 7. U1 vs single-nozzle estimate ----------

test('estimateU1VsSingleNozzle counts changes and compares times', () => {
  const stacks = [
    [0, 0, 1, 1, 3],
    [0, 2, 2, 1, 3],
    null,
  ];
  const layerStats = layerStatsFromStacks(stacks, 5);
  const est = estimateU1VsSingleNozzle(layerStats, 2.0, 0.4, {});
  assert.equal(est.estimated, true);
  assert.ok(est.totalToolChanges > 0);
  assert.equal(est.u1.totalSwapTimeSec, est.totalToolChanges * 5);
  assert.equal(est.singleNozzleAMS.totalSwapTimeSec, est.totalToolChanges * 90);
  assert.ok(est.timeSavedSec > 0);
  assert.equal(est.singleNozzleAMS.estimatedPurgeGramsPerChange, 1.0);
  assert.deepEqual(est.singleNozzleAMS.purgeRangeGrams, [est.totalToolChanges * 0.8, est.totalToolChanges * 1.2]);
});

// ---------- 8. v2.1 deep optical (10-layer) + cmyk_dark + backlit ----------

test('v2.1: deep canonical palettes for 5/8/10/12 layers build fast and stay in range', () => {
  assert.equal(buildOpticalPalette('cmyw', { opticalLayers: 5 }).entries.length, 1024);
  for (const L of [8, 10, 12]) {
    const t0 = Date.now();
    const pal = buildOpticalPalette('cmyw', { opticalLayers: L });
    const ms = Date.now() - t0;
    assert.equal(pal.opticalLayers, L);
    assert.equal(pal.solver, 'canonical');
    assert.ok(pal.entries.length >= 800, `L=${L} entries=${pal.entries.length}`);
    assert.ok(ms < 500, `L=${L} palette build ${ms}ms`);
    assert.equal(canonicalStacks(L).length, pal.entries.length);
    for (const e of pal.entries) {
      assert.equal(e.stack.length, L);
      assert.ok(e.rgb.every((v) => Number.isFinite(v) && v >= 0 && v <= 255));
    }
    // uniform stacks present at every depth
    for (let t = 0; t < 4; t++) assert.ok(pal.byStack.has(Array(L).fill(t).join(',')), `uniform T${t + 1} L=${L}`);
    console.log(`    deep L=${L}: ${pal.entries.length} entries in ${ms}ms`);
  }
  const def = buildOpticalPalette('cmyw');
  assert.equal(def.opticalLayers, 10, 'default optical layers raised 5 -> 10');
});

test('v2.1: Deep 10-layer beats Shallow 5-layer on e02_fire (mean + saturated subset)', () => {
  const preset = SWORD_PRESETS.find((p) => p.id === 'e02_fire');
  assert.ok(preset, 'e02_fire preset present');
  const b64 = preset.dataUrl.split(',')[1] || preset.dataUrl;
  const { rgba, w, h } = decodePng(Buffer.from(b64, 'base64'));
  const shallow = solveOpticalImage(rgba, w, h, { bundleId: 'cmyw', opticalLayers: 5 });
  const deep = solveOpticalImage(rgba, w, h, { bundleId: 'cmyw', opticalLayers: 10 });
  console.log(`    e02_fire shallow5 mean dE00 ${shallow.stats.meanDeltaE2000.toFixed(3)} -> deep10 ${deep.stats.meanDeltaE2000.toFixed(3)}`);
  assert.ok(deep.stats.meanDeltaE2000 < shallow.stats.meanDeltaE2000,
    `deep ${deep.stats.meanDeltaE2000.toFixed(2)} must beat shallow ${shallow.stats.meanDeltaE2000.toFixed(2)}`);
  const satMean = (solved) => {
    let n = 0, sum = 0;
    for (let i = 0; i < w * h; i++) {
      const k = i * 4;
      if (rgba[k + 3] < 128) continue;
      const lab = rgbToLab([rgba[k], rgba[k + 1], rgba[k + 2]]);
      if (Math.hypot(lab[1], lab[2]) < 35) continue;
      sum += deltaE2000(lab, rgbToLab([solved.previewRgba[k], solved.previewRgba[k + 1], solved.previewRgba[k + 2]]));
      n++;
    }
    return { n, mean: n ? sum / n : 0 };
  };
  const ss = satMean(shallow), ds = satMean(deep);
  console.log(`    e02_fire saturated(chroma>=35, n=${ds.n}): shallow ${ss.mean.toFixed(3)} -> deep ${ds.mean.toFixed(3)}`);
  assert.ok(ds.n > 0);
  assert.ok(ds.mean < ss.mean, 'saturated flame colours must improve at 10 layers');
});

test('v2.1: cmyk_dark reaches deep blacks (L*<15 for #121524) with black T4', () => {
  const fils = bundleFilaments('cmyk_dark');
  assert.equal(fils[3].hex, '#181A1F');
  assert.equal(fils[3].tdMm, 0.6);
  assert.equal(fils[3].name, 'Black');
  const rgba = new Uint8ClampedArray([0x12, 0x15, 0x24, 255]);
  const res = solveOpticalImage(rgba, 1, 1, { bundleId: 'cmyk_dark', opticalLayers: 10 });
  const lab = rgbToLab([res.previewRgba[0], res.previewRgba[1], res.previewRgba[2]]);
  console.log(`    cmyk_dark #121524 -> pred [${[...res.previewRgba.slice(0, 3)]}] L*=${lab[0].toFixed(2)}`);
  assert.ok(lab[0] < 15, `deep black L* ${lab[0].toFixed(2)} must be < 15`);
  const pal = buildOpticalPalette('cmyk_dark', { opticalLayers: 10 });
  assert.ok(pal.entries.every((e) => e.rgb.every((v) => v >= 0 && v <= 255)));
});

test('v2.1: backlit_cmyw transmissive mode stays in [0,1] with high contrast', () => {
  const pal = buildOpticalPalette('backlit_cmyw', { opticalLayers: 10 });
  assert.equal(pal.transmissiveMode, true);
  assert.equal(pal.mode, 'transmissive');
  for (const e of pal.entries) {
    const lin = pal.predictLinear(e.stack);
    assert.ok(lin.every((v) => Number.isFinite(v) && v >= 0 && v <= 1), `transmissive range ${e.stack}`);
  }
  const cmy = pal.predictLinear([0, 1, 2, 0, 1, 2, 0, 1, 2, 3]);
  const white = pal.predictLinear(Array(10).fill(3));
  const lum = (v) => 0.2126 * v[0] + 0.7152 * v[1] + 0.0722 * v[2];
  console.log(`    backlit CMY-mix lum ${lum(cmy).toFixed(4)} vs all-white lum ${lum(white).toFixed(4)}`);
  assert.ok(lum(white) > 0.3, 'all-white diffuser stack must transmit light');
  assert.ok(lum(cmy) < lum(white) * 0.1, 'C+M+Y stack must block >=90% of transmitted light');
  const direct = predictTransmissiveLinearRGB([0, 1, 2, 0, 1, 2, 0, 1, 2, 3], pal.layerParams, 0.10);
  assert.ok(direct.every((v) => v >= 0 && v <= 1));
});

test('v2.1: 10-layer full meshing is manifold (0 boundary / 0 non-manifold)', () => {
  const rgba = makeSprite(20, 15);
  const plan = solveOpticalImage(rgba, 20, 15, { bundleId: 'cmyw', opticalLayers: 10 }).stackPlan;
  const t0 = Date.now();
  const mr = buildToolheadMeshes(plan, { pitchMm: 1.0, bundleId: 'cmyw' });
  const ms = Date.now() - t0;
  assert.equal(mr.opticalLayers, 10);
  assert.ok(Math.abs(mr.totalDepthMm - 2.4) < 1e-9);
  const v = assertManifoldResult(mr, 'deep10');
  console.log(`    deep10 mesh: ${v.totalTriangles} triangles in ${ms}ms, depth ${mr.totalDepthMm}mm`);
  assert.ok(v.totalTriangles > 0);
});

test('v2.1: exportU13mf emits cmyk_dark black T4 and backlit diffuser T4', async () => {
  for (const [bundle, hex, nameRe] of [
    ['cmyk_dark', '181A1FFF', /T4_Black/],
    ['backlit_cmyw', 'F5F4F2FF', /T4_White_Diffuser_34266/],
  ]) {
    const plan = solveOpticalImage(makeSprite(12, 10), 12, 10, { bundleId: bundle, opticalLayers: 10 }).stackPlan;
    const mr = buildToolheadMeshes(plan, { pitchMm: 1.0, bundleId: bundle });
    assert.equal(mr.opticalLayers, 10);
    assert.ok(Math.abs(mr.totalDepthMm - 2.4) < 1e-9);
    assertManifoldResult(mr, bundle);
    const files = readZip(await exportU13mf(mr, { bundleId: bundle }));
    const model = files.get('3D/3dmodel.model').data.toString('utf8');
    assert.ok(model.includes(`displaycolor="${hex}"`), `${bundle} basematerials ${hex}`);
    assert.match(model, nameRe);
    const cfg = files.get('Metadata/model_settings.config').data.toString('utf8');
    for (let t = 1; t <= 4; t++) assert.ok(cfg.includes(`value="${t}"`), `${bundle} extruder ${t}`);
    console.log(`    ${bundle}: T4 displaycolor ${hex}, name match ${nameRe}`);
  }
});

test('v2.1: compareBundles reports shallow5/cmyk_dark/backlit alongside deep modes', () => {
  const rgba = makeSprite(32, 24);
  const cmp = compareBundles(rgba, 32, 24, {});
  for (const k of ['cmyw', 'cmyg', 'cmyk_dark', 'backlit_cmyw', 'shallow5_cmyw']) {
    assert.ok(cmp[k], `compareBundles.${k} present`);
    assert.ok(Number.isFinite(cmp[k].stats.meanDeltaE2000), `${k} stats finite`);
  }
  assert.ok(cmp.deepVsShallow.shallow5MeanDeltaE00 > 0);
  assert.ok(Number.isFinite(cmp.deepVsShallow.improvementPercent));
});

// ---------- 9. v2.2 Z-Split 5-colour CMYKW (1x M600, stock U1) ----------

test('v2.2: zsplit palette obeys strict Z-constraints for k=1 and k=2, sized 2000-3500', () => {
  assert.equal(ZSPLIT_DEFAULT_KZONE_LAYERS, 1, 'measured default kZoneLayers=1 (see benchmark)');
  for (const k of [1, 2]) {
    const t0 = performance.now();
    const pal = buildOpticalPalette('zsplit_cmykw', { kZoneLayers: k, opticalLayers: 10 });
    const ms = performance.now() - t0;
    assert.equal(pal.bundleId, 'zsplit_cmykw');
    assert.equal(pal.kZoneLayers, k);
    assert.equal(pal.mode, 'reflective');
    assert.equal(pal.transmissiveMode, false);
    assert.equal(pal.filaments.length, 5);
    assert.equal(pal.filaments[3].hex, '#F5F4F2'); // W 34266 Zone B
    assert.equal(pal.filaments[4].hex, '#181A1F'); // K black Zone A
    assert.equal(pal.filaments[4].stackIndex, 4);
    assert.ok(pal.entries.length >= 2000 && pal.entries.length <= 3500, `k=${k} entries=${pal.entries.length}`);
    assert.ok(ms < 500, `k=${k} build ${ms}ms`);
    assert.deepEqual(pal.pauseInfo, {
      enabled: true, toolhead: 'T4', fromFilament: 'Matte Black (K)', toFilament: 'Full Spectrum White (34266)',
      pauseAfterLayer: k, pauseBeforeLayer: k + 1, pauseZMm: +(k * 0.10).toFixed(2),
    });
    for (const e of pal.entries) {
      assert.equal(e.stack.length, 10);
      assert.ok(e.stack.slice(0, k).every((t) => t !== 3), `Zone A must never contain W(3): ${e.stack}`);
      assert.ok(e.stack.slice(k).every((t) => t !== 4), `Zone B must never contain K(4): ${e.stack}`);
      assert.ok(e.stack.every((t) => t >= 0 && t <= 4));
      assert.ok(e.rgb.every((v) => Number.isFinite(v) && v >= 0 && v <= 255));
    }
    // Mandated families present: pure K outline, bright no-K, jewel chroma-over-K.
    const has = (prefix) => pal.entries.some((e) => prefix.every((t, i) => e.stack[i] === t));
    assert.ok(has(Array(k).fill(4)), `k=${k} L1..Lk=K black outline present`);
    assert.ok(has([2]), `k=${k} bright Y-front present`);
    if (k === 2) for (const c of [0, 1, 2]) assert.ok(has([c, 4]), `jewel ${c},K present`);
    assert.equal(buildZSplitStacks(10, k).length, pal.entries.length);
    console.log(`    zsplit k=${k}: ${pal.entries.length} entries in ${ms.toFixed(1)}ms, pauseZ=${pal.pauseInfo.pauseZMm}mm`);
  }
  // Default (no kZoneLayers option) resolves to the measured winner.
  assert.equal(buildOpticalPalette('zsplit_cmykw').kZoneLayers, ZSPLIT_DEFAULT_KZONE_LAYERS);
});

test('v2.2: zsplit beats cmyw/cmyk_dark on steel_anchor + e02_fire, deep darks, clean neutrals', () => {
  const load = (id) => {
    const preset = SWORD_PRESETS.find((p) => p.id === id);
    assert.ok(preset, `${id} present`);
    const b64 = preset.dataUrl.split(',')[1] || preset.dataUrl;
    return decodePng(Buffer.from(b64, 'base64'));
  };
  const darkHi = (rgba, w, h, solved) => {
    let dn = 0, dSum = 0, hn = 0, hSum = 0;
    for (let i = 0; i < w * h; i++) {
      const k = i * 4; if (rgba[k + 3] < 128) continue;
      const tl = rgbToLab([rgba[k], rgba[k + 1], rgba[k + 2]]);
      const pl = rgbToLab([solved.previewRgba[k], solved.previewRgba[k + 1], solved.previewRgba[k + 2]]);
      if (tl[0] < 20) { dn++; dSum += pl[0]; }
      if (tl[0] > 85) { hn++; hSum += pl[0]; }
    }
    return { darkL: dn ? dSum / dn : null, hiL: hn ? hSum / hn : null, dn, hn };
  };
  for (const id of ['steel_anchor', 'e02_fire']) {
    const { rgba, w, h } = load(id);
    const zs = solveOpticalImage(rgba, w, h, { bundleId: 'zsplit_cmykw' });
    const cw = solveOpticalImage(rgba, w, h, { bundleId: 'cmyw' });
    const kd = solveOpticalImage(rgba, w, h, { bundleId: 'cmyk_dark' });
    const dhZ = darkHi(rgba, w, h, zs), dhK = darkHi(rgba, w, h, kd), dhW = darkHi(rgba, w, h, cw);
    console.log(`    ${id}: zsplit dE00 ${zs.stats.meanDeltaE2000.toFixed(3)} (cmyw ${cw.stats.meanDeltaE2000.toFixed(3)}, cmyk_dark ${kd.stats.meanDeltaE2000.toFixed(3)}) darkL* ${dhZ.darkL?.toFixed(2)} (cmyk_dark ${dhK.darkL?.toFixed(2)}) hiL* ${dhZ.hiL?.toFixed(2)} (cmyk_dark ${dhK.hiL?.toFixed(2)})`);
    assert.ok(zs.stats.meanDeltaE2000 < cw.stats.meanDeltaE2000, `${id}: zsplit must beat cmyw`);
    assert.ok(zs.stats.meanDeltaE2000 < kd.stats.meanDeltaE2000, `${id}: zsplit must beat cmyk_dark`);
    assert.ok(dhZ.darkL < dhW.darkL, `${id}: zsplit darks deeper than 4-spool cmyw`);
    assert.ok(dhZ.hiL > dhK.hiL, `${id}: zsplit highlights brighter than black-T4 cmyk_dark (flame)`);
    // Strict Z-constraint in solver output too.
    const k = zs.kZoneLayers;
    for (const s of zs.stacks) {
      if (!s) continue;
      assert.ok(s.slice(0, k).every((t) => t !== 3), `${id} Zone A W leak`);
      assert.ok(s.slice(k).every((t) => t !== 4), `${id} Zone B K leak`);
    }
  }
  // #121524 navy swatch must reach L* < 14 through the K zone.
  const sw = new Uint8ClampedArray([0x12, 0x15, 0x24, 255]);
  const z1 = solveOpticalImage(sw, 1, 1, { bundleId: 'zsplit_cmykw' });
  const l1 = rgbToLab([z1.previewRgba[0], z1.previewRgba[1], z1.previewRgba[2]]);
  console.log(`    zsplit #121524 -> [${[...z1.previewRgba.slice(0, 3)]}] L*=${l1[0].toFixed(2)} stack=${z1.stacks[0]}`);
  assert.ok(l1[0] < 14, `#121524 L* ${l1[0].toFixed(2)} must be < 14`);
  // steel_anchor low-chroma: zero magenta contamination. The viewing-face
  // guard puts T1 Cyan at L1, so predicted a* legitimately goes cool
  // (cool, a* down to about -21) instead of lime-green; bound that at -25.
  const { rgba, w, h } = load('steel_anchor');
  const zs = solveOpticalImage(rgba, w, h, { bundleId: 'zsplit_cmykw' });
  let n = 0, magenta = 0, lime = 0, maxA = -Infinity, minA = Infinity;
  for (let i = 0; i < w * h; i++) {
    const k = i * 4; if (rgba[k + 3] < 128) continue;
    const tl = rgbToLab([rgba[k], rgba[k + 1], rgba[k + 2]]);
    if (Math.hypot(tl[1], tl[2]) >= 10) continue;
    const pl = rgbToLab([zs.previewRgba[k], zs.previewRgba[k + 1], zs.previewRgba[k + 2]]);
    n++; maxA = Math.max(maxA, pl[1]); minA = Math.min(minA, pl[1]);
    if (pl[1] > 15) magenta++;
    if (pl[1] < -25) lime++;
  }
  assert.ok(n > 0);
  assert.equal(magenta, 0, `steel zsplit magenta>15 count=${magenta}`);
  assert.equal(lime, 0, `steel zsplit lime<-25 count=${lime} (minA=${minA.toFixed(2)})`);
  assert.ok(maxA <= 15, `steel zsplit maxA=${maxA.toFixed(2)}`);
});

test('regression: zsplit steel_anchor neutral/cool pixels stay neutral (drift penalty, no exemption)', () => {
  const preset = SWORD_PRESETS.find((p) => p.id === 'steel_anchor');
  assert.ok(preset, 'steel_anchor preset present');
  const b64 = preset.dataUrl.split(',')[1] || preset.dataUrl;
  const { rgba, w, h } = decodePng(Buffer.from(b64, 'base64'));
  const zs = solveOpticalImage(rgba, w, h, { bundleId: 'zsplit_cmykw' });
  let coolTot = 0, chromaSum = 0, maxAbsA = 0;
  const l1 = new Array(5).fill(0);
  for (let i = 0; i < w * h; i++) {
    const s = zs.stacks[i]; if (!s) continue;
    l1[s[0]]++;
    const tl = rgbToLab([rgba[i * 4], rgba[i * 4 + 1], rgba[i * 4 + 2]]);
    if (Math.hypot(tl[1], tl[2]) < 10) {
      const pl = rgbToLab([zs.previewRgba[i * 4], zs.previewRgba[i * 4 + 1], zs.previewRgba[i * 4 + 2]]);
      coolTot++; chromaSum += Math.hypot(pl[1], pl[2]); maxAbsA = Math.max(maxAbsA, Math.abs(pl[1]));
    }
  }
  console.log(`    steel zsplit L1: T1=${l1[0]} T2=${l1[1]} T3=${l1[2]} T4B=${l1[3]} T4A_K=${l1[4]} meanDE00=${zs.stats.meanDeltaE2000.toFixed(3)} neutralMeanChroma=${(chromaSum / Math.max(1, coolTot)).toFixed(2)} maxAbsA=${maxAbsA.toFixed(2)}`);
  assert.ok(coolTot > 0);
  assert.ok(chromaSum / coolTot < 4, `neutral predicted chroma ${(chromaSum / coolTot).toFixed(2)} must be < 4`);
  assert.ok(maxAbsA <= 6, `neutral predicted |a*| max ${maxAbsA.toFixed(2)} must be <= 6`);
});

test('regression: .3mf build item transform centers model on U1 bed (135 135 0)', async () => {
  const plan = solveOpticalImage(makeSprite(16, 12), 16, 12, { bundleId: 'zsplit_cmykw' }).stackPlan;
  const mr = buildToolheadMeshes(plan, { pitchMm: 1.0, bundleId: 'zsplit_cmykw' });
  const files = readZip(await exportU13mf(mr, { bundleId: 'zsplit_cmykw' }));
  const model = files.get('3D/3dmodel.model').data.toString('utf8');
  const verts = mr.meshes.flatMap((m) => m.vertices);
  const cx = (Math.min(...verts.map((v) => v[0])) + Math.max(...verts.map((v) => v[0]))) / 2;
  const cy = (Math.min(...verts.map((v) => v[1])) + Math.max(...verts.map((v) => v[1]))) / 2;
  const tx = 135 - cx, ty = 135 - cy;
  assert.ok(model.includes(`transform="1 0 0 0 1 0 0 0 1 ${tx} ${ty} 0"`), `item transform must centre bbox at bed centre (tx=${tx} ty=${ty})`);
  const custom = readZip(await exportU13mf(mr, { bundleId: 'zsplit_cmykw', bedMm: [300, 200] }));
  const model2 = custom.get('3D/3dmodel.model').data.toString('utf8');
  assert.ok(model2.includes(`transform="1 0 0 0 1 0 0 0 1 ${150 - cx} ${100 - cy} 0"`), 'bedMm override must move item transform to [bedW/2-cx, bedH/2-cy, 0]');
});

test('v2.2: mesher emits 5 manifold parts on extruders [1,2,3,4,4] with strict Z ranges', () => {
  const plans = {
    1: [
      [4, 0, 1, 2, 3, 3, 3, 3, 3, 3], [0, 3, 3, 3, 3, 3, 3, 3, 3, 3],
      [1, 1, 1, 1, 0, 0, 2, 2, 3, 3], [2, 2, 0, 1, 3, 3, 2, 1, 0, 3],
    ],
    2: [
      [4, 4, 0, 0, 0, 0, 0, 0, 3, 3], [1, 4, 2, 2, 2, 2, 3, 3, 3, 3],
      [0, 2, 3, 3, 3, 3, 3, 3, 3, 3], [2, 1, 1, 2, 0, 0, 3, 3, 3, 3],
    ],
  };
  for (const k of [1, 2]) {
    const W = 4, H = 4, stack = [];
    for (let i = 0; i < W * H; i++) stack.push(plans[k][i % 4].slice());
    const plan = { width: W, height: H, stack, bundleId: 'zsplit_cmykw', kZoneLayers: k };
    for (const faceUp of [false]) {
      const mr = buildToolheadMeshes(plan, { pitchMm: 1.0, faceUp, kZoneLayers: k });
      assert.equal(mr.meshes.length, 5, `k=${k} faceUp=${faceUp} parts`);
      assert.deepEqual(mr.meshes.map((m) => m.extruder), [1, 2, 3, 4, 4]);
      assert.deepEqual(mr.meshes.map((m) => m.name), [
        'T1_Cyan_34267', 'T2_Magenta_34268', 'T3_Yellow_34269',
        `T4A_Black_K_PrePause_L1-L${k}`, 'T4B_White_34266_PostPause',
      ]);
      assertManifoldResult(mr, `zsplit k=${k} faceUp=${faceUp}`);
      assert.deepEqual(mr.pauseInfo, {
        enabled: true, toolhead: 'T4', fromFilament: 'Matte Black (K)', toFilament: 'Full Spectrum White (34266)',
        pauseAfterLayer: k, pauseBeforeLayer: k + 1, pauseZMm: +(k * 0.10).toFixed(2), layerHeightMm: 0.1,
      });
      const zRange = (m) => [Math.min(...m.vertices.map((v) => v[2])), Math.max(...m.vertices.map((v) => v[2]))];
      const [aMin, aMax] = zRange(mr.meshes[3]);
      const [bMin, bMax] = zRange(mr.meshes[4]);
      const total = mr.totalDepthMm, zoneH = k * 0.10;
      assert.ok(Math.abs(total - 2.4) < 1e-9);
      if (!faceUp) {
        assert.ok(aMax <= zoneH + 1e-9, `T4A must stay z<=${zoneH}, got max ${aMax}`);
        assert.ok(bMin >= zoneH - 1e-9, `T4B must stay z>=${zoneH}, got min ${bMin}`);
      } else {
        // Face-up: T4B (White zone + reflector/backing) below, T4A (Black) on top.
        assert.ok(bMax <= total - zoneH + 1e-9, `face-up T4B must stay z<=${total - zoneH}, got ${bMax}`);
        assert.ok(aMin >= total - zoneH - 1e-9, `face-up T4A must stay z>=${total - zoneH}, got ${aMin}`);
      }
    }
  }
});

test('v2.2: zsplit 3MF is DEFLATE-intact with 5 parts, extruders [1,2,3,4,4], pauseInfo metadata', async () => {
  const plan = solveOpticalImage(makeSprite(16, 12), 16, 12, { bundleId: 'zsplit_cmykw' }).stackPlan;
  const mr = buildToolheadMeshes(plan, { pitchMm: 1.0, bundleId: 'zsplit_cmykw' });
  assert.equal(mr.meshes.length, 5);
  assertManifoldResult(mr, 'zsplit export source');
  const bytes = await exportU13mf(mr, { bundleId: 'zsplit_cmykw', title: 'ZSplit Test' });
  const files = readZip(bytes); // readZip asserts CRC + size per entry
  assert.equal(files.size, 8, [...files.keys()].join(','));
  assert.ok(files.has('Metadata/custom_gcode_per_layer.xml'), 'custom_gcode_per_layer.xml present');
  assert.ok(files.has('Metadata/project_settings.config'), 'project_settings.config present');
  assert.ok([...files.values()].some((f) => f.method === 8), 'at least one DEFLATE entry');
  const model = files.get('3D/3dmodel.model').data.toString('utf8');
  for (const hex of ['00C3FFFF', 'F54399FF', 'FAE727FF', '181A1FFF', 'F5F4F2FF']) {
    assert.ok(model.includes(`displaycolor="${hex}"`), `basematerial ${hex}`);
  }
  for (const nm of ['T1_Cyan_34267', 'T2_Magenta_34268', 'T3_Yellow_34269', 'T4A_Black_K_PrePause_L1-L1', 'T4B_White_34266_PostPause']) {
    assert.ok(model.includes(`name="${nm}"`), `object ${nm}`);
  }
  assert.match(model, /<object id="6"[^>]*><components><component objectid="1"\/><component objectid="2"\/><component objectid="3"\/><component objectid="4"\/><component objectid="5"\/>/);
  assert.ok(model.includes('pauseInfo'), 'model pauseInfo metadata');
  assert.ok(model.includes('Matte Black (K)') && model.includes('Full Spectrum White (34266)'));
  assert.ok(model.includes('&quot;pauseAfterLayer&quot;:1') || model.includes('"pauseAfterLayer":1'));
  const cfg = files.get('Metadata/model_settings.config').data.toString('utf8');
  const extruders = [...cfg.matchAll(/<metadata key="extruder" value="(\d+)"\/>/g)].map((m) => m[1]);
  assert.deepEqual(extruders, ['1', '2', '3', '4', '4'], `extruders ${extruders}`);
  assert.ok(cfg.includes('pauseInfo'), 'config pauseInfo metadata');
});

test('v2.2: compareBundles returns zsplit_cmykw and bestReflectiveBundle', () => {
  const rgba = makeSprite(32, 24);
  const cmp = compareBundles(rgba, 32, 24, {});
  assert.ok(cmp.zsplit_cmykw, 'zsplit_cmykw present');
  assert.equal(cmp.zsplit_cmykw.bundleId, 'zsplit_cmykw');
  assert.ok(cmp.zsplitResult, 'zsplitResult present');
  assert.ok(cmp.results.zsplit_cmykw, 'results.zsplit_cmykw present');
  const reflective = { cmyw: cmp.cmyw.stats.meanDeltaE2000, cmyg: cmp.cmyg.stats.meanDeltaE2000, cmyk_dark: cmp.cmyk_dark.stats.meanDeltaE2000, zsplit_cmykw: cmp.zsplit_cmykw.stats.meanDeltaE2000 };
  const expectedBest = Object.entries(reflective).sort((a, b) => a[1] - b[1])[0][0];
  assert.equal(cmp.bestReflectiveBundle, expectedBest);
  assert.equal(cmp.recommendedBundle, expectedBest);
  assert.ok(cmp.zsplit_cmykw.stats.meanDeltaE2000 < cmp.cmyk_dark.stats.meanDeltaE2000, 'zsplit beats cmyk_dark on sprite');
});

// ---------- 10. Regression: unique part ids, faceDown:false, M600 embed ----------

test('regression: parts.model object ids are unique 1..N and match 3dmodel components + config parts', async () => {
  const plan = solveOpticalImage(makeSprite(16, 12), 16, 12, { bundleId: 'zsplit_cmykw' }).stackPlan;
  const mr = buildToolheadMeshes(plan, { pitchMm: 1.0, bundleId: 'zsplit_cmykw' });
  const files = readZip(await exportU13mf(mr, { bundleId: 'zsplit_cmykw' }));
  const partsXml = files.get('3D/Objects/parts.model').data.toString('utf8');
  const model = files.get('3D/3dmodel.model').data.toString('utf8');
  const cfg = files.get('Metadata/model_settings.config').data.toString('utf8');
  const partIds = [...partsXml.matchAll(/<object id="(\d+)"/g)].map((m) => +m[1]);
  assert.deepEqual(partIds, [1, 2, 3, 4, 5]);
  assert.equal(new Set(partIds).size, mr.meshes.length);
  const compIds = [...model.matchAll(/<component objectid="(\d+)"/g)].map((m) => +m[1]);
  assert.deepEqual(compIds, partIds);
  const modelPartIds = [...model.matchAll(/<object id="(\d+)" type="model" name="T/g)].map((m) => +m[1]);
  assert.deepEqual(modelPartIds, partIds);
  const cfgPartIds = [...cfg.matchAll(/<part id="(\d+)"/g)].map((m) => +m[1]);
  assert.deepEqual(cfgPartIds, partIds);
});

test('regression: zsplit forces face-down even when faceDown:false is requested', () => {
  const W = 4, H = 4, stack = [];
  const rows = [[4,0,1,2,3,3,3,3,3,3],[0,3,3,3,3,3,3,3,3,3,3],[1,1,1,1,0,0,2,2,3,3],[2,2,0,1,3,3,2,1,0,3]];
  for (let i = 0; i < W * H; i++) stack.push(rows[i % 4].slice());
  const plan = { width: W, height: H, stack, bundleId: 'zsplit_cmykw', kZoneLayers: 1 };
  const down = buildToolheadMeshes(plan, { pitchMm: 1.0, bundleId: 'zsplit_cmykw' });
  const upViaFalse = buildToolheadMeshes(plan, { pitchMm: 1.0, bundleId: 'zsplit_cmykw', faceDown: false });
  assert.equal(upViaFalse.faceDown, true);
  assert.equal(upViaFalse.faceUp, false);
  assertManifoldResult(upViaFalse, 'faceDown:false zsplit forced down');
  const zRange = (m) => m.vertices.length ? [Math.min(...m.vertices.map((v) => v[2])), Math.max(...m.vertices.map((v) => v[2]))] : null;
  const dA = zRange(down.meshes[3]), dB = zRange(down.meshes[4]);
  const uA = zRange(upViaFalse.meshes[3]), uB = zRange(upViaFalse.meshes[4]);
  if (dA && dB) assert.ok(dA[1] <= 0.1 + 1e-9 && dB[0] >= 0.1 - 1e-9, `face-down zones A=${dA} B=${dB}`);
  if (uA && uB) assert.ok(uA[1] <= 0.1 + 1e-9 && uB[0] >= 0.1 - 1e-9, 'zsplit must stay face-down');
});

test('regression: zsplit 3MF embeds M600 custom_gcode_per_layer.xml at pause Z', async () => {
  const plan = solveOpticalImage(makeSprite(16, 12), 16, 12, { bundleId: 'zsplit_cmykw' }).stackPlan;
  const mr = buildToolheadMeshes(plan, { pitchMm: 1.0, bundleId: 'zsplit_cmykw' });
  assert.equal(mr.pauseInfo.enabled, true);
  const files = readZip(await exportU13mf(mr, { bundleId: 'zsplit_cmykw' }));
  const xml = files.get('Metadata/custom_gcode_per_layer.xml')?.data.toString('utf8');
  assert.ok(xml, 'custom_gcode_per_layer.xml present');
  // Orca inserts the pause BEFORE the layer at top_z, so top_z must be
  // pauseBeforeLayer*layerHeight (k=1 -> 0.20, before Layer 2) so Layer 1
  // (black zone) prints first. top_z=0.10 would pause before Layer 1.
  assert.match(xml, /<layer top_z="0\.20" type="1"[^>]*gcode="M600"\/>/);
  const mrK2 = buildToolheadMeshes(plan, { pitchMm: 1.0, bundleId: 'zsplit_cmykw', kZoneLayers: 2 });
  const xmlK2 = (readZip(await exportU13mf(mrK2, { bundleId: 'zsplit_cmykw' }))).get('Metadata/custom_gcode_per_layer.xml')?.data.toString('utf8');
  assert.match(xmlK2, /<layer top_z="0\.30" type="1"[^>]*gcode="M600"\/>/, 'k=2 pause must sit before Layer 3 at top_z=0.30');
  assert.ok(files.get('[Content_Types].xml').data.toString('utf8').includes('<Default Extension="xml"'));
  const plainPlan = solveOpticalImage(makeSprite(12, 10), 12, 10, { bundleId: 'cmyw' }).stackPlan;
  const plainMr = buildToolheadMeshes(plainPlan, { pitchMm: 1.0, bundleId: 'cmyw' });
  const plainFiles = readZip(await exportU13mf(plainMr, { bundleId: 'cmyw' }));
  assert.ok(!plainFiles.has('Metadata/custom_gcode_per_layer.xml'), 'non-pause bundle must not embed M600 file');
});

// ---------- 11. Native Snapmaker Orca Color Mixing (.3mf) ----------

test('native_mix: tombstones, 2/3/4-color serialization, continuous virtual IDs', () => {
  const w = 24, h = 18;
  const rgba = new Uint8ClampedArray(w * h * 4);
  for (let y = 0; y < h; y++) for (let x = 0; x < w; x++) {
    const k = (y * w + x) * 4;
    if (x < 2 || y < 2 || x >= w - 2 || y >= h - 2) continue;
    rgba[k] = (x * 53 + y * 17) % 256;
    rgba[k + 1] = (x * 29 + y * 71) % 256;
    rgba[k + 2] = (x * 11 + y * 43 + 90) % 256;
    rgba[k + 3] = 255;
  }
  const mix = solveNativeMixImage(rgba, { width: w, height: h, bundleId: 'cmyw' });
  const rows = mix.mixedFilamentDefinitions.split(';');
  const header = '1,2,0,0,50;1,3,0,0,50;1,4,0,0,50;2,3,0,0,50;2,4,0,0,50;3,4,0,0,50';
  assert.equal(rows.slice(0, 6).join(';'), header, '6 auto-pair tombstones');
  assert.equal(rows.length, 6 + mix.virtualRecipes.length);
  assert.equal(mix.virtualRecipes.length, mix.stats.virtualCount);
  assert.ok(mix.virtualRecipes.length > 0, 'colourful sprite uses virtual recipes');
  const twoRe = /^(\d),(\d),1,1,(\d+),0,g,w,m2,z0,xa0,xb0,d0,o0,u(\d+),cm0$/;
  const multiRe = /^(\d),(\d),1,1,50,0,g(\d{3,4}),w([\d/]+),m0,z0,xa0,xb0,d0,o0,u(\d+),cm3$/;
  mix.virtualRecipes.forEach((vr, i) => {
    assert.equal(vr.extruder, 5 + i, 'virtual extruder continuous from 5');
    assert.equal(vr.stableId, 1001 + i);
    assert.ok(vr.ids.length >= 2 && vr.ids.length <= 4);
    assert.deepEqual(vr.ids, [...vr.ids].sort((a, b) => a - b), 'ascending spool ids');
    assert.equal(vr.weights.reduce((a, b) => a + b, 0), 100);
    for (const wt of vr.weights) assert.equal(wt % 10, 0);
    const row = rows[6 + i];
    if (vr.ids.length === 2) {
      const m = row.match(twoRe);
      assert.ok(m, `2-colour format: ${row}`);
      assert.equal(+m[1], vr.ids[0]); assert.equal(+m[2], vr.ids[1]);
      assert.equal(+m[3], vr.weights[vr.ids[1] - 1], 'mixB is B weight');
      assert.equal(+m[4], 1001 + i);
    } else {
      const m = row.match(multiRe);
      assert.ok(m, `3-4 colour format: ${row}`);
      assert.equal(m[3], vr.ids.join(''));
      assert.equal(m[4], vr.ids.map((id) => vr.weights[id - 1]).join('/'));
      assert.equal(+m[5], 1001 + i);
    }
  });
  const maxEx = 4 + mix.virtualRecipes.length;
  for (const v of mix.extruderGrid) {
    assert.ok(v === -1 || (v >= 1 && v <= maxEx), `grid value ${v}`);
    assert.notEqual(v, 0);
  }
  assert.equal(mix.recipes.filter((r) => !r.virtual).length, 4);
  assert.equal(getNativeMixSpools('cmyg')[3].hex, '#9199A4');
  assert.equal(getNativeMixSpools('cmyk_dark')[3].hex, '#181A1F');
  assert.equal(getNativeMixSpools('zsplit_cmykw')[3].hex, '#F5F4F2');
});

test('native_mix: virtual filament cap <= 56 (total <= 60) on 300+ unique colours', () => {
  const w = 24, h = 18;
  const rgba = new Uint8ClampedArray(w * h * 4);
  let seed = 123456789;
  const rnd = () => { seed = (seed * 1664525 + 1013904223) >>> 0; return seed; };
  for (let i = 0; i < w * h; i++) {
    const k = i * 4;
    rgba[k] = rnd() & 255; rgba[k + 1] = rnd() & 255; rgba[k + 2] = rnd() & 255; rgba[k + 3] = 255;
  }
  const mix = solveNativeMixImage(rgba, { width: w, height: h, bundleId: 'cmyw' });
  assert.ok(mix.virtualRecipes.length <= 56, `virtual ${mix.virtualRecipes.length} <= 56`);
  assert.ok(mix.stats.totalParts <= 60, `totalParts ${mix.stats.totalParts} <= 60`);
  assert.equal(mix.stats.totalParts, mix.stats.physicalUsed + mix.stats.virtualCount);
  const defs = mix.mixedFilamentDefinitions.split(';');
  assert.equal(defs.length, 6 + mix.virtualRecipes.length);
  for (const v of mix.extruderGrid) assert.ok(v === -1 || (v >= 1 && v <= 4 + mix.virtualRecipes.length));
});

test('native_mix: steel_anchor / e02_fire / e05_earth Flat + Upright strict 2-manifold', () => {
  for (const id of ['steel_anchor', 'e02_fire', 'e05_earth']) {
    const preset = SWORD_PRESETS.find((p) => p.id === id);
    assert.ok(preset, `${id} present`);
    const b64 = preset.dataUrl.split(',')[1] || preset.dataUrl;
    const { rgba, w, h } = decodePng(Buffer.from(b64, 'base64'));
    const mix = solveNativeMixImage(rgba, { width: w, height: h, bundleId: 'cmyw' });
    const flat = buildNativeMixMeshes(mix, { orientation: 'flat', thicken: true, lengthMm: 120 });
    assert.equal(flat.verification.ok, true, `${id} flat: ${JSON.stringify(flat.verification.results.filter((r) => !r.ok))}`);
    assert.equal(flat.verification.totalBoundaryEdges, 0, `${id} flat boundary`);
    assert.equal(flat.verification.totalNonManifoldEdges, 0, `${id} flat nonmanifold`);
    assert.ok(Math.abs(flat.bounds.minZ) < 1e-9 && Math.abs(flat.bounds.maxZ - 2.4) < 1e-9, `${id} flat z 0..2.4`);

    const up = buildNativeMixMeshes(mix, { orientation: 'upright', thicken: true, lengthMm: 120 });
    assert.equal(up.verification.ok, true, `${id} upright: ${JSON.stringify(up.verification.results.filter((r) => !r.ok))}`);
    assert.equal(up.verification.totalBoundaryEdges, 0, `${id} upright boundary`);
    assert.equal(up.verification.totalNonManifoldEdges, 0, `${id} upright nonmanifold`);
    assert.ok(Math.abs(up.bounds.minZ) < 1e-9, `${id} upright minZ ${up.bounds.minZ}`);
    assert.ok(up.bounds.maxZ <= 270 + 1e-9, `${id} upright maxZ ${up.bounds.maxZ}`);
    assert.ok(up.bounds.maxZ >= 4.0 - 1e-9, `${id} upright min thickness 4mm`);
    assert.ok(up.bounds.minX >= 0 && up.bounds.maxX <= 270 && up.bounds.minY >= 0 && up.bounds.maxY <= 270, `${id} upright bed`);
    assert.equal(up.verification.results.length, flat.verification.results.length);
  }
});

test('native_mix: 7-entry 3MF with mixed_filament_definitions, virtual extruders, clean config', async () => {
  const w = 20, h = 16;
  const rgba = new Uint8ClampedArray(w * h * 4);
  for (let y = 0; y < h; y++) for (let x = 0; x < w; x++) {
    const k = (y * w + x) * 4;
    if (x < 2 || y < 2 || x >= w - 2 || y >= h - 2) continue;
    rgba[k] = (x * 47 + y * 13) % 256; rgba[k + 1] = (x * 19 + y * 61) % 256;
    rgba[k + 2] = (x * 7 + y * 31 + 40) % 256; rgba[k + 3] = 255;
  }
  const mix = solveNativeMixImage(rgba, { width: w, height: h, bundleId: 'cmyg' });
  const mr = buildNativeMixMeshes(mix, { orientation: 'flat', thicken: false });
  const bytes = await exportNativeMix3mf(mr, { bundleId: 'cmyg', title: 'Native Mix Test' });
  const files = readZip(bytes);
  assert.equal(files.size, 7, [...files.keys()].join(','));
  for (const name of ['[Content_Types].xml', '_rels/.rels', '3D/_rels/3dmodel.model.rels', '3D/3dmodel.model', '3D/Objects/parts.model', 'Metadata/model_settings.config', 'Metadata/project_settings.config']) {
    assert.ok(files.has(name), `missing ${name}`);
  }
  assert.ok(!files.has('Metadata/custom_gcode_per_layer.xml'), 'native ColorMix has no M600 XML');
  assert.ok(mix.virtualRecipes.length > 0);

  const cfg = JSON.parse(files.get('Metadata/project_settings.config').data.toString('utf8'));
  assert.ok(typeof cfg.mixed_filament_definitions === 'string' && cfg.mixed_filament_definitions.startsWith('1,2,0,0,50;1,3,0,0,50'));
  assert.ok(cfg.mixed_filament_definitions.includes('u1001'));
  assert.equal(Object.keys(cfg).length <= 25, true);
  for (const bad of ['type', 'inherits', 'instantiation', 'setting_id']) assert.ok(!(bad in cfg), `AGPL key ${bad}`);
  assert.equal(cfg.printer_settings_id, 'Snapmaker U1 (0.4 nozzle)');
  assert.equal(cfg.print_settings_id, '0.10mm Color Mixing @Snapmaker U1 (0.4 nozzle)');
  assert.equal(cfg.layer_height, '0.1');
  assert.equal(cfg.initial_layer_print_height, '0.1');
  assert.deepEqual(cfg.filament_colour, ['#00C3FF', '#F54399', '#FAE727', '#9199A4']);
  assert.deepEqual(cfg.filament_settings_id, Array(4).fill('Snapmaker PLA Full Spectrum @U1 0.4 nozzle'));
  assert.equal(cfg.bottom_color_penetration_layers, '6');
  assert.equal(cfg.top_color_penetration_layers, '8');
  assert.equal(cfg.enable_prime_tower, '1');
  assert.equal(cfg.prime_tower_width, '30');

  const K = mr.meshes.length;
  const partsXml = files.get('3D/Objects/parts.model').data.toString('utf8');
  const model = files.get('3D/3dmodel.model').data.toString('utf8');
  const settings = files.get('Metadata/model_settings.config').data.toString('utf8');
  const partIds = [...partsXml.matchAll(/<object id="(\d+)"/g)].map((m) => +m[1]);
  assert.deepEqual(partIds, Array.from({ length: K }, (_, i) => i + 1));
  const compIds = [...model.matchAll(/<component objectid="(\d+)"/g)].map((m) => +m[1]);
  assert.deepEqual(compIds, partIds);
  assert.ok(model.includes(`<object id="${K + 1}"`), 'wrapper object K+1');
  const cfgPartIds = [...settings.matchAll(/<part id="(\d+)"/g)].map((m) => +m[1]);
  assert.deepEqual(cfgPartIds, partIds);
  const extruders = [...settings.matchAll(/<metadata key="extruder" value="(\d+)"\/>/g)].map((m) => +m[1]);
  assert.deepEqual(extruders, mr.meshes.map((m) => m.extruder));
  assert.ok(extruders.some((e) => e >= 5), `virtual extruder >= 5 present: ${extruders}`);

  const tm = model.match(/<item objectid="\d+" printable="1" transform="([^"]+)"\/>/);
  assert.ok(tm, 'build item transform');
  const t = tm[1].split(/\s+/).map(Number);
  assert.ok(Math.abs((mr.bounds.minX + mr.bounds.maxX) / 2 + t[9] - 135) < 1e-3);
  assert.ok(Math.abs((mr.bounds.minY + mr.bounds.maxY) / 2 + t[10] - 135) < 1e-3);
  assert.ok(Math.abs(mr.bounds.minZ + t[11]) < 1e-3);
});

test('native_mix: keyring uses physical T4 extruder 4 and upright keeps positive volume / minZ 0', () => {
  const w = 12, h = 20;
  const rgba = new Uint8ClampedArray(w * h * 4);
  for (let y = 3; y < h - 3; y++) for (let x = 3; x < w - 3; x++) {
    const k = (y * w + x) * 4;
    rgba[k] = 0; rgba[k + 1] = 195; rgba[k + 2] = 255; rgba[k + 3] = 255;
  }
  const mix = solveNativeMixImage(rgba, { width: w, height: h, bundleId: 'cmyw' });
  const flat = buildNativeMixMeshes(mix, { orientation: 'flat', keyring: true, thicken: false });
  assert.equal(flat.verification.ok, true, JSON.stringify(flat.verification.results.filter((r) => !r.ok)));
  assert.ok(flat.meshes.some((m) => m.extruder === 4), 'keyring loop assigned to T4 physical extruder 4');
  assert.ok(flat.meshes.every((m) => m.manifold.ok && m.manifold.signedVolume > 0), 'outward orientation positive volume');
  const up = buildNativeMixMeshes(mix, { orientation: 'upright', keyring: true, thicken: false });
  assert.equal(up.verification.ok, true);
  assert.ok(Math.abs(up.bounds.minZ) < 1e-9);
  assert.ok(up.meshes.every((m) => m.manifold.signedVolume > 0), 'right-handed rotation preserves outward normals');
  assert.ok(Math.abs(up.depthMm - 4.0) < 1e-9, 'upright minimum 4.0mm thickness');
});
