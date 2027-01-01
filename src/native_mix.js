// PixelForge - Native Snapmaker Orca Color Mixing .3mf
// Four physical spools (extruder 1..4) + virtual mixed filaments (extruder 5..64)
// registered through Metadata/project_settings.config mixed_filament_definitions.
// Pure ES module, no dependencies, identical in browser and Node.

import {
  hexToRgb, rgbToHex, srgbToLinear, linearRgbToRgb,
  rgbToLab, linearRgbToLab, deltaE2000, chromaDriftPenalty,
} from './optical.js';
import { cropGrid, thickenSilhouette, addKeyringLoop, meshOccupancy, verifyManifold } from './mesher.js';
import { buildProjectSettingsConfig, zipDeflate } from './export3mf.js';

const MIX_HEADER = '1,2,0,0,50;1,3,0,0,50;1,4,0,0,50;2,3,0,0,50;2,4,0,0,50;3,4,0,0,50';
const MAX_VIRTUAL = 56; // 4 physical + 56 virtual = 60 <= Orca GUI cap (64)
const NS = 'http://schemas.microsoft.com/3dmanufacturing/core/2015/02';
const enc = new TextEncoder();
const esc = (s) => String(s).replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');

const SPOOL_SETS = {
  cmyg: [
    { id: 'T1', name: 'Cyan', hex: '#00C3FF' },
    { id: 'T2', name: 'Magenta', hex: '#F54399' },
    { id: 'T3', name: 'Yellow', hex: '#FAE727' },
    { id: 'T4', name: 'Gray', hex: '#9199A4' },
  ],
  cmyk_dark: [
    { id: 'T1', name: 'Cyan', hex: '#00C3FF' },
    { id: 'T2', name: 'Magenta', hex: '#F54399' },
    { id: 'T3', name: 'Yellow', hex: '#FAE727' },
    { id: 'T4', name: 'Black', hex: '#181A1F' },
  ],
  cmyw: [
    { id: 'T1', name: 'Cyan', hex: '#00C3FF' },
    { id: 'T2', name: 'Magenta', hex: '#F54399' },
    { id: 'T3', name: 'Yellow', hex: '#FAE727' },
    { id: 'T4', name: 'White', hex: '#F5F4F2' },
  ],
};

/** 4-spool physical palette for native Orca Color Mixing. 1-based extruder IDs. */
export function getNativeMixSpools(bundleId) {
  const key = String(bundleId ?? 'cmyw').toLowerCase().replace(/[^a-z0-9]/g, '');
  const set = key === 'cmyg' ? SPOOL_SETS.cmyg : key === 'cmykdark' || key === 'cmyk' ? SPOOL_SETS.cmyk_dark : SPOOL_SETS.cmyw;
  return set.map((s, i) => ({
    extruder: i + 1,
    id: s.id,
    name: s.name,
    hex: s.hex,
    hex6: s.hex.replace('#', '').toUpperCase(),
    rgb: hexToRgb(s.hex),
  }));
}

function normalizeImage(input, opts = {}) {
  if (input && input.data && Number.isFinite(input.width) && Number.isFinite(input.height)) {
    return { rgba: input.data, width: input.width, height: input.height };
  }
  if (input && input.rgba && Number.isFinite(input.width) && Number.isFinite(input.height)) {
    return { rgba: input.rgba, width: input.width, height: input.height };
  }
  if (input && input.rgba && Number.isFinite(input.w) && Number.isFinite(input.h)) {
    return { rgba: input.rgba, width: input.w, height: input.h };
  }
  if (input && input.data && Number.isFinite(input.w) && Number.isFinite(input.h)) {
    return { rgba: input.data, width: input.w, height: input.h };
  }
  const width = Number(opts.width ?? opts.w ?? input?.width);
  const height = Number(opts.height ?? opts.h ?? input?.height);
  if (input && Number.isFinite(width) && Number.isFinite(height)) {
    return { rgba: input, width, height };
  }
  throw new TypeError('solveNativeMixImage needs imageData {data|rgba,width|w,height|h}');
}

