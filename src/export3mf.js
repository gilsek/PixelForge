// PixelForge v2 - Snapmaker U1 native .3mf exporter + binary STL.
// Pure ES module; ZIP uses CompressionStream('deflate-raw') when available.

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
    objectsXml += `<object id="${pi + 2}" type="model" name="${esc(nameOf(part, pi))}" pid="1" pindex="${pi}"><mesh><vertices>${vx}</vertices><triangles>${tx}</triangles></mesh></object>`;
  });
  const comps = parts.map((_, pi) => `<component objectid="${pi + 2}"/>`).join('');
  const pauseMetaModel = pauseInfo ? `<metadata name="pauseInfo">${esc(JSON.stringify(pauseInfo))}</metadata>` : '';
  const model3d = `<?xml version="1.0" encoding="UTF-8"?>`
    + `<model unit="millimeter" xml:lang="en-US" xmlns="${NS}">`
    + `<metadata name="Application">PixelForge (Snapmaker U1 Full Spectrum)</metadata>`
    + pauseMetaModel
    + `<metadata name="Title">${esc(title)}</metadata>`
    + `<resources><basematerials id="1">${baseXml}</basematerials>${objectsXml}`
    + `<object id="1" type="model" name="${esc(title)}"><components>${comps}</components></object>`
    + `</resources><build><item objectid="1" printable="1"/></build></model>`;

  const partsXml = `<?xml version="1.0" encoding="UTF-8"?><model unit="millimeter" xmlns="${NS}">`
    + `<resources>${objectsXml}</resources><build/></model>`;

  const partEntries = parts.map((part, pi) =>
    `<part id="${pi + 2}" subtype="normal_part"><metadata key="name" value="${esc(nameOf(part, pi))}"/>`
    + `<metadata key="extruder" value="${esc(String(extruderOf(part, pi)))}"/></part>`).join('');
  const pauseMetaCfg = pauseInfo ? `<metadata key="pauseInfo" value="${esc(JSON.stringify(pauseInfo))}"/>` : '';
  const config = `<?xml version="1.0" encoding="UTF-8"?><config><object id="1">`
    + `<metadata key="name" value="${esc(title)}"/>${pauseMetaCfg}${partEntries}</object></config>`;

  const contentTypes = `<?xml version="1.0" encoding="UTF-8"?>`
    + `<Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types">`
    + `<Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/>`
    + `<Default Extension="model" ContentType="application/vnd.ms-package.3dmanufacturing-3dmodel+xml"/>`
    + `<Default Extension="config" ContentType="application/xml"/></Types>`;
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
