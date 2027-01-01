# PixelForge

**Flat pixel art in, a print-ready Snapmaker U1 Full Spectrum 3MF out — compiled entirely in your browser.**

Live demo: <https://gilsek.github.io/PixelForge/>

PixelForge is a client-side Sprite-to-3MF compiler for the Snapmaker U1. Drop in a pixel-art
sprite (or a high-resolution illustration, which it dot-pixelizes first), and it solves the
artwork into a physical multilayer Kubelka-Munk optical stack printed with the U1's four
SnapSwap toolheads, then meshes and exports a manifold-verified Snapmaker Orca 3MF. Default v2.2 flagship is **Stock U1 Z-Split 5-Color CMYKW (1x M600, No LED, 0 USD hardware mod)**: layer L1 prints Matte Black K on T4, a single M600 pause before Layer 2 (Z 0.20mm, after L1 0.10mm) swaps ONLY T4 to Official Full Spectrum White (34266) for L2-L24. Default v2.1
is **10 optical layers (1.00mm) + 0.40mm reflector + 1.00mm backing = 2.40mm total (24 layers @
0.10mm)**. No artwork
ever leaves the browser; there is no build step and no runtime dependency — plain HTML, CSS and
ES modules.

License: MIT.

## Native Snapmaker Orca Color Mixing (.3mf)

The studio also exports a **Native ColorMix `.3mf`** for Snapmaker Orca 2.4.3: each unique pixel color is
mapped to a four-spool recipe (10% integer weights over Cyan / Magenta / Yellow / White-or-Gray-or-Black),
single-spool colors stay on physical extruders 1–4, and mixed recipes become virtual filaments registered
as extruder IDs `5+` in `mixed_filament_definitions` (capped at 56 virtual recipes, 4 + 56 = 60). Snapmaker
Orca opens the file with the mixed colors and Color Mixing panel already active — no M600 pause XML is
emitted, so all four physical spools blend automatically. Pick **Flat (Face-Down)** or **Upright
(Layer-Edge)** orientation before export; every part is strict 2-manifold verified and bed-centered.

## Why flat pixel art needs PixelForge on the Snapmaker U1

Multi-material printers have a flat-surface blind spot. The natural way to print colors on a
*vertical* wall is to switch filaments inside the XY plane, but on a flat, face-up sprite the
optimizer's instinct is to print colors as solid through-thickness regions — each color becomes a
tower of its own filament. That wastes material, floods the part with tool changes, and (worse)
locks you into exactly four colors.

The Snapmaker U1's Inkjet-like Full Spectrum workflow changes the physics: instead of printing a
color *beside* itself, you print four optically translucent filaments (Cyan / Magenta / Yellow /
White-or-Gray) in thin stacked layers over a white reflector. Light passes down through the stack,
bounces off the reflector, and passes back up — so the perceived color is the Kubelka-Munk
absorption/scattering mix of the whole stack. With 10 optical layers × 4 toolheads you get up to
4<sup>10</sup> stack combinations (pruned to a canonical palette) from four filaments, all within a 1.00 mm optical cap.

PixelForge makes that workflow usable for flat pixel art:

- **Pixel-exact dot pipeline (optional).** Native sprites are preserved 1:1. High-resolution
  artwork is auto-detected and run through a SwordForge-style dot pipeline (corner-BFS background
  removal, nearest-color quantization to the 128-color SwordForge Master palette or an adaptive
  Lab palette, optional 1px sel-out, optional fit to the 128×192 sword canvas) before solving.
- **Optical solving, not color lookup.** Every pixel is matched against the full 4<sup>N</sup>
  palette predicted by Kubelka-Munk layer compositing, using CIEDE2000 (ΔE<sub>00</sub>) as the
  error metric. Dark outlines are kept solid (no dithering), and an optional micro-recess
  shadow groove can be solved into the stack for extra line definition.
- **Official filament data.** Predictions use the real Snapmaker Orca
  `filaments_colours.json` values for the Full Spectrum SKUs:

  | Toolhead | Filament | SKU | Theoretical TD (mm) |
  |---|---|---|---|
  | T1 | Cyan | 34267 | 5.5 |
  | T2 | Magenta | 34268 | 5.5 |
  | T3 | Yellow | 34269 | 9.5 |
  | T4 | White (CMYW bundle) | 34266 | 6.5 |
  | T4 | Gray (CMYG bundle) | 34265 | 8.8 |

  The flagship is **U1 Z-Split 5-Color CMYKW (1x M600, No LED)** - five physical colors (T1 C, T2 M, T3 Y, T4A K, M600, T4B W) on the stock 4-extruder U1, no LED and no hardware mod. You can also pick among five other bundles — **Full Spectrum White (CMYW)** reflective deep (T4 White
  `#F5F4F2`), **Full Spectrum Gray (CMYG)** reflective dark-neutral (T4 Gray `#9199A4`),
  **CMYK-Dark (K Black)** matte black (T4 Black `#181A1F`), **Backlit CMYW (LED)** transmissive
  lightbox (same CMYW spools backlit — highest contrast/saturation), and the legacy
  **4-Color Solid** baseline. The live benchmark also tracks **v2.0 Shallow CMYW (5L · 0.5mm)**
  with a `deepVsShallow` improvement badge (e.g. Flame Blade -7.5% vs 5L), and badges the best-ΔE
  reflective bundle (backlit is reported separately as a different illumination condition).
