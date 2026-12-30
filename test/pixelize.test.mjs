import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { MASTER_PALETTE_128, detectNeedsPixelize, pixelizeArtwork } from "../src/pixelize.js";
import { RAW_ARTWORK_SAMPLE } from "../src/raw_sample.js";

const lum = (d, o) => 0.2126 * d[o] + 0.7152 * d[o + 1] + 0.0722 * d[o + 2];

function gradientArtwork(w = 256, h = 384) {
  const rgba = new Uint8ClampedArray(w * h * 4);
  for (let y = 0; y < h; y++) for (let x = 0; x < w; x++) {
    const o = (y * w + x) * 4;
    // white background + central ellipse (500+ color gradient)
    const dx = (x - w / 2) / (w * 0.32), dy = (y - h / 2) / (h * 0.38);
    if (dx * dx + dy * dy <= 1) {
      rgba[o] = (x * 255) / w; rgba[o + 1] = (y * 255) / h; rgba[o + 2] = ((x + y) * 255) / (w + h);
    } else { rgba[o] = rgba[o + 1] = rgba[o + 2] = 252; }
    rgba[o + 3] = 255;
  }
  return rgba;
}

test("1. MASTER_PALETTE_128 length 128, unique valid hex", () => {
  assert.equal(MASTER_PALETTE_128.length, 128);
  assert.equal(new Set(MASTER_PALETTE_128).size, 128);
  for (const c of MASTER_PALETTE_128) assert.match(c, /^#[0-9A-F]{6}$/);
});

test("2. high-res artwork: detected true, semi-transparent 0, <=44 colors, master palette, dark sel-out", () => {
  const rgba = gradientArtwork();
  const det = detectNeedsPixelize(rgba, 256, 384);
  assert.equal(det.needsPixelize, true);
  const t0 = performance.now();
  const out = pixelizeArtwork(rgba, 256, 384, { bgMode: "auto", targetHeight: 128, paletteMode: "master128", maxColors: 44, selOut: true });
  const elapsed = performance.now() - t0;
  console.log(`[pixelize] master elapsedMs=${out.elapsedMs.toFixed(1)} measured=${elapsed.toFixed(1)} size=${out.width}x${out.height} colors=${out.uniqueColors}`);
  assert.equal(out.semiTransparentPixels, 0);
  assert.ok(out.uniqueColors <= 44, `uniqueColors=${out.uniqueColors}`);
  assert.ok(out.opaquePixels > 0);
  const pal = new Set(MASTER_PALETTE_128);
  for (const c of out.paletteUsed) assert.ok(pal.has(c), `not in master: ${c}`);
  // sel-out: transparent border pixels are darker on average than inner pixels
  const { rgba: d, width: w, height: h } = out;
  let borderSum = 0, borderN = 0, innerSum = 0, innerN = 0;
  for (let y = 0; y < h; y++) for (let x = 0; x < w; x++) {
    const o = (y * w + x) * 4;
    if (d[o + 3] !== 255) continue;
    const border = [[x - 1, y], [x + 1, y], [x, y - 1], [x, y + 1]].some(([nx, ny]) => nx < 0 || ny < 0 || nx >= w || ny >= h || d[(ny * w + nx) * 4 + 3] === 0);
    if (border) { borderSum += lum(d, o); borderN++; } else { innerSum += lum(d, o); innerN++; }
  }
  assert.ok(borderN > 0 && innerN > 0);
  assert.ok(borderSum / borderN < innerSum / innerN, `border=${borderSum / borderN} inner=${innerSum / innerN}`);
});

test("2b. fitCanvas128x192 preset", () => {
  const out = pixelizeArtwork(gradientArtwork(), 256, 384, { fitCanvas128x192: true });
  assert.equal(out.width, 128); assert.equal(out.height, 192);
  assert.equal(out.semiTransparentPixels, 0);
  assert.ok(out.uniqueColors <= 44);
});

test("3a. adaptive mode logo", () => {
  const w = 200, h = 200, rgba = new Uint8ClampedArray(w * h * 4);
  for (let y = 0; y < h; y++) for (let x = 0; x < w; x++) {
    const o = (y * w + x) * 4;
    const dx = x - 100, dy = y - 100, r = Math.hypot(dx, dy);
    if (r < 20) { rgba[o] = 230; rgba[o + 1] = 160; rgba[o + 2] = 200; }
    else if (r < 45) { rgba[o] = 240; rgba[o + 1] = 200; rgba[o + 2] = 220; }
    else if (r < 80) { rgba[o] = 220; rgba[o + 1] = 40; rgba[o + 2] = 40; }
    else { rgba[o] = 255; rgba[o + 1] = 255; rgba[o + 2] = 255; }
    rgba[o + 3] = 255;
  }
  const out = pixelizeArtwork(rgba, w, h, { paletteMode: "adaptive", maxColors: 32, targetHeight: 96 });
  assert.equal(out.semiTransparentPixels, 0);
  assert.ok(out.uniqueColors <= 32, `uniqueColors=${out.uniqueColors}`);
  assert.ok(out.paletteUsed.length >= 2);
});

test("3b. magenta background removal", () => {
  const w = 200, h = 200, rgba = new Uint8ClampedArray(w * h * 4);
  for (let y = 0; y < h; y++) for (let x = 0; x < w; x++) {
    const o = (y * w + x) * 4;
    const dx = x - 100, dy = y - 100;
    if (dx * dx + dy * dy <= 60 * 60) { rgba[o] = 90; rgba[o + 1] = 160; rgba[o + 2] = 220; }
    else { rgba[o] = 255; rgba[o + 1] = 0; rgba[o + 2] = 255; }
    rgba[o + 3] = 255;
  }
  const out = pixelizeArtwork(rgba, w, h, { bgMode: "magenta", paletteMode: "adaptive", targetHeight: 96 });
  assert.equal(out.semiTransparentPixels, 0);
  assert.ok(out.opaquePixels > 0);
  // corners must be transparent (tight crop: no magenta residue at output edges)
  for (const c of out.paletteUsed) {
    const r = parseInt(c.slice(1, 3), 16), g = parseInt(c.slice(3, 5), 16), b = parseInt(c.slice(5, 7), 16);
    assert.ok(!(r > 200 && g < 80 && b > 200), `magenta residue ${c}`);
  }
});

test("4. already-dotted sprite is false", () => {
  const w = 64, h = 96, rgba = new Uint8ClampedArray(w * h * 4);
  const cols = [[200, 50, 50], [50, 200, 50], [50, 50, 200], [240, 220, 100]];
  for (let i = 0; i < w * h; i++) {
    const o = i * 4, c = cols[i % 4];
    rgba[o] = c[0]; rgba[o + 1] = c[1]; rgba[o + 2] = c[2]; rgba[o + 3] = 255;
  }
  const det = detectNeedsPixelize(rgba, w, h);
  assert.equal(det.needsPixelize, false);
  assert.ok(det.uniqueColors <= 64);
  assert.ok(det.semiTransparentRatio < 0.02);
});

test("5. raw_sample import validity and size < 120KB", () => {
  assert.equal(RAW_ARTWORK_SAMPLE.id, "fire_unique_raw");
  assert.equal(RAW_ARTWORK_SAMPLE.width, 384);
  assert.equal(RAW_ARTWORK_SAMPLE.height, 576);
  assert.match(RAW_ARTWORK_SAMPLE.dataUrl, /^data:image\/(png|jpeg);base64,/);
  const buf = Buffer.from(RAW_ARTWORK_SAMPLE.dataUrl.split(",")[1], "base64");
  assert.ok(buf.length < 120 * 1024, `decoded=${buf.length}`);
  assert.ok(buf.length >= 1000);
  const fileBytes = readFileSync(new URL("../src/raw_sample.js", import.meta.url)).length;
  assert.ok(fileBytes < 120 * 1024, `file=${fileBytes}`);
  console.log(`[raw_sample] decodedBytes=${buf.length} fileBytes=${fileBytes}`);
});
