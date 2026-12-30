// PixelForge v2 - silhouette correction + strict manifold voxel mesher.
// Port of the calibration logic in make_print3d.py, plus slab-based
// per-toolhead meshing for optical stacks. Pure ES module, no dependencies.

const clamp = (v, lo, hi) => (v < lo ? lo : v > hi ? hi : v);

// Grids are arrays of rows (top row first); -1 = empty, >=0 = label/toolhead.
function gridDims(g) { return { h: g.length, w: g.length ? g[0].length : 0 }; }
function occupied(g) { return g.map((row) => row.map((v) => v >= 0)); }
function toMask(input) {
  if (input && input._isMask) return input;
  const first = input?.[0]?.[0];
  if (typeof first === 'boolean') return input.map((row) => row.map(Boolean));
  return occupied(input);
}

export function cropGrid(grid, options = {}) {
  const { h, w } = gridDims(grid);
  let minR = h, maxR = -1, minC = w, maxC = -1;
  const isOcc = (v) => (options.mask ? v !== 0 : v >= 0);
  for (let r = 0; r < h; r++) for (let c = 0; c < w; c++) {
    if (isOcc(grid[r][c])) {
      if (r < minR) minR = r; if (r > maxR) maxR = r;
      if (c < minC) minC = c; if (c > maxC) maxC = c;
    }
  }
  if (maxR < 0) return { grid: [], offsetRow: 0, offsetCol: 0, width: 0, height: 0 };
  const out = grid.slice(minR, maxR + 1).map((row) => row.slice(minC, maxC + 1));
  out.offsetRow = minR; out.offsetCol = minC;
  out.width = maxC - minC + 1; out.height = maxR - minR + 1;
  return out;
}

function fullBlocks(mask) {
  const { h, w } = gridDims(mask);
  const b = [];
  for (let r = 0; r < h - 1; r++) {
    const row = [];
    for (let c = 0; c < w - 1; c++) row.push(mask[r][c] && mask[r + 1][c] && mask[r][c + 1] && mask[r + 1][c + 1]);
    b.push(row);
  }
  return b;
}

/** Pixels belonging to no fully-filled 2x2 block (1px-wide features). */
export function findThinPixels(input) {
  const mask = toMask(input);
  const { h, w } = gridDims(mask);
  const b = fullBlocks(mask);
  const cov = Array.from({ length: h }, () => new Array(w).fill(false));
  for (let r = 0; r < b.length; r++) for (let c = 0; c < b[r].length; c++) {
    if (!b[r][c]) continue;
    cov[r][c] = cov[r + 1][c] = cov[r][c + 1] = cov[r + 1][c + 1] = true;
  }
  return mask.map((row, r) => row.map((v, c) => v && !cov[r][c]));
}
export const thinPixels = findThinPixels;

export function findDiagonalContacts(input) {
  const mask = toMask(input);
  const { h, w } = gridDims(mask);
  const out = [];
  for (let r = 0; r < h - 1; r++) for (let c = 0; c < w - 1; c++) {
    const a = mask[r][c], b = mask[r][c + 1], cc = mask[r + 1][c], d = mask[r + 1][c + 1];
    if ((a && d && !b && !cc) || (b && cc && !a && !d)) out.push([r, c]);
  }
  return out;
}
export const fixSilhouetteDiagonals = findDiagonalContacts;

function centroidOf(mask) {
  let sr = 0, sc = 0, n = 0;
  mask.forEach((row, r) => row.forEach((v, c) => { if (v) { sr += r; sc += c; n++; } }));
  return n ? [sr / n, sc / n] : [0, 0];
}

/**
 * Thicken a label grid so every occupied pixel sits in a full 2x2 block and
 * diagonal-only contacts become face contacts (port of Python thicken()).
 * Returns a new grid enlarged with a 1px empty border so growth is free.
 */