function buildMixCandidates(spools) {
  const linSpools = spools.map((s) => s.rgb.map((c) => srgbToLinear(c)));
  const eps = 1e-5;
  const cands = [];
  for (let a = 0; a <= 10; a++) {
    for (let b = 0; b <= 10 - a; b++) {
      for (let c = 0; c <= 10 - a - b; c++) {
        const d = 10 - a - b - c;
        const weights = [a * 10, b * 10, c * 10, d * 10];
        const ids = [];
        for (let i = 0; i < 4; i++) if (weights[i] > 0) ids.push(i + 1);
        const add = [0, 0, 0];
        const logSum = [0, 0, 0];
        for (let i = 0; i < 4; i++) {
          const w = weights[i] / 100;
          if (w <= 0) continue;
          for (let k = 0; k < 3; k++) {
            add[k] += w * linSpools[i][k];
            logSum[k] += w * Math.log(Math.max(linSpools[i][k], eps));
          }
        }
        const lin = [0, 0, 0];
        for (let k = 0; k < 3; k++) {
          const geom = Math.exp(logSum[k]);
          // Mostly subtractive (KM-like multiplicative transmittance) with a
          // small additive linear-light surface term.
          lin[k] = Math.max(0, Math.min(1, 0.85 * geom + 0.15 * add[k]));
        }
        const rgb = linearRgbToRgb(lin);
        cands.push({
          weights, ids,
          mixed: ids.length > 1,
          lin, rgb,
          lab: linearRgbToLab(lin),
        });
      }
    }
  }
  return cands;
}

function scoreCandidate(targetLab, cand) {
  return deltaE2000(targetLab, cand.lab) + chromaDriftPenalty(targetLab, cand.lab);
}

function beat(cand, weights, ids, stableId) {
  if (ids.length === 2) {
    const a = ids[0], b = ids[1];
    const mixB = weights[b - 1];
    return `${a},${b},1,1,${mixB},0,g,w,m2,z0,xa0,xb0,d0,o0,u${stableId},cm0`;
  }
  const ws = ids.map((id) => weights[id - 1]);
  return `${ids[0]},${ids[1]},1,1,50,0,g${ids.join('')},w${ws.join('/')},m0,z0,xa0,xb0,d0,o0,u${stableId},cm3`;
}

