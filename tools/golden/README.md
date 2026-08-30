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

A baseline should only be promoted into this directory after visual review on
the reference GPU/browser. Cross-vendor GPU results are intentionally checked
with perceptual tolerances rather than byte equality.