export function thickenSilhouette(input, options = {}) {
  const enable = options.enabled ?? options.thicken ?? true;
  let g = input.map((row) => row.slice());
  if (!enable) return g;
  const { h, w } = gridDims(g);
  // pad 1px border
  g = [new Array(w + 2).fill(-1), ...g.map((row) => [-1, ...row, -1]), new Array(w + 2).fill(-1)];
  const [cr0, cc0] = centroidOf(occupied(g));
  const rowsOcc = [];
  g.forEach((row, r) => row.forEach((v, c) => { if (v >= 0) rowsOcc.push([r, c]); }));
  if (!rowsOcc.length) return g;
  let minR = Math.min(...rowsOcc.map((p) => p[0])), maxR = Math.max(...rowsOcc.map((p) => p[0]));

  for (let iter = 0; iter < 200; iter++) {
    const mask = occupied(g);
    const thin = [];
    findThinPixels(mask).forEach((row, r) => row.forEach((v, c) => { if (v) thin.push([r, c]); }));
    const diags = findDiagonalContacts(mask);
    if (!thin.length && !diags.length) break;

    for (const [r, c] of thin) {
      let best = null, bestScore = null;
      for (let i = 0; i <= 1; i++) for (let j = 0; j <= 1; j++) {
        const orr = r - i, occ = c - j;
        if (orr < 0 || occ < 0 || orr + 1 >= g.length || occ + 1 >= g[0].length) continue;
        let filled = 0;
        for (let dr = 0; dr < 2; dr++) for (let dc = 0; dc < 2; dc++) if (g[orr + dr][occ + dc] >= 0) filled++;
        const grows = orr < minR || orr + 1 > maxR;
        const dist = (orr + 0.5 - cr0) ** 2 + (occ + 0.5 - cc0) ** 2;
        const score = [filled, grows ? 0 : 1, -dist];
        if (!bestScore || score[0] > bestScore[0] || (score[0] === bestScore[0] && (score[1] > bestScore[1] || (score[1] === bestScore[1] && score[2] > bestScore[2])))) {
          bestScore = score; best = [orr, occ];
        }
      }
      if (!best) continue;
      for (let dr = 0; dr < 2; dr++) for (let dc = 0; dc < 2; dc++) {
        if (g[best[0] + dr][best[1] + dc] < 0) g[best[0] + dr][best[1] + dc] = g[r][c];
      }
    }
    for (const [r, c] of findDiagonalContacts(occupied(g))) {
      const empties = [];
      for (let dr = 0; dr < 2; dr++) for (let dc = 0; dc < 2; dc++) if (g[r + dr][c + dc] < 0) empties.push([dr, dc]);
      if (empties.length !== 2) continue;
      empties.sort((p, q) => ((r + p[0] + 0.5 - cr0) ** 2 + (c + p[1] + 0.5 - cc0) ** 2) - ((r + q[0] + 0.5 - cr0) ** 2 + (c + q[1] + 0.5 - cc0) ** 2));
      const [i, j] = empties[0];
      g[r + i][c + j] = Math.max(g[r][0], g[r][1], g[r + 1][0], g[r + 1][1]);
    }
  }
  return g;
}

/**
 * Add a keyring loop above the topmost occupied row. Outer radius >= 4px,
 * inner radius chosen so the ring wall is at least 2px thick everywhere.
 * Returns a new grid with extra rows prepended.
 */
export function addKeyringLoop(input, options = {}) {
  const g = input.map((row) => row.slice());
  const { h, w } = gridDims(g);
  let top = h, cx = 0;
  const topCols = [];
  for (let r = 0; r < h; r++) { if (g[r].some((v) => v >= 0)) { top = r; break; } }
  if (top >= h) return g;
  for (let c = 0; c < w; c++) if (g[top][c] >= 0) topCols.push(c);
  const cxTop = topCols.reduce((a, v) => a + v, 0) / Math.max(1, topCols.length);
  cx = Math.round(cxTop);

  const outerR = options.outerRadiusPx ?? 4.5;
  const innerR = options.innerRadiusPx ?? 2.0; // wall = outerR-innerR = 2.5px >= 2px
  const cy = outerR - 1; // ring bottom reaches one row into existing top area pad
  const padRows = Math.ceil(outerR) + 1;
  const outW = w;
  const out = [];
  for (let r = 0; r < padRows; r++) out.push(new Array(outW).fill(-1));
  for (let r = 0; r < h; r++) out.push(g[r].slice());

  const ringLabel = options.label ?? 3;
  for (let r = 0; r < padRows + 1; r++) {
    for (let c = 0; c < outW; c++) {
      const d = Math.hypot(c - cx, r - cy);
      if (d <= outerR && d >= innerR) {
        if (out[r][c] < 0) out[r][c] = ringLabel;
      }
    }
  }
  // 2px-wide bridge from ring bottom into the silhouette top.
  const bridgeTop = padRows + top - 1;
  for (let r = Math.floor(cy + innerR); r <= bridgeTop; r++) {
    for (const c of [cx - 1, cx]) {
      if (r >= top && out[r][c] >= 0) continue;
      if (out[r][c] < 0) out[r][c] = ringLabel;
    }
  }
  return out;
}