/** Per-pixel color -> 4-spool recipe solver with virtual filament cap. */
export function solveNativeMixImage(imageData, opts = {}) {
  const { rgba, width, height } = normalizeImage(imageData, opts);
  if (!rgba || rgba.length < width * height * 4) throw new TypeError('rgba buffer too small for width*height');
  const bundleId = opts.bundleId ?? opts.bundle ?? 'cmyw';
  const alphaThreshold = opts.alphaThreshold ?? 128;
  const maxVirtual = Math.min(MAX_VIRTUAL, Math.max(0, Number(opts.maxVirtual ?? MAX_VIRTUAL) | 0));
  const spools = getNativeMixSpools(bundleId);
  const candidates = buildMixCandidates(spools);
  const singleIdx = [0, 1, 2, 3].map((sp) => candidates.findIndex((c) => c.ids.length === 1 && c.ids[0] === sp + 1));

  // Unique opaque pixel colors
  const uniqMap = new Map();
  const uniq = [];
  const pixelUi = new Int32Array(width * height).fill(-1);
  for (let idx = 0; idx < width * height; idx++) {
    const k = idx * 4;
    if (rgba[k + 3] < alphaThreshold) continue;
    const key = (rgba[k] << 16) | (rgba[k + 1] << 8) | rgba[k + 2];
    let ui = uniqMap.get(key);
    if (ui === undefined) {
      ui = uniq.length;
      uniqMap.set(key, ui);
      const rgb = [rgba[k], rgba[k + 1], rgba[k + 2]];
      uniq.push({ key, rgb, lab: rgbToLab(rgb), pixels: 0, cand: -1 });
    }
    uniq[ui].pixels++;
    pixelUi[idx] = ui;
  }

  const selectedMixed = new Set();
  const bestAllowed = (ui, allowNewMix) => {
    const u = uniq[ui];
    let best = -1, bestScore = Infinity;
    for (let ci = 0; ci < candidates.length; ci++) {
      const c = candidates[ci];
      if (c.mixed && !selectedMixed.has(ci) && !allowNewMix) continue;
      const s = scoreCandidate(u.lab, c);
      if (s < bestScore) { bestScore = s; best = ci; }
    }
    return best;
  };

  for (let ui = 0; ui < uniq.length; ui++) {
    const ci = bestAllowed(ui, true);
    uniq[ui].cand = ci;
    if (candidates[ci].mixed) selectedMixed.add(ci);
  }

  const usageOf = (ci) => {
    let n = 0;
    for (const u of uniq) if (u.cand === ci) n += u.pixels;
    return n;
  };

  // Cap virtual filaments: drop least-used mixed recipe, reassign to remaining.
  while (selectedMixed.size > maxVirtual) {
    let drop = -1, dropUse = Infinity;
    for (const ci of selectedMixed) {
      const use = usageOf(ci);
      if (use < dropUse || (use === dropUse && ci > drop)) { dropUse = use; drop = ci; }
    }
    selectedMixed.delete(drop);
    for (let ui = 0; ui < uniq.length; ui++) {
      if (uniq[ui].cand === drop) uniq[ui].cand = bestAllowed(ui, false);
    }
  }

  // Sort virtual recipes by pixel usage descending -> extruder 5.. and stableId 1001..
  const virtualList = [...selectedMixed].map((ci) => ({ ci, use: usageOf(ci) }))
    .sort((x, y) => {
      if (y.use !== x.use) return y.use - x.use;
      const ca = candidates[x.ci], cb = candidates[y.ci];
      for (let i = 0; i < 4; i++) if (ca.weights[i] !== cb.weights[i]) return cb.weights[i] - ca.weights[i];
      return x.ci - y.ci;
    });
  const extruderOfCand = new Map();
  for (let sp = 0; sp < 4; sp++) extruderOfCand.set(singleIdx[sp], sp + 1);
  const virtualRecipes = virtualList.map((v, i) => {
    const extruder = 5 + i;
    const stableId = 1001 + i;
    extruderOfCand.set(v.ci, extruder);
    const c = candidates[v.ci];
    const weights = c.weights.slice();
    const ids = c.ids.slice();
    const definition = beat(c, weights, ids, stableId);
    return {
      extruder, stableId, virtual: true,
      ids, weights,
      rgb: c.rgb.slice(),
      hex: rgbToHex(c.rgb[0], c.rgb[1], c.rgb[2]),
      pixels: v.use,
      definition,
      candIndex: v.ci,
    };
  });

  // Assign virtual metadata onto recipes; build recipe table (physical 4 + virtual).
  const physicalUsedSet = new Set();
  const pixelsPerExtruder = new Map();
  const extruderGrid = new Int16Array(width * height).fill(-1);
  const previewRgba = new Uint8ClampedArray(width * height * 4);
  const errors = [];
  let errorSum = 0;
  let opaqueCount = 0;

  for (let idx = 0; idx < width * height; idx++) {
    const ui = pixelUi[idx];
    if (ui < 0) continue;
    const u = uniq[ui];
    const ex = extruderOfCand.get(u.cand);
    extruderGrid[idx] = ex;
    if (ex >= 1 && ex <= 4) physicalUsedSet.add(ex);
    pixelsPerExtruder.set(ex, (pixelsPerExtruder.get(ex) || 0) + 1);
    const c = candidates[u.cand];
    const k = idx * 4;
    previewRgba[k] = c.rgb[0]; previewRgba[k + 1] = c.rgb[1]; previewRgba[k + 2] = c.rgb[2]; previewRgba[k + 3] = 255;
    const de = deltaE2000(u.lab, c.lab);
    errors.push(de); errorSum += de; opaqueCount++;
  }

  // Recompute pixel usage per candidate recipe (only candidate labels are exact;
  // pixelsPerExtruder already matches recipe usage since extruder is 1:1).
  const recipes = [];
  for (let sp = 0; sp < 4; sp++) {
    const spool = spools[sp];
    const weights = [0, 0, 0, 0]; weights[sp] = 100;
    recipes.push({
      extruder: sp + 1, stableId: null, virtual: false,
      ids: [sp + 1], weights, rgb: spool.rgb.slice(), hex: spool.hex, pixels: pixelsPerExtruder.get(sp + 1) || 0,
      name: `${spool.id}_${spool.name}`,
    });
  }
  for (const vr of virtualRecipes) recipes.push({ ...vr });
  recipes.sort((a, b) => a.extruder - b.extruder);

  const mixedFilamentDefinitions = [
    MIX_HEADER,
    ...virtualRecipes.map((v) => v.definition),
  ].join(';');

  errors.sort((a, b) => a - b);
  const meanDeltaE00 = opaqueCount ? errorSum / opaqueCount : 0;
  const p95DeltaE00 = errors.length ? errors[Math.min(errors.length - 1, Math.floor(errors.length * 0.95))] : 0;

  return {
    width, height, bundleId, spools,
    recipes, virtualRecipes,
    extruderGrid, previewRgba,
    mixedFilamentDefinitions,
    stats: {
      physicalUsed: physicalUsedSet.size,
      virtualCount: virtualRecipes.length,
      totalParts: physicalUsedSet.size + virtualRecipes.length,
      meanDeltaE00,
      p95DeltaE00,
    },
  };
}

