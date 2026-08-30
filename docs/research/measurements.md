# Renderer measurements

All display measurements must name scene, dimensions, capture frame, seed,
browser and GPU. Values from different GPUs are compared perceptually, not
byte-for-byte. Raw reference buffers are generated with `npm run pxprobe`.

## Protocol

Canonical capture:

- viewport: 640×360;
- capture frame: 48;
- fixed timestep: 1/60 s;
- seed: 1337;
- tonemap: Neutral;
- render scale: 1;
- water: WebGL2 FFT, no cascade interleave;
- clouds: volumetric raymarch, 48 view steps;
- date: 2026-08-30, fixed manual sun/moon controls per scene.

Buffers and units are documented in `tools/golden/manifest.json`.

## Instrument verification — 2026-08-30

Two independent `overcast` captures at 320×180, frame 12, seed 1337 on the
same portable Chromium/SwiftShader stack were compared:

| Metric | Result |
|---|---:|
| RGBA byte RMSE | 0 |
| Maximum channel error | 0 |
| Mean / p95 / p99 ΔE2000 | 0 / 0 / 0 |
| Block SSIM | 1.0 |

This verifies deterministic camera, fixed stepping, FFT phase, TAA/cloud
jitter sequence and CPU rain/churn RNG on a fixed implementation.

## Initial findings

### Daylight exposure ceiling

Canonical `daylight`, 640×360, frame 48, seed 1337, portable
Chromium/SwiftShader:

| Metric | Value |
|---|---:|
| Median final-display luminance Y | 0.899 |
| Pixels with any channel at ≥254.7/255 | 5.35% |

The frame remains readable, but the median is too close to display white and
large regions lose highlight separation. This confirms that the current
sun-angle/gaze heuristic is not enough for maximal realism. The next exposure
iteration should meter the HDR framebuffer (percentile-clipped log-luminance),
then apply the existing asymmetric eye response to the measured EV target.

The 320×180/frame-12 eight-scene smoke sweep also completed without browser,
shader or capture errors. Those early-warm-up values are diagnostic only and
must not be used as golden calibration numbers.

## Targets for later phases

- Final daylight clipping: <0.5% excluding the geometric solar disc.
- Foam coverage at U10≈10.5 m/s: 1.2–1.8% of valid water pixels.
- Reflected/cloud directional registration: ≤1 angular pixel.
- Exact dielectric Fresnel: numerical error <1e-4 against the analytic curve.
- H2 crest/trough slope asymmetry: >1.3 in the dedicated wave profile.
- Atmospheric transmittance: compare RGB against the shared Rayleigh/Mie LUT,
  not a hand-tuned horizon colour.
- Golden regression defaults: RMSE ≤0.02, p95 ΔE2000 ≤2, SSIM ≥0.99; tighter
  same-GPU gates may be introduced after baseline promotion.
