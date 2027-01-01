// PixelForge v2 - Snapmaker U1 native .3mf exporter + binary STL.
// Pure ES module; ZIP uses CompressionStream('deflate-raw') when available.

const FILAMENT_PRESET_04 = 'Snapmaker PLA Full Spectrum @U1 0.4 nozzle';
const FILAMENT_PRESET_02 = 'Snapmaker PLA Full Spectrum @U1 0.2 nozzle';
const BUNDLE_COLORS = {
  zsplit_cmykw: ['#00C3FF', '#F54399', '#FAE727', '#181A1F'],
  cmyk_dark: ['#00C3FF', '#F54399', '#FAE727', '#181A1F'],
  cmykdark: ['#00C3FF', '#F54399', '#FAE727', '#181A1F'],
  cmyw: ['#00C3FF', '#F54399', '#FAE727', '#F5F4F2'],
  backlit_cmyw: ['#00C3FF', '#F54399', '#FAE727', '#F5F4F2'],
  cmyg: ['#00C3FF', '#F54399', '#FAE727', '#9199A4'],
};

export function filamentColorsForBundle(bundleId) {
  const key = String(bundleId ?? 'cmyw').toLowerCase().replace(/[^a-z0-9]/g, '');
  if (key.includes('zsplit') || key.includes('cmykdark') || key.includes('dark')) return [...BUNDLE_COLORS.zsplit_cmykw];
  if (key.includes('backlit')) return [...BUNDLE_COLORS.backlit_cmyw];
  if (key.includes('cmyg') || key.includes('gray') || key.includes('grey')) return [...BUNDLE_COLORS.cmyg];
  return [...BUNDLE_COLORS.cmyw];
}

/** Build Metadata/project_settings.config (flat Orca settings JSON) so a
 *  standalone .3mf double-click opens preconfigured for Snapmaker U1. */
export function buildProjectSettingsConfig(meta = {}) {
  const bundleId = meta.bundleId ?? 'cmyw';
  const nozzleRaw = meta.nozzleMm ?? meta.nozzle ?? (meta.processId && String(meta.processId).includes('0.2') && !String(meta.processId).includes('0.4') ? 0.2 : 0.4);
  const is02 = Number(nozzleRaw) === 0.2;
  const colors = Array.isArray(meta.filamentColors) ? [...meta.filamentColors] : filamentColorsForBundle(bundleId);
  const filamentPreset = is02 ? FILAMENT_PRESET_02 : FILAMENT_PRESET_04;
  const pid = is02 ? 'Snapmaker U1 (0.2 nozzle)' : 'Snapmaker U1 (0.4 nozzle)';
  const cfg = {
    printer_settings_id: pid,
    print_settings_id: is02 ? '0.08mm High Quality @Snapmaker U1 (0.2 nozzle)' : '0.10mm Color Mixing @Snapmaker U1 (0.4 nozzle)',
    filament_settings_id: [filamentPreset, filamentPreset, filamentPreset, filamentPreset],
    filament_colour: colors,
    extruder_colour: [...colors],
    layer_height: is02 ? '0.08' : '0.1',
    initial_layer_print_height: is02 ? '0.08' : '0.1',
    bottom_shell_layers: '14',
    sparse_infill_density: '100%',
    enable_prime_tower: '1',
    ooze_prevention: '0',
    single_extruder_multi_material: '0',
    prime_tower_width: '30',
    bottom_color_penetration_layers: '6',
    top_color_penetration_layers: '8',
    compatible_printers: [pid],
    compatible_printers_condition: '',
    nozzle_diameter: [is02 ? '0.2' : '0.4', is02 ? '0.2' : '0.4', is02 ? '0.2' : '0.4', is02 ? '0.2' : '0.4'],
    from: 'User',
  };
  if (typeof meta.mixedFilamentDefinitions === 'string' && meta.mixedFilamentDefinitions.length) {
    cfg.mixed_filament_definitions = meta.mixedFilamentDefinitions;
  }
  return JSON.stringify(cfg);
}