/** Build per-extruder strict 2-manifold slabs for native Color Mixing. */
export function buildNativeMixMeshes(mixResult, opts = {}) {
  if (!mixResult || !mixResult.width || !mixResult.height) throw new TypeError('mixResult needs width/height');
  const lengthMm = Number(opts.lengthMm ?? 120);
  const totalThicknessMm = Number(opts.totalThicknessMm ?? 2.4);
  const orientation = opts.orientation === 'upright' ? 'upright' : 'flat';
  const thicken = opts.thicken !== false;
  const keyring = opts.keyring === true || opts.keyringLoop === true;
  const bedMm = Array.isArray(opts.bedMm) ? opts.bedMm : [270, 270];
  const W0 = mixResult.width, H0 = mixResult.height;

  // Label grid from extruderGrid, then shared silhouette correction once.
  let grid = [];
  for (let y = 0; y < H0; y++) {
    const row = new Array(W0);
    for (let x = 0; x < W0; x++) {
      const v = mixResult.extruderGrid[y * W0 + x];
      row[x] = v > 0 ? v : -1;
    }
    grid.push(row);
  }
  grid = cropGrid(grid);
  if (!grid.length) {
    return {
      width: 0, height: 0, pitchMm: 0, orientation, slabThicknessMm: 0,
      totalThicknessMm, spools: mixResult.spools, recipes: mixResult.recipes,
      virtualRecipes: mixResult.virtualRecipes,
      mixedFilamentDefinitions: mixResult.mixedFilamentDefinitions,
      meshes: [], warnings: [{ code: 'empty', message: 'no opaque pixels' }],
      verification: { ok: true, results: [], totalBoundaryEdges: 0, totalNonManifoldEdges: 0, totalTriangles: 0 },
    };
  }
  if (thicken) grid = thickenSilhouette(grid, { enabled: true });
  if (keyring) grid = addKeyringLoop(grid, { label: 4 });

  const H = grid.length, W = grid[0].length;
  const pitch = Number(opts.pitchMm ?? (lengthMm / Math.max(1, H)));
  const slabThickness = orientation === 'upright' ? Math.max(4.0, totalThicknessMm) : totalThicknessMm;
  const zLevels = [0, slabThickness];

  const used = new Set();
  for (const row of grid) for (const v of row) if (v > 0) used.add(v);
  const extruders = [...used].sort((a, b) => a - b);

  const recipeByEx = new Map((mixResult.recipes || []).map((r) => [r.extruder, r]));
  const spoolByEx = new Map((mixResult.spools || []).map((s) => [s.extruder, s]));

  let meshes = extruders.map((ex) => {
    const occ = grid.map((row) => row.map((v) => v === ex));
    const m = meshOccupancy([occ], pitch, zLevels);
    const recipe = recipeByEx.get(ex);
    const spool = spoolByEx.get(ex);
    const displayHex = recipe?.hex || spool?.hex || '#CCCCCC';
    return {
      extruder: ex,
      name: recipe?.virtual ? `Mix_E${ex}_u${recipe.stableId}` : (spool ? `${spool.id}_${spool.name}` : `E${ex}`),
      displayHex: String(displayHex).replace('#', '').toUpperCase().slice(0, 6),
      vertices: m.vertices,
      triangles: m.triangles,
      vertexCount: m.vertexCount,
      triangleCount: m.triangleCount,
    };
  });

  if (orientation === 'upright') {
    let maxY = -Infinity;
    for (const m of meshes) for (const v of m.vertices) if (v[1] > maxY) maxY = v[1];
    if (Number.isFinite(maxY)) {
      for (const m of meshes) {
        for (const v of m.vertices) {
          const x = v[0], y = v[1], z = v[2];
          // Right-handed rotation (det +1): (x, y, z) -> (x, z, maxY - y)
          v[0] = x; v[1] = z; v[2] = maxY - y;
        }
      }
    }
  }

  // Ensure bed placement sanity / warnings
  const warnings = [];
  const widthMm = W * pitch;
  const heightMm = H * pitch;
  const depthMm = slabThickness;
  let minX = Infinity, maxX = -Infinity, minY = Infinity, maxYv = -Infinity, minZ = Infinity, maxZ = -Infinity;
  for (const m of meshes) for (const v of m.vertices) {
    if (v[0] < minX) minX = v[0]; if (v[0] > maxX) maxX = v[0];
    if (v[1] < minY) minY = v[1]; if (v[1] > maxYv) maxYv = v[1];
    if (v[2] < minZ) minZ = v[2]; if (v[2] > maxZ) maxZ = v[2];
  }
  if (orientation === 'flat') {
    if (widthMm > bedMm[0] || heightMm > bedMm[1]) warnings.push({ code: 'exceeds_bed', message: `model ${widthMm}x${heightMm}mm exceeds bed ${bedMm[0]}x${bedMm[1]}mm` });
  } else {
    if (widthMm > bedMm[0] || depthMm > bedMm[1]) warnings.push({ code: 'exceeds_bed', message: `upright footprint ${widthMm}x${depthMm}mm exceeds bed ${bedMm[0]}x${bedMm[1]}mm` });
    if (heightMm > 270) warnings.push({ code: 'exceeds_bed_height', message: `upright height ${heightMm.toFixed(1)}mm exceeds 270mm` });
  }

  const results = meshes.map((m) => ({ extruder: m.extruder, name: m.name, ...verifyManifold(m) }));
  for (let i = 0; i < meshes.length; i++) {
    meshes[i].manifold = results[i];
    meshes[i].verified = results[i].ok;
  }
  const verification = {
    ok: results.every((r) => r.ok),
    results,
    totalBoundaryEdges: results.reduce((a, r) => a + r.boundaryEdges, 0),
    totalNonManifoldEdges: results.reduce((a, r) => a + r.nonManifoldEdges, 0),
    totalTriangles: results.reduce((a, r) => a + r.triangleCount, 0),
  };

  return {
    width: W, height: H, pitchMm: pitch,
    bundleId: mixResult.bundleId,
    widthMm, heightMm, depthMm,
    orientation, slabThicknessMm: slabThickness, totalThicknessMm,
    spools: mixResult.spools,
    recipes: mixResult.recipes,
    virtualRecipes: mixResult.virtualRecipes,
    mixedFilamentDefinitions: mixResult.mixedFilamentDefinitions,
    stats: mixResult.stats,
    meshes, warnings, verification,
    bedMm,
    bounds: { minX, maxX, minY, maxY: maxYv, minZ, maxZ },
  };
}