- **Real engineering guards.** Solved stacks are meshed into per-toolhead volumes with a
  printability guard (≥2px features + bridging), optional keyring loop, face-down PEI orientation
  by default, and strict manifold verification before export. The export bar reports triangle
  count, compressed size and manifold status.
- **Honest tool-change accounting.** The U1 card shows actual optical tool changes at the U1's
  5 s SnapSwap time, next to clearly-labeled *estimates* for a single-nozzle AMS (~90 s/swap,
  0.8–1.2 g purge per change) — so the time/waste saving is quantified, not asserted.

## 3-Stage Architecture

| Stage | Module | Role |
|---|---|---|
| 1 · Dot pipeline | `src/pixelize.js` | Native-art detection, background removal, resize, palette quantization (Master 128 / adaptive Lab), 1px sel-out, 128×192 canvas fit |
| 2 · Optical core | `src/optical.js` | Kubelka-Munk palette prediction from official TD values, per-pixel stack solving (CMYW / CMYG / solid-4), ΔE<sub>00</sub> statistics, U1-vs-AMS estimation |
| 2 · Mesher | `src/mesher.js` | Stack plan → per-toolhead voxel slabs, silhouette thickening, keyring loop, manifold verification |
| 2 · Exporter | `src/export3mf.js` | DEFLATE-compressed 3MF with per-toolhead objects and official base colors; monochrome binary STL |
| 3 · Calibration | `src/calibration.js` | 64-patch Day-1 calibration tile (3MF + JSON manifest) and measured-LUT import |
| Viewer | `src/viewer3d.js` | Interactive exploded optical-stack 3D viewer (orbit, explode, layer/toolhead filters) |
| Data | `src/presets.js`, `src/raw_sample.js` | 7 embedded SwordForge 128×192 sprites + a raw high-res sample image |

Everything is a pure ES module with zero external dependencies: the same cores run identically in
the browser and under Node ≥ 18 for tests and headless benchmarking.

## Run it locally

```bash
# tests (Node >= 18, no install needed)
node --test test/*.test.mjs

# serve the studio
npx serve .        # or any static server, e.g. python -m http.server
# then open http://localhost:3000/
```

## Verify with Snapmaker Orca 2.4.3 (reproducible)

The benchmark script exports every preset and the calibration tile from the same mesher the
website uses, then slices them headlessly with the official U1 profiles:

```bash
node scripts/benchmark_u1_orca.mjs
# -> benchmarks/u1_orca_benchmark.json  (per-preset layers, tool changes,
#    estimated print time, filament use; ΔE saved vs the 4-color baseline)
```

Equivalent manual check: export a `.3mf` from the studio, open it in Snapmaker Orca 2.4.3 with
printer **Snapmaker U1 (0.4 nozzle)**, process **0.10mm Color Mixing @Snapmaker U1** and filament
**Snapmaker PLA Full Spectrum @U1**, keep the wall generator on **classic** (not Arachne), and
print face-down on the Smooth PEI plate.

> Open `.3mf` as Project → Snapmaker U1 · 0.10mm Color Mixing · 4 Full Spectrum colors · Layer 2 `M600` pause all pre-configured automatically! The embedded `Metadata/project_settings.config` is a minimal, MIT-clean preset link (printer/print/filament IDs, colors, layer height, solid reflector shells via `bottom_shell_layers: 14` / 100% infill, prime tower and color-penetration layers); headless CLI slicing uses the official U1 profiles via `--load-settings` (a bare `--slice 0` without machine profiles is not supported by the CLI and is not claimed).

### M600 pause: automatic metadata vs. manual confirmation (do not skip)

The exported `.3mf` embeds automatic per-layer pause metadata in
`Metadata/custom_gcode_per_layer.xml` (the single M600 entry for the Z-Split T4 swap), so a
full import carries the pause with it. A **Geometry-only** import drops that metadata — the
geometry itself contains no pause. To prevent a failed print (L2-L24 printed in Matte Black K
because nobody swapped T4 to White), always run this manual checklist after a Geometry-only
import, and confirm it even after a full import:

1. Orca **Preview** tab → **Layer 2** (`0.20mm` start, right after L1).
2. Right-click Layer 2 → **Add Pause (M600)**.
3. Verify exactly one pause exists, at Layer 2 only; at that pause swap **only T4** from
   Matte Black K to Official Full Spectrum White (34266), then purge until clean white
   flows before resuming (At M600 pause: swap T4 Black -> White and purge until clean white flows before resuming).