const NS = 'http://schemas.microsoft.com/3dmanufacturing/core/2015/02';
const enc = new TextEncoder();
const esc = (s) => String(s).replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');

export const CRC_TABLE = (() => {
  const t = new Uint32Array(256);
  for (let n = 0; n < 256; n++) {
    let c = n;
    for (let k = 0; k < 8; k++) c = c & 1 ? 0xEDB88320 ^ (c >>> 1) : c >>> 1;
    t[n] = c >>> 0;
  }
  return t;
})();
export function crc32(bytes) {
  let c = 0xFFFFFFFF;
  for (let i = 0; i < bytes.length; i++) c = CRC_TABLE[(c ^ bytes[i]) & 0xFF] ^ (c >>> 8);
  return (c ^ 0xFFFFFFFF) >>> 0;
}

async function deflateRaw(data) {
  if (typeof CompressionStream === 'undefined') return null;
  try {
    const stream = new Blob([data]).stream().pipeThrough(new CompressionStream('deflate-raw'));
    const buf = await new Response(stream).arrayBuffer();
    return new Uint8Array(buf);
  } catch { return null; }
}

/** ZIP archive builder. entries: [{name, data:Uint8Array}] -> Promise<Uint8Array> */
export async function zipDeflate(entries) {
  const chunks = [], central = [];
  let offset = 0;
  const dosTime = 0, dosDate = ((2026 - 1980) << 9) | (1 << 5) | 1;
  for (const { name, data } of entries) {
    const nameBytes = enc.encode(name);
    const raw = data instanceof Uint8Array ? data : new Uint8Array(data);
    const compressed = await deflateRaw(raw);
    const method = compressed ? 8 : 0;
    const payload = compressed ?? raw;
    const crc = crc32(raw);

    const local = new Uint8Array(30 + nameBytes.length);
    const lv = new DataView(local.buffer);
    lv.setUint32(0, 0x04034b50, true);
    lv.setUint16(4, 20, true);
    lv.setUint16(6, 0, true); // flags
    lv.setUint16(8, method, true);
    lv.setUint16(10, dosTime, true);
    lv.setUint16(12, dosDate, true);
    lv.setUint32(14, crc, true);
    lv.setUint32(18, payload.length, true);
    lv.setUint32(22, raw.length, true);
    lv.setUint16(26, nameBytes.length, true);
    local.set(nameBytes, 30);
    chunks.push(local, payload);

    const cen = new Uint8Array(46 + nameBytes.length);
    const cv = new DataView(cen.buffer);
    cv.setUint32(0, 0x02014b50, true);
    cv.setUint16(4, 20, true);
    cv.setUint16(6, 20, true);
    cv.setUint16(8, 0, true); // flags
    cv.setUint16(10, method, true);
    cv.setUint16(12, dosTime, true);
    cv.setUint16(14, dosDate, true);
    cv.setUint32(16, crc, true);
    cv.setUint32(20, payload.length, true);
    cv.setUint32(24, raw.length, true);
    cv.setUint16(28, nameBytes.length, true);
    cv.setUint32(42, offset, true);
    cen.set(nameBytes, 46);
    central.push(cen);
    offset += local.length + payload.length;
  }
  const centralSize = central.reduce((a, c) => a + c.length, 0);
  const end = new Uint8Array(22);
  const ev = new DataView(end.buffer);
  ev.setUint32(0, 0x06054b50, true);
  ev.setUint16(8, entries.length, true);
  ev.setUint16(10, entries.length, true);
  ev.setUint32(12, centralSize, true);
  ev.setUint32(16, offset, true);
  const out = new Uint8Array(offset + centralSize + 22);
  let pos = 0;
  for (const c of [...chunks, ...central, end]) { out.set(c, pos); pos += c.length; }
  return out;
}

const TOOL_META = [
  { id: 'T1', name: 'Cyan', sku: '34267', hexCmyw: '00C3FF' },
  { id: 'T2', name: 'Magenta', sku: '34268', hexCmyw: 'F54399' },
  { id: 'T3', name: 'Yellow', sku: '34269', hexCmyw: 'FAE727' },
  { id: 'T4', name: 'White', sku: '34266', hexCmyw: 'F5F4F2', hexCmyg: '9199A4', skuCmyg: '34265', hexDark: '181A1F', skuDark: 'MATTE-BLACK', nameDark: 'Black', nameBacklit: 'White_Diffuser' },
];