/** Native Color Mixing .3mf (7-entry ZIP, no M600 pause XML). */
export async function exportNativeMix3mf(mixMeshResult, meta = {}) {
  const meshes = mixMeshResult.meshes || [];
  const title = meta.title ?? meta.name ?? 'PixelForge Native Color Mixing';
  const bundleId = meta.bundleId ?? mixMeshResult.bundleId ?? 'cmyw';
  const spools = mixMeshResult.spools || getNativeMixSpools(bundleId);
  const mixedFilamentDefinitions = meta.mixedFilamentDefinitions ?? mixMeshResult.mixedFilamentDefinitions ?? MIX_HEADER;

  const baseXml = meshes.map((part) =>
    `<base name="${esc(part.name || `Part_${part.extruder}`)}" displaycolor="${String(part.displayHex || 'CCCCCC').replace(/^#/, '').toUpperCase().slice(0, 6)}FF"/>`).join('');

  let objectsXml = '';
  meshes.forEach((part, pi) => {
    const verts = part.vertices || [], tris = part.triangles || [];
    const vx = verts.map((v) => `<vertex x="${v[0].toFixed(3)}" y="${v[1].toFixed(3)}" z="${v[2].toFixed(3)}"/>`).join('');
    const tx = tris.map((tri) => `<triangle v1="${tri[0]}" v2="${tri[1]}" v3="${tri[2]}"/>`).join('');
    objectsXml += `<object id="${pi + 1}" type="model" name="${esc(part.name || `Part_${part.extruder}`)}" pid="1" pindex="${pi}"><mesh><vertices>${vx}</vertices><triangles>${tx}</triangles></mesh></object>`;
  });

  const bedMm = Array.isArray(meta.bedMm) ? meta.bedMm : (Array.isArray(mixMeshResult.bedMm) ? mixMeshResult.bedMm : [270, 270]);
  const bedCx = Number(bedMm[0]) / 2 || 135;
  const bedCy = Number(bedMm[1]) / 2 || 135;
  const fmt = (v) => (Number.isInteger(v) ? String(v) : String(+v.toFixed(3)));
  let minX = Infinity, maxX = -Infinity, minY = Infinity, maxY = -Infinity, minZ = Infinity;
  for (const part of meshes) for (const v of part.vertices || []) {
    if (v[0] < minX) minX = v[0]; if (v[0] > maxX) maxX = v[0];
    if (v[1] < minY) minY = v[1]; if (v[1] > maxY) maxY = v[1];
    if (v[2] < minZ) minZ = v[2];
  }
  const cx = Number.isFinite(minX) ? (minX + maxX) / 2 : 0;
  const cy = Number.isFinite(minY) ? (minY + maxY) / 2 : 0;
  const cz = Number.isFinite(minZ) ? minZ : 0;
  const itemTransform = `1 0 0 0 1 0 0 0 1 ${fmt(bedCx - cx)} ${fmt(bedCy - cy)} ${fmt(-cz)}`;
  const comps = meshes.map((_, pi) => `<component objectid="${pi + 1}"/>`).join('');
  const model3d = `<?xml version="1.0" encoding="UTF-8"?>`
    + `<model unit="millimeter" xml:lang="en-US" xmlns="${NS}">`
    + `<metadata name="Application">PixelForge (Snapmaker U1 Full Spectrum)</metadata>`
    + `<metadata name="Title">${esc(title)}</metadata>`
    + `<resources><basematerials id="1">${baseXml}</basematerials>${objectsXml}`
    + `<object id="${meshes.length + 1}" type="model" name="${esc(title)}"><components>${comps}</components></object>`
    + `</resources><build><item objectid="${meshes.length + 1}" printable="1" transform="${itemTransform}"/></build></model>`;

  const partsXml = `<?xml version="1.0" encoding="UTF-8"?><model unit="millimeter" xmlns="${NS}">`
    + `<resources>${objectsXml}</resources><build/></model>`;

  const partEntries = meshes.map((part, pi) =>
    `<part id="${pi + 1}" subtype="normal_part"><metadata key="name" value="${esc(part.name || `Part_${part.extruder}`)}"/>`
    + `<metadata key="extruder" value="${esc(String(part.extruder))}"/></part>`).join('');
  const config = `<?xml version="1.0" encoding="UTF-8"?><config><object id="${meshes.length + 1}">`
    + `<metadata key="name" value="${esc(title)}"/>${partEntries}</object></config>`;

  const contentTypes = `<?xml version="1.0" encoding="UTF-8"?>`
    + `<Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types">`
    + `<Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/>`
    + `<Default Extension="model" ContentType="application/vnd.ms-package.3dmanufacturing-3dmodel+xml"/>`
    + `<Default Extension="config" ContentType="application/xml"/>`
    + `</Types>`;
  const rels = `<?xml version="1.0" encoding="UTF-8"?>`
    + `<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">`
    + `<Relationship Target="/3D/3dmodel.model" Id="rel0" Type="http://schemas.microsoft.com/3dmanufacturing/2013/01/3dmodel"/></Relationships>`;
  const partsRels = `<?xml version="1.0" encoding="UTF-8"?>`
    + `<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">`
    + `<Relationship Target="/3D/Objects/parts.model" Id="rel0" Type="http://schemas.microsoft.com/3dmanufacturing/2013/01/3dmodel"/></Relationships>`;

  const cfg = buildProjectSettingsConfig({
    ...meta,
    bundleId,
    nozzleMm: meta.nozzleMm ?? 0.4,
    filamentColors: spools.map((s) => s.hex),
    mixedFilamentDefinitions,
  });

  const files = [
    { name: '[Content_Types].xml', data: enc.encode(contentTypes) },
    { name: '_rels/.rels', data: enc.encode(rels) },
    { name: '3D/_rels/3dmodel.model.rels', data: enc.encode(partsRels) },
    { name: '3D/3dmodel.model', data: enc.encode(model3d) },
    { name: '3D/Objects/parts.model', data: enc.encode(partsXml) },
    { name: 'Metadata/model_settings.config', data: enc.encode(config) },
    { name: 'Metadata/project_settings.config', data: enc.encode(cfg) },
  ];
  return zipDeflate(files);
}