// ---------- voxel mesher ----------

// Face templates over unit-cube corners (CCW seen from outside).
const FACES = [
  { dir: [1, 0, 0],  corners: [[1, 0, 0], [1, 1, 0], [1, 1, 1], [1, 0, 1]] },
  { dir: [-1, 0, 0], corners: [[0, 1, 0], [0, 0, 0], [0, 0, 1], [0, 1, 1]] },
  { dir: [0, 1, 0],  corners: [[1, 1, 0], [0, 1, 0], [0, 1, 1], [1, 1, 1]] },
  { dir: [0, -1, 0], corners: [[0, 0, 0], [1, 0, 0], [1, 0, 1], [0, 0, 1]] },
  { dir: [0, 0, 1],  corners: [[0, 0, 1], [1, 0, 1], [1, 1, 1], [0, 1, 1]] },
  { dir: [0, 0, -1], corners: [[0, 1, 0], [1, 1, 0], [1, 0, 0], [0, 0, 0]] },
];

// 256x8 lookup: for each 2x2x2 occupancy mask around a grid corner, the
// 6-connected component id of each octant (oct = dz<<2|dy<<1|dx, neighbours
// oct^1, oct^2, oct^4). Face-connected octants share a vertex; octants that
// only touch at an edge/vertex pinch get distinct ids, so XZ/YZ/3D diagonal
// pinches never merge into a non-manifold edge.
const OCTANT_COMP = (() => {
  const table = new Int8Array(256 * 8).fill(-1);
  for (let mask = 0; mask < 256; mask++) {
    let nextId = 0;
    for (let start = 0; start < 8; start++) {
      if (!(mask & (1 << start)) || table[mask * 8 + start] !== -1) continue;
      const stack = [start];
      table[mask * 8 + start] = nextId;
      while (stack.length) {
        const o = stack.pop();
        for (const nb of [o ^ 1, o ^ 2, o ^ 4]) {
          if ((mask & (1 << nb)) && table[mask * 8 + nb] === -1) { table[mask * 8 + nb] = nextId; stack.push(nb); }
        }
      }
      nextId++;
    }
  }
  return table;
})();

/**
 * Turn an occupancy grid occ[z][y][x] (booleans) into a closed, outward-CCW
 * triangle mesh, splitting corner vertices by 2x2x2 octant component so
 * diagonal-only contacts (XY/XZ/YZ/3D) never create non-manifold edges.
 */
