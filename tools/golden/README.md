# Reference-frame baselines

`manifest.json` defines the canonical 640×360, frame-48, seed-1337 captures.
The renderer owns the corresponding pure-data scene definitions in
`src/app/reproScenes.js`.

Generate candidate captures (ignored under `tools/probe-out/`):

```bash
npm run reference
```

Each scene produces:

- `*.ldr.png` and `*.ldr.rgba` — final display image and raw comparison data;
- `*.hdr.f32` — pre-exposure/pre-tonemap linear scene radiance;
- `*.depth.f32` — linear/device/log depth channels;
- `*.normalFoam.f32` — shading normal and final foam mask;
- `*.cloud.f32` — volumetric scatter and transmittance;
- visualization PNGs and a JSON report with regional luminance, clipping,
  depth, foam/cloud coverage, CPU frame statistics, draw counts and GPU pass
  timings when `EXT_disjoint_timer_query_webgl2` is available.

Compare two captures:

```bash
npm run imgdiff -- \
  tools/golden/daylight.ldr.rgba \
  tools/probe-out/reference/daylight.ldr.rgba --check
```

## Golden regression gate

`tools/golden-check.mjs` (npm script `golden`) captures a fresh deterministic
frame for every promoted scene and fails CI if the perceptual difference
exceeds the manifest thresholds:

```bash
npm run golden                          # every scene with a golden
npm run golden -- --scene overcast      # one scene
npm run golden -- --scenes overcast,shore,underwater
```

It reuses a running preview server on `:4173` or starts one, writes captures
to the OS tmpdir (never the workspace), and exits non-zero on regression.
This is the obligatory browser diff of Phase 0 — a ready-made GitHub Actions
workflow lives at `docs/ci-workflow.example.yml` (copy to
`.github/workflows/ci.yml` to enable it).

## Promotion protocol

1. `npm run reference` — deterministic candidate captures into
   `tools/probe-out/reference/` (gitignored).
2. Visually review the `*.ldr.png` renders.
3. Copy `*.ldr.rgba` (and `*.ldr.png` for eyeballing) into `tools/golden/`
   and commit. Only the `ldr` channel is the regression gate; the `.f32`
   buffers stay in `tools/probe-out/` as metric reports.

Cross-vendor GPU results are intentionally checked with perceptual tolerances
rather than byte equality.

## Storage format

Baselines are committed as **PNG**, not raw `.rgba`. A 384x216 RGBA buffer is
331,776 bytes of incompressible data that git cannot delta — and every
re-promotion appends another full copy to history forever. The PNG of the same
frame is ~110 kB, and unlike a byte dump a reviewer can actually see it in the
diff.

`tools/lib/image.mjs` provides `decodePngRgba` as the exact inverse of the
existing `encodePngRgba` (verified lossless byte-for-byte), and
`readGoldenRgba` accepts either format so legacy raw dumps still work.

## Re-promoting a baseline

Only ever re-promote when a change is *intended* to alter the image, and say
why in the commit message. A golden captured from a buggy renderer freezes that
bug as the reference and will then reject its own fix.

```bash
npm run build                     # the gate compares against dist/, not dev
node tools/pxprobe.mjs --scene daylight --width 384 --height 216 \
     --frame 48 --seed 1337 --out tools/probe-out/golden-new
cp tools/probe-out/golden-new/daylight.ldr.png tools/golden/
npm run golden -- --scene daylight
```