Headline timing in the benchmark is a **-56.7%** improvement (6,219s → 2,695s, computed
dynamically from the current slice, rounded to one decimal). At the M600 pause: swap T4 Black -> White and purge until clean white flows before resuming.

## v2.2 iteration log (trial and error) - Trial 1 to 4

- **Trial 1 — Legacy 4-Color:** solid towers per color; honest baseline (124 swaps on the anchor
  preset class, only 4 output colors). ΔE is the worst of all configs.
- **Trial 2 — v2.0 Shallow 5L (0.50mm optical, 2.0mm total):** mixing works, but 0.5mm of
  translucent stack washes out (washed-out / desaturated) — saturated colors desaturate toward the reflector and
  neutrals drift. Canonical shallow palettes capped the achievable chroma.
- **Trial 4 - v2.2 Stock U1 Z-Split 5-Color CMYKW (1x M600, No LED):** K-Zone L1 (0.10mm, Best DE) in Matte Black, one M600 pause, then White Zone B. Verified in Snapmaker Orca 2.4.3: Steel Sword (Anchor) 21 swaps, 44m 55s, 4.09g, modeled DE 10.36; Flame Blade 34 swaps, 2h 2m 25s, 5.81g, modeled DE 9.95; all 7 presets PASS (0 err), 24 layers.
- **Trial 3 — v2.1 Deep 10L (1.00mm optical, 2.40mm total):** the canonical deep solver
  (10 layers, 4<sup>10</sup> stack space pruned to a canonical palette) plus two new bundles
  fixes the washout: **CMYK-Dark** reaches deep blacks (matte-black T4, `#121524`-class outlines
  at L* < 15, warm-tinted highlights) and **Backlit CMYW (LED)** switches the model to
  transmissive lightbox mode for neon contrast/saturation. Live `compareBundles` now evaluates
  seven rows: `solid4`, `shallow5_cmyw`, deep `cmyw`, deep `cmyg`, `cmyk_dark`, `backlit_cmyw`, and the flagship `zsplit_cmykw` (best reflective on Steel/Flame).

Latest **Snapmaker Orca 2.4.3** verified numbers live in benchmarks/u1_orca_benchmark.json (regenerated 2026-12-30, config.version: v2.2-zsplit-cmykw, 10 optical layers, 2.4mm total): Trial 4 Z-Split reaches Steel mean modeled DE 10.36 (CMYW 12.97; 21 swaps, 44m 55s, 4.09g) and Flame Blade modeled DE 9.95 (CMYW 10.72; 34 swaps, 2h 2m 25s, 5.81g), all 7 presets PASS (0 err) / 24 layers. Per-preset recommended bundle follows the modeled DE winner: Steel/Flame/Terra use Z-Split, while bright white-dominant Tide/Storm (and Five-Element/Gale) recommend 4-spool CMYW, because Z-Split L1 carries no White and suits dark/warm sprites best; the page-bottom Iteration Log table renders Trial 1 to 4 per preset from
`iterationComparison` (Orca-verified layers/swaps/time vs theoretical-TD ΔE). The 3D viewer and
Z-Layer Toolhead Map label 10-layer stacks without overlap (L1/L3/L5/L7/L10 + Reflector/Backing
in the viewer; 12 cards via `repeat(auto-fit, minmax(125px, 1fr))` in the map).

## Honest unvalidated scope & Day-1 calibration plan

PixelForge is **not yet validated on physical U1 hardware**. What is verified today:

- Unit tests for the pixelize, optical, mesher, exporter and calibration cores.
- Headless Snapmaker Orca 2.4.3 slicing of all bundled presets (the benchmark table on the site
  is generated from that JSON; with no Orca install it degrades to an honest "run the script"
  notice instead of fake numbers).

What is deliberately **not** claimed:

- Kubelka-Munk predictions use **theoretical transmittance-depth (TD) values** from Snapmaker
  Orca's `filaments_colours.json`, with `KM_SCALE=5.0` as an uncalibrated theoretical constant
  (not fitted to printed samples). All ΔE figures in this repo are **modeled ΔE** (never measured ΔE),
  and the 0.015 reflectance floor bounds modeled L* at about 12.74 — a model floor, not a measured
  print value. Real printed color depends on the actual filament batch,
  nozzle, temperature and layer adhesion, so predicted hex values are engineering estimates.
- AMS swap time/purge figures are estimates (labeled `est.` everywhere), not measurements.

**Day-1 hardware plan:** print the built-in **64-patch calibration tile** on a real U1 — 64
systematic stacks spanning monochrome ramps, two- and three-color mixes, reflector tints and
dark neutrals, with an orientation notch — measure each patch (phone photo / colorimeter),
export a measured LUT JSON, and import it back into the studio (`Import Measured LUT`). The
solver then optimizes against your printer's measured response instead of theoretical TD, and
`Reset Theoretical TD` returns to the published values. The manifest format is
`pixelforge-calibration-lut/v1`.

## License

MIT — see `LICENSE`. Built for the Snapmaker U1 Innovation Fund; contributions welcome.