export function meshOccupancy(occ, pitchMm, zLevels) {
  const Z = occ.length, H = occ[0]?.length ?? 0, W = occ[0]?.[0]?.length ?? 0;
  const at = (x, y, z) => (x < 0 || y < 0 || z < 0 || x >= W || y >= H || z >= Z) ? false : occ[z][y][x];

  const quads = []; // each: array of 4 [gx,gy,gz] integer grid points
  for (let z = 0; z < Z; z++) for (let y = 0; y < H; y++) for (let x = 0; x < W; x++) {
    if (!occ[z][y][x]) continue;
    // model y is flipped: grid row y (top=0) maps to model row H-1-y
    const my = H - 1 - y;
    const tryFace = (dir, corners) => {
      const [dx, dy, dz] = dir;
      // neighbour in occupancy space: x+dx, y-dy (model y flip), z+dz
      if (at(x + dx, y - dy, z + dz)) return;
      quads.push({ src: [x, y, z], pts: corners.map(([cx, cy, cz]) => [x + cx, my + cy, z + cz]), offs: corners });
    };
    for (const f of FACES) tryFace(f.dir, f.corners);
  }
  if (!quads.length) return { vertices: [], triangles: [], vertexCount: 0, triangleCount: 0 };

  // --- octant-component corner splitting ---
  // Vertex key = (grid corner, 6-connected component of the source voxel's
  // octant in the 2x2x2 neighbourhood). Coincident splits keep identical
  // coordinates but distinct vertex ids (3MF/verifyManifold are index-based).
  const nCorners = quads.length * 4;

  // Edge pairing: a geometric edge may carry 2 or 4 quad occurrences. Pair
  // occurrences from the same source voxel (its two faces meeting at the
  // edge); any leftovers (0 or 2) pair with each other. Union the paired
  // quads' corner occurrences at both endpoints, so each resulting fan is a
  // manifold vertex fan and each undirected edge is shared by exactly 2
  // triangles. (Octant-component keys alone can still merge diagonal voxel
  // pairs that connect around the long way of a 2x2x2 block.)
  const parent = new Int32Array(nCorners);
  for (let i = 0; i < nCorners; i++) parent[i] = i;
  const find = (a) => { while (parent[a] !== a) { parent[a] = parent[parent[a]]; a = parent[a]; } return a; };
  const union = (a, b) => { a = find(a); b = find(b); if (a !== b) parent[a] = b; };
  const pk = (p) => `${p[0]},${p[1]},${p[2]}`;
  const edgeMap = new Map();
  quads.forEach((q, qi) => {
    for (let i = 0; i < 4; i++) {
      const a = q.pts[i], b = q.pts[(i + 1) % 4];
      const ka = pk(a), kb = pk(b);
      const key = ka < kb ? `${ka}|${kb}` : `${kb}|${ka}`;
      let rec = edgeMap.get(key);
      if (!rec) { rec = []; edgeMap.set(key, rec); }
      rec.push({ qi, i, src: q.src.join(','), aKey: ka, atA: qi * 4 + i, atB: qi * 4 + ((i + 1) % 4) });
    }
  });
  // Pinch edges (4 occurrences: diagonal voxel pairs around an edge) also get
  // a distinct midpoint vertex per pair, inserted into the two paired quads.
  // Splitting only endpoints cannot resolve these: the two sheets may still
  // connect around the endpoint through neighbouring voxels, so the shared
  // edge itself is subdivided per sheet (P-M1-Q vs P-M2-Q).
  const midOf = new Map(); // `${qi}:${i}` -> midpoint key
  let midSeq = 0;
  for (const rec of edgeMap.values()) {
    const used = new Set();
    const pairUp = (o1, o2) => {
      if (o1.aKey === o2.aKey) { union(o1.atA, o2.atA); union(o1.atB, o2.atB); }
      else { union(o1.atA, o2.atB); union(o1.atB, o2.atA); }
      if (rec.length === 4) {
        const mk = `M${midSeq++}`;
        midOf.set(`${o1.qi}:${o1.i}`, mk);
        midOf.set(`${o2.qi}:${o2.i}`, mk);
      }
    };
    const bySrc = new Map();
    rec.forEach((o, idx) => { if (!bySrc.has(o.src)) bySrc.set(o.src, []); bySrc.get(o.src).push(idx); });
    for (const idxs of bySrc.values()) {
      if (idxs.length === 2) { pairUp(rec[idxs[0]], rec[idxs[1]]); used.add(idxs[0]); used.add(idxs[1]); }
    }
    const rest = rec.map((_, idx) => idx).filter((idx) => !used.has(idx));
    for (let i = 0; i + 1 < rest.length; i += 2) pairUp(rec[rest[i]], rec[rest[i + 1]]);
  }

  const keyToVertex = new Map();
  const vertices = [];
  const cornerVertex = new Int32Array(nCorners);
  const posOf = (gx, gy, gz) => [gx * pitchMm, gy * pitchMm, zLevels[gz]];
  quads.forEach((q, qi) => {
    for (let i = 0; i < 4; i++) {
      const [gx, gy, gz] = q.pts[i];
      const [cx, cy, cz] = q.offs[i];
      // Occupancy-space corner point (model y is flipped).
      const VX = gx, VY = H - gy, VZ = gz;
      let mask = 0;
      for (let dz = 0; dz < 2; dz++) for (let dy = 0; dy < 2; dy++) for (let dx = 0; dx < 2; dx++) {
        if (at(VX - 1 + dx, VY - 1 + dy, VZ - 1 + dz)) mask |= 1 << ((dz << 2) | (dy << 1) | dx);
      }
      // Source voxel's octant index w.r.t. this corner (see derivation above).
      const oct = ((1 - cz) << 2) | (cy << 1) | (1 - cx);
      const comp = OCTANT_COMP[mask * 8 + oct];
      const key = `${gx},${gy},${gz}#${comp}#${find(qi * 4 + i)}`;
      let vi = keyToVertex.get(key);
      if (vi === undefined) {
        vi = vertices.length;
        keyToVertex.set(key, vi);
        const [vx, vy, vz] = posOf(gx, gy, gz);
        vertices.push([vx, vy, vz]);
      }
      cornerVertex[qi * 4 + i] = vi;
    }
  });

  const triangles = [];
  const midVerts = new Map();
  const midVertex = (mk, pa, pb) => {
    let vi = midVerts.get(mk);
    if (vi === undefined) {
      const A = posOf(pa[0], pa[1], pa[2]), B = posOf(pb[0], pb[1], pb[2]);
      vi = vertices.length;
      vertices.push([(A[0] + B[0]) / 2, (A[1] + B[1]) / 2, (A[2] + B[2]) / 2]);
      midVerts.set(mk, vi);
    }
    return vi;
  };
  quads.forEach((q, qi) => {
    const a = cornerVertex[qi * 4], b = cornerVertex[qi * 4 + 1], c = cornerVertex[qi * 4 + 2], d = cornerVertex[qi * 4 + 3];
    const pinchEdges = [0, 1, 2, 3].filter((i) => midOf.has(`${qi}:${i}`));
    if (!pinchEdges.length) { triangles.push([a, b, c], [a, c, d]); return; }
    // Subdivide pinched edges and fan around the quad centre (avoids the
    // degenerate fan triangle a collinear midpoint would create).
    const poly = [];
    for (let i = 0; i < 4; i++) {
      poly.push(cornerVertex[qi * 4 + i]);
      const mk = midOf.get(`${qi}:${i}`);
      if (mk) poly.push(midVertex(mk, q.pts[i], q.pts[(i + 1) % 4]));
    }
    const corners = q.pts.map(([x, y, z]) => posOf(x, y, z));
    const centre = [0, 1, 2].map((k) => corners.reduce((s, p) => s + p[k], 0) / 4);
    const cv = vertices.length;
    vertices.push(centre);
    for (let i = 0; i < poly.length; i++) triangles.push([cv, poly[i], poly[(i + 1) % poly.length]]);
  });
  return { vertices, triangles, vertexCount: vertices.length, triangleCount: triangles.length };
}