function meshVertices(mesh) {
  return mesh.vertices ?? mesh.V ?? [];
}
function meshTriangles(mesh) {
  return mesh.triangles ?? mesh.T ?? [];
}

/**
 * Export a Snapmaker U1 .3mf. meshResult from buildToolheadMeshes().
 * Returns Promise<Uint8Array>.
 */
export async function exportU13mf(meshResult, meta = {}) {
  const bundleId = meta.bundleId ?? meshResult.bundleId ?? 'cmyw';
  const isGray = String(bundleId).toLowerCase().includes('cmyg') || String(bundleId).toLowerCase().includes('gray');
  const isDark = String(bundleId).toLowerCase().replace(/[^a-z0-9]/g, '').includes('cmykdark');
  const isBacklit = String(bundleId).toLowerCase().includes('backlit');
  const title = meta.title ?? meta.name ?? 'PixelForge Full Spectrum';
  const meshes = meshResult.meshes ?? [];
  const isZSplit = String(bundleId).toLowerCase().replace(/[^a-z0-9]/g, '').includes('zsplit') || meshResult.isZSplit === true || meshes.length === 5;
  const pauseInfo = meta.pauseInfo ?? meshResult.pauseInfo ?? null;
  const byTool = new Map();
  for (const m of meshes) byTool.set(m.toolhead ?? m.index, m);

  // Parts are taken from the mesh list itself (4 parts normally, 5 for
  // zsplit where T4A-Black and T4B-White share extruder 4).
  const parts = meshes.length ? meshes : TOOL_META.map((_, t) => ({ toolhead: t, extruder: t + 1 }));
  const displayOf = (part, pi) => {
    if (part.displayHex) return String(part.displayHex).replace(/^#/, '').toUpperCase().slice(0, 6);
    const t = part.toolhead ?? part.index ?? pi;
    const mm = TOOL_META[Math.min(t, 3)] ?? TOOL_META[pi];
    if (t === 3 && isDark) return mm.hexDark;
    if (t === 3 && isGray) return mm.hexCmyg;
    const ov = meta.filaments?.[t] ?? meta.filaments?.[mm.id];
    if (ov) return String(ov).replace(/^#/, '').toUpperCase().slice(0, 6);
    return mm.hexCmyw;
  };
  const nameOf = (part, pi) => {
    if (part.name) return part.name;
    const t = part.toolhead ?? part.index ?? pi;
    const mm = TOOL_META[Math.min(t, 3)] ?? TOOL_META[pi];
    const sku = t === 3 && isDark ? mm.skuDark : t === 3 && isGray ? mm.skuCmyg : mm.sku;
    const nm = t === 3 && isDark ? mm.nameDark : t === 3 && isBacklit ? mm.nameBacklit : t === 3 && isGray ? 'Gray' : mm.name;
    return `${mm.id}_${nm}_${sku}`;
  };
  const extruderOf = (part, pi) => part.extruder ?? ((part.toolhead ?? part.index ?? pi) + 1);

  const baseXml = parts.map((part, pi) =>
    `<base name="${esc(nameOf(part, pi))}" displaycolor="${displayOf(part, pi)}FF"/>`).join('');

  let objectsXml = '';
  parts.forEach((part, pi) => {
    const verts = meshVertices(part), tris = meshTriangles(part);
    const vx = verts.map((v) => `<vertex x="${v[0].toFixed(3)}" y="${v[1].toFixed(3)}" z="${v[2].toFixed(3)}"/>`).join('');
    const tx = tris.map((tri) => `<triangle v1="${tri[0]}" v2="${tri[1]}" v3="${tri[2]}"/>`).join('');
    objectsXml += `<object id="${pi + 1}" type="model" name="${esc(nameOf(part, pi))}" pid="1" pindex="${pi}"><mesh><vertices>${vx}</vertices><triangles>${tx}</triangles></mesh></object>`;
  });
  const bedMm = Array.isArray(meta.bedMm) ? meta.bedMm : (Array.isArray(meshResult.bedMm) ? meshResult.bedMm : [270, 270]);
  const bedCx = Number(bedMm[0]) / 2 || 135;
  const bedCy = Number(bedMm[1]) / 2 || 135;
  const fmtBed = (v) => (Number.isInteger(v) ? String(v) : String(+v.toFixed(3)));
  let minX = Infinity, maxX = -Infinity, minY = Infinity, maxY = -Infinity;
  for (const part of parts) for (const v of meshVertices(part)) {
    if (v[0] < minX) minX = v[0]; if (v[0] > maxX) maxX = v[0];
    if (v[1] < minY) minY = v[1]; if (v[1] > maxY) maxY = v[1];
  }
  const cx = Number.isFinite(minX) ? (minX + maxX) / 2 : 0;
  const cy = Number.isFinite(minY) ? (minY + maxY) / 2 : 0;
  const itemTransform = `1 0 0 0 1 0 0 0 1 ${fmtBed(bedCx - cx)} ${fmtBed(bedCy - cy)} 0`;
  const comps = parts.map((_, pi) => `<component objectid="${pi + 1}"/>`).join('');
  const pauseMetaModel = pauseInfo ? `<metadata name="pauseInfo">${esc(JSON.stringify(pauseInfo))}</metadata>` : '';
  const model3d = `<?xml version="1.0" encoding="UTF-8"?>`
    + `<model unit="millimeter" xml:lang="en-US" xmlns="${NS}">`
    + `<metadata name="Application">PixelForge (Snapmaker U1 Full Spectrum)</metadata>`
    + pauseMetaModel
    + `<metadata name="Title">${esc(title)}</metadata>`
    + `<resources><basematerials id="1">${baseXml}</basematerials>${objectsXml}`
    + `<object id="${parts.length + 1}" type="model" name="${esc(title)}"><components>${comps}</components></object>`
    + `</resources><build><item objectid="${parts.length + 1}" printable="1" transform="${itemTransform}"/></build></model>`;

  const partsXml = `<?xml version="1.0" encoding="UTF-8"?><model unit="millimeter" xmlns="${NS}">`
    + `<resources>${objectsXml}</resources><build/></model>`;

  const partEntries = parts.map((part, pi) =>
    `<part id="${pi + 1}" subtype="normal_part"><metadata key="name" value="${esc(nameOf(part, pi))}"/>`
    + `<metadata key="extruder" value="${esc(String(extruderOf(part, pi)))}"/></part>`).join('');
  const pauseMetaCfg = pauseInfo ? `<metadata key="pauseInfo" value="${esc(JSON.stringify(pauseInfo))}"/>` : '';
  const config = `<?xml version="1.0" encoding="UTF-8"?><config><object id="${parts.length + 1}">`
    + `<metadata key="name" value="${esc(title)}"/>${pauseMetaCfg}${partEntries}</object></config>`;

  const pauseEnabled = !!(pauseInfo && pauseInfo.enabled);
  // Orca inserts custom_gcode_per_layer BEFORE the layer whose top_z matches,
  // so top_z must be pauseBeforeLayer * layerHeight (k=1 -> 0.20, i.e. right
  // before Layer 2), NOT pauseZMm (k*layerHeight, before Layer 1). pauseZMm
  // remains the physical pause-plane Z used by the 3D viewer.
  const pauseLayerH = pauseEnabled ? Number(pauseInfo.layerHeightMm ?? 0.10) : null;
  const pauseBeforeLayer = pauseEnabled ? Number(pauseInfo.pauseBeforeLayer ?? ((pauseInfo.pauseAfterLayer ?? 1) + 1)) : null;
  const pauseTopZ = pauseEnabled ? +(pauseBeforeLayer * pauseLayerH).toFixed(2) : null;
  const pauseTopZStr = pauseEnabled ? pauseTopZ.toFixed(2) : null;
  const customGcodeXml = pauseEnabled
    ? `<?xml version="1.0" encoding="utf-8"?>\n<custom_gcodes_per_layer><plate><plate_info id="1"/><layer top_z="${pauseTopZStr}" type="1" extruder="0" color="" extra="M600 - At M600 pause: swap T4 Black -&gt; White and purge until clean white flows before resuming" gcode="M600"/></plate></custom_gcodes_per_layer>`
    : null;
  const contentTypes = `<?xml version="1.0" encoding="UTF-8"?>`
    + `<Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types">`
    + `<Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/>`
    + `<Default Extension="model" ContentType="application/vnd.ms-package.3dmanufacturing-3dmodel+xml"/>`
    + `<Default Extension="config" ContentType="application/xml"/>`
    + (pauseEnabled ? `<Default Extension="xml" ContentType="application/xml"/>` : ``)
    + `</Types>`;
  const rels = `<?xml version="1.0" encoding="UTF-8"?>`
    + `<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">`
    + `<Relationship Target="/3D/3dmodel.model" Id="rel0" Type="http://schemas.microsoft.com/3dmanufacturing/2013/01/3dmodel"/></Relationships>`;
  const partsRels = `<?xml version="1.0" encoding="UTF-8"?>`
    + `<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">`
    + `<Relationship Target="/3D/Objects/parts.model" Id="rel0" Type="http://schemas.microsoft.com/3dmanufacturing/2013/01/3dmodel"/></Relationships>`;

  const files = [
    { name: '[Content_Types].xml', data: enc.encode(contentTypes) },
    { name: '_rels/.rels', data: enc.encode(rels) },
    { name: '3D/_rels/3dmodel.model.rels', data: enc.encode(partsRels) },
    { name: '3D/3dmodel.model', data: enc.encode(model3d) },
    { name: '3D/Objects/parts.model', data: enc.encode(partsXml) },
    { name: 'Metadata/model_settings.config', data: enc.encode(config) },
    { name: 'Metadata/project_settings.config', data: enc.encode(buildProjectSettingsConfig({ ...meta, bundleId, nozzleMm: meta.nozzleMm ?? meshResult.nozzleMm })) },
    ...(customGcodeXml ? [{ name: 'Metadata/custom_gcode_per_layer.xml', data: enc.encode(customGcodeXml) }] : []),
  ];
  return zipDeflate(files);
}
export const exportU1_3mf = exportU13mf;

/** Binary STL with computed outward unit normals. Accepts one mesh or a meshResult. */
export function exportBinarySTL(mesh, headerText = 'PixelForge (Snapmaker U1 Full Spectrum)') {
  let meshes;
  if (Array.isArray(mesh?.meshes)) meshes = mesh.meshes;
  else meshes = [mesh];
  const trisAll = [];
  for (const m of meshes) {
    const V = meshVertices(m), T = meshTriangles(m);
    for (const tri of T) {
      const a = V[tri[0]], b = V[tri[1]], c = V[tri[2]];
      if (!a || !b || !c) continue;
      const ux = b[0] - a[0], uy = b[1] - a[1], uz = b[2] - a[2];
      const vx = c[0] - a[0], vy = c[1] - a[1], vz = c[2] - a[2];
      let nx = uy * vz - uz * vy, ny = uz * vx - ux * vz, nz = ux * vy - uy * vx;
      const len = Math.hypot(nx, ny, nz);
      if (len > 0) { nx /= len; ny /= len; nz /= len; } else { nx = ny = nz = 0; }
      trisAll.push({ n: [nx, ny, nz], a, b, c });
    }
  }
  const out = new Uint8Array(84 + trisAll.length * 50);
  const dv = new DataView(out.buffer);
  const header = enc.encode(String(headerText).slice(0, 80));
  out.set(header, 0);
  dv.setUint32(80, trisAll.length, true);
  trisAll.forEach((t, i) => {
    const off = 84 + i * 50;
    [...t.n, ...t.a, ...t.b, ...t.c].forEach((v, k) => dv.setFloat32(off + k * 4, v, true));
    dv.setUint16(off + 48, 0, true);
  });
  return out;
}
export const exportStl = exportBinarySTL;