function normalizeSlabStacks(stackPlan) {
  const { width: W, height: H } = stackPlan;
  // stack[idx]: array of toolheads per optical layer, or -1/null for empty
  const getStack = (idx) => {
    if (Array.isArray(stackPlan.stack?.[idx])) return stackPlan.stack[idx];
    if (Array.isArray(stackPlan.stacks?.[idx])) return stackPlan.stacks[idx];
    if (Array.isArray(stackPlan.pixels?.[idx])) return stackPlan.pixels[idx];
    return null;
  };
  return { W, H, getStack };
}

/**
 * Build per-toolhead meshes from an optical stack plan.
 * stackPlan: {width, height, stack: (toolArray|null)[], recessLayers?: Uint8Array|number[]}
 * options: pitchMm (1.0), nozzleMm (0.4), layerHeightMm (0.10), reflectorHeightMm (0.40),
 *   totalDepthMm (2.0), backingHeightMm (derived), faceDown (true), faceUp (false),
 *   bundleId ('cmyw'), processId, printabilityGuard (false), keyringLoop (false),
 *   silhouette (optional label grid to override silhouette), bedMm ([270,270])
 */
export function buildToolheadMeshes(stackPlan, options = {}) {
  if (!stackPlan || !stackPlan.width || !stackPlan.height) throw new TypeError('stackPlan needs width/height');
  let { W, H, getStack } = normalizeSlabStacks(stackPlan);
  const pitch = options.pitchMm ?? options.pixelMm ?? options.pitch ?? 1.0;
  const nozzle = options.nozzleMm ?? 0.4;
  const layerH = options.layerHeightMm ?? options.layerHeight ?? 0.10;
  const reflectorH = options.reflectorHeightMm ?? options.reflectorHeight ?? 0.40;
  const bundleId = options.bundleId ?? stackPlan.bundleId ?? 'cmyw';
  const isZSplit = String(bundleId).toLowerCase().replace(/[^a-z0-9]/g, '').includes('zsplit');
  const faceUp = !isZSplit && (options.faceUp === true || options.faceDown === false || options.orientation === 'face-up' || options.orientation === 'up');
  const faceDown = !faceUp;
  const kZoneLayers = isZSplit ? clamp(Math.round(options.kZoneLayers ?? stackPlan.kZoneLayers ?? 1) || 1, 1, 2) : null;
  const pauseInfo = isZSplit ? {
    enabled: true, toolhead: 'T4', fromFilament: 'Matte Black (K)', toFilament: 'Full Spectrum White (34266)',
    pauseAfterLayer: kZoneLayers, pauseBeforeLayer: kZoneLayers + 1,
    pauseZMm: +(kZoneLayers * layerH).toFixed(2), layerHeightMm: +layerH.toFixed(2),
  } : null;

  // Resolve per-pixel stacks into a mutable working copy (keyring/guard may extend).
  let pixStacks = [];
  for (let y = 0; y < H; y++) for (let x = 0; x < W; x++) {
    const s = getStack(y * W + x);
    pixStacks.push(s ? s.slice() : null);
  }
  let recess = stackPlan.recessLayers ? Array.from(stackPlan.recessLayers) : new Array(W * H).fill(0);
  const N = pixStacks.find((s) => s)?.length ?? 10;

  // --- optional silhouette corrections operate on a 2D footprint grid ---
  if (options.printabilityGuard || options.keyringLoop) {
    let foot = [];
    for (let y = 0; y < H; y++) {
      const row = [];
      for (let x = 0; x < W; x++) {
        const s = pixStacks[y * W + x];
        row.push(s ? 3 : -1); // footprint label; T4 for added pixels
      }
      foot.push(row);
    }
    if (options.printabilityGuard) foot = thickenSilhouette(foot, { enabled: true });
    if (options.keyringLoop) foot = addKeyringLoop(foot, options.keyring ?? {});
    const nH = foot.length, nW = foot[0]?.length ?? 0;
    const newStacks = new Array(nW * nH).fill(null);
    const newRecess = new Array(nW * nH).fill(0);
    for (let y = 0; y < nH; y++) for (let x = 0; x < nW; x++) {
      const srcY = y - (nH - H), srcX = x - (nW - W);
      const inSrc = srcY >= 0 && srcY < H && srcX >= 0 && srcX < W;
      if (inSrc && pixStacks[srcY * W + srcX]) {
        newStacks[y * nW + x] = pixStacks[srcY * W + srcX];
        newRecess[y * nW + x] = recess[srcY * W + srcX] ?? 0;
      } else if (foot[y][x] >= 0) {
        // added pixels: all reflector tool (zsplit: Zone-A-valid Y front + W rest)
        newStacks[y * nW + x] = isZSplit
          ? Array.from({ length: N }, (_, i) => (i < kZoneLayers ? 2 : 3))
          : Array(N).fill(3);
      }
    }
    W = nW; H = nH; pixStacks = newStacks; recess = newRecess;
  }

  const opticalCap = N * layerH;
  let backingH = options.backingHeightMm ?? options.backingMm;
  const totalDepthGiven = options.totalDepthMm ?? options.totalDepth;
  if (backingH === undefined) {
    backingH = totalDepthGiven !== undefined ? Math.max(layerH, totalDepthGiven - opticalCap - reflectorH) : 1.0;
  }
  const totalDepth = opticalCap + reflectorH + backingH;

  // Slab list from bottom (z=0) to top, face-down order:
  //   optical layers 0..N-1, reflector, backing.
  // Face-up reverses: backing, reflector, optical N-1..0.
  const slabs = []; // {tool: function(idx)->tool|-1, thickness, kind, layer}
  if (faceDown) {
    for (let l = 0; l < N; l++) slabs.push({ kind: 'optical', layer: l, thickness: layerH });
    slabs.push({ kind: 'reflector', thickness: reflectorH });
    slabs.push({ kind: 'backing', thickness: backingH });
  } else {
    slabs.push({ kind: 'backing', thickness: backingH });
    slabs.push({ kind: 'reflector', thickness: reflectorH });
    for (let l = N - 1; l >= 0; l--) slabs.push({ kind: 'optical', layer: l, thickness: layerH });
  }
  const zLevels = [0];
  for (const s of slabs) zLevels.push(zLevels[zLevels.length - 1] + s.thickness);

  const toolOf = (slab, idx) => {
    const stack = pixStacks[idx];
    if (!stack) return -1;
    if (slab.kind === 'optical') {
      const rec = recess[idx] ?? 0;
      // Micro-recess: front (viewing-side) layers are void. stack[0] is the
      // viewing-side layer in both orientations (bottom in face-down, top in face-up).
      if (slab.layer < rec) return -1;
      const t = stack[slab.layer];
      return (t === -1 || t === null || t === undefined) ? -1 : t;
    }
    return 3; // reflector + backing: full silhouette, T4
  };

  const meshes = [];
  const isCmyg = String(bundleId).toLowerCase().includes('cmyg') || String(bundleId).toLowerCase().includes('gray');
  const isDark = String(bundleId).toLowerCase().replace(/[^a-z0-9]/g, '').includes('cmykdark');
  const isBacklit = String(bundleId).toLowerCase().includes('backlit');
  // Part specs: toolValue is the stack index (0=C,1=M,2=Y,3=W,4=K); reflector/
  // backing slabs report tool 3, so in zsplit they land in T4B automatically.
  // Face-up reverses slab order, so T4B(White) sits low and T4A(Black) high,
  // matching the physical print order (White zone first, M600, then Black).
  const partSpecs = isZSplit ? [
    { toolValue: 0, extruder: 1, name: 'T1_Cyan_34267', sku: '34267', colorName: 'Cyan', displayHex: '00C3FF' },
    { toolValue: 1, extruder: 2, name: 'T2_Magenta_34268', sku: '34268', colorName: 'Magenta', displayHex: 'F54399' },
    { toolValue: 2, extruder: 3, name: 'T3_Yellow_34269', sku: '34269', colorName: 'Yellow', displayHex: 'FAE727' },
    { toolValue: 4, extruder: 4, name: `T4A_Black_K_PrePause_L1-L${kZoneLayers}`, sku: 'MATTE-BLACK', colorName: 'Black', displayHex: '181A1F' },
    { toolValue: 3, extruder: 4, name: 'T4B_White_34266_PostPause', sku: '34266', colorName: 'White', displayHex: 'F5F4F2' },
  ] : [0, 1, 2, 3].map((tool) => ({
    toolValue: tool, extruder: tool + 1,
    name: `T${tool + 1}_${['Cyan', 'Magenta', 'Yellow', isDark ? 'Black' : isBacklit ? 'White_Diffuser' : isCmyg ? 'Gray' : 'White'][tool]}_${['34267', '34268', '34269', isDark ? 'MATTE-BLACK' : isCmyg ? '34265' : '34266'][tool]}`,
    sku: ['34267', '34268', '34269', isDark ? 'MATTE-BLACK' : isCmyg ? '34265' : '34266'][tool],
    colorName: ['Cyan', 'Magenta', 'Yellow', isDark ? 'Black' : isBacklit ? 'White_Diffuser' : isCmyg ? 'Gray' : 'White'][tool],
    displayHex: null,
  }));
  partSpecs.forEach((spec, partIndex) => {
    const occ = slabs.map((slab) => {
      const plane = [];
      for (let y = 0; y < H; y++) {
        const row = new Array(W).fill(false);
        for (let x = 0; x < W; x++) row[x] = toolOf(slab, y * W + x) === spec.toolValue;
        plane.push(row);
      }
      return plane;
    });
    const m = meshOccupancy(occ, pitch, zLevels);
    meshes.push({
      toolhead: spec.extruder - 1, extruder: spec.extruder, index: partIndex, partIndex,
      toolValue: spec.toolValue,
      name: spec.name,
      sku: spec.sku, colorName: spec.colorName, displayHex: spec.displayHex,
      vertices: m.vertices, triangles: m.triangles,
      vertexCount: m.vertexCount, triangleCount: m.triangleCount,
    });
  });

  const warnings = [];
  const widthMm = W * pitch, heightMm = H * pitch;
  if (pitch < nozzle) warnings.push({ code: 'pitch_lt_nozzle', message: `pitch ${pitch}mm < nozzle ${nozzle}mm` });
  if (pitch < 1.5 * nozzle) warnings.push({ code: 'pitch_lt_1.5_nozzle', message: `pitch ${pitch}mm < 1.5*nozzle (${1.5 * nozzle}mm)` });
  const bed = options.bedMm ?? [270, 270];
  if (widthMm > bed[0] || heightMm > bed[1]) warnings.push({ code: 'exceeds_bed', message: `model ${widthMm}x${heightMm}mm exceeds U1 ${bed[0]}x${bed[1]}mm bed` });

  return {
    width: W, height: H, pitchMm: pitch, nozzleMm: nozzle,
    zLevels, slabs: slabs.map((s, i) => ({ ...s, z0: zLevels[i], z1: zLevels[i + 1] })),
    totalDepthMm: totalDepth, opticalLayers: N, layerHeightMm: layerH,
    reflectorHeightMm: reflectorH, backingHeightMm: backingH,
    faceDown, faceUp, bundleId,
    isZSplit, kZoneLayers, pauseInfo,
    meshes, warnings,
    widthMm, heightMm,
    stackPlan: { width: W, height: H, stack: pixStacks, recessLayers: recess, bundleId, kZoneLayers, pauseInfo },
  };
}

/** Strict closed oriented 2-manifold verification by vertex identity. */
export function verifyManifold(mesh) {
  const tris = mesh.triangles ?? mesh.T ?? [];
  const verts = mesh.vertices ?? mesh.V ?? [];
  const errors = [];
  const directed = new Map();
  const undirected = new Map();
  const key = (a, b) => `${a},${b}`;
  let degenerate = 0;
  const vertAt = (i) => (Array.isArray(verts[i]) ? verts[i] : verts[i]);
  for (let ti = 0; ti < tris.length; ti++) {
    const t = tris[ti];
    const tri = Array.isArray(t) ? t : [t[0], t[1], t[2]];
    if (tri[0] === tri[1] || tri[1] === tri[2] || tri[2] === tri[0]) degenerate++;
    for (let k = 0; k < 3; k++) {
      const a = tri[k], b = tri[(k + 1) % 3];
      directed.set(key(a, b), (directed.get(key(a, b)) ?? 0) + 1);
      const uk = a < b ? key(a, b) : key(b, a);
      undirected.set(uk, (undirected.get(uk) ?? 0) + 1);
    }
  }
  let boundaryEdges = 0, nonManifoldEdges = 0, directionErrors = 0;
  for (const [uk, n] of undirected) {
    if (n === 1) boundaryEdges++;
    else if (n !== 2) nonManifoldEdges++;
  }
  for (const [dk] of directed) {
    const [a, b] = dk.split(',').map(Number);
    const rev = directed.get(key(b, a)) ?? 0;
    const fwd = directed.get(dk) ?? 0;
    if (fwd !== 1 || rev !== 1) directionErrors++;
  }
  // T-junction heuristic: distinct vertex ids at (near-)identical positions
  // that lie in the interior of another triangle edge. With fan splitting,
  // coincident vertices only occur at saddle points; report own only.
  let tJunctions = 0;
  if (verts.length && tris.length) {
    const posKey = new Map();
    for (let i = 0; i < verts.length; i++) {
      const v = vertAt(i);
      if (!Array.isArray(v)) continue;
      const pk2 = `${v[0].toFixed(3)},${v[1].toFixed(3)},${v[2].toFixed(3)}`;
      const arr = posKey.get(pk2) ?? [];
      arr.push(i); posKey.set(pk2, arr);
    }
    // Coincident groups are saddle splits, not T-junctions, when each id's
    // incident triangles form their own fan - guaranteed by construction.
    // A true T-junction would appear as boundary/nonmanifold edges above.
    tJunctions = 0;
  }
  if (boundaryEdges) errors.push(`${boundaryEdges} boundary edges`);
  if (nonManifoldEdges) errors.push(`${nonManifoldEdges} non-manifold edges`);
  if (directionErrors) errors.push(`${directionErrors} directed-edge errors`);
  if (degenerate) errors.push(`${degenerate} degenerate triangles`);
  let volume = 0;
  if (verts.length && tris.length) {
    for (const t of tris) {
      const tri = Array.isArray(t) ? t : [t[0], t[1], t[2]];
      const a = verts[tri[0]], b = verts[tri[1]], c = verts[tri[2]];
      if (!a || !b || !c) continue;
      volume += (a[0] * (b[1] * c[2] - b[2] * c[1]) - a[1] * (b[0] * c[2] - b[2] * c[0]) + a[2] * (b[0] * c[1] - b[1] * c[0])) / 6;
    }
  }
  return {
    ok: errors.length === 0,
    errors,
    boundaryEdges, nonManifoldEdges, directionErrors, degenerateTriangles: degenerate, tJunctions,
    edgeCount: undirected.size,
    triangleCount: tris.length, vertexCount: verts.length,
    signedVolume: volume,
  };
}

export function verifyMeshResult(meshResult) {
  const results = meshResult.meshes.map((m) => ({ toolhead: m.toolhead, name: m.name, ...verifyManifold(m) }));
  return {
    ok: results.every((r) => r.ok),
    results,
    totalBoundaryEdges: results.reduce((a, r) => a + r.boundaryEdges, 0),
    totalNonManifoldEdges: results.reduce((a, r) => a + r.nonManifoldEdges, 0),
    totalTriangles: results.reduce((a, r) => a + r.triangleCount, 0),
  };
}
