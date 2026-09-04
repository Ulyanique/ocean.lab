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

### Celestial and sunset-cloud pass

Canonical `sun-gaze`, `golden-hour` and `night` captures were repeated at
640×360, frame 48, seed 1337 on portable Chromium/SwiftShader after separating
the photosphere from atmospheric scatter and adding measured lunar maps:

| Scene | Median LDR Y | Display-ceiling pixels | Max HDR Y |
|---|---:|---:|---:|
| sun-gaze | 0.236 | 0% | 34.010 |
| golden-hour | 0.206 | 0% | 10.399 |
| night | 0.055 | 0% | 1.212 |

The low daylight medians are expected in these two deliberately source-centred
views: gaze adaptation protects highlights while leaving the geometric source
resolved. At physical size, the mean LDR luminance of the central solar core
is 0.886 in `sun-gaze` versus 0.581 in the surrounding 0.8–2.7° annulus. In
`golden-hour` through partial cloud it is 0.657 versus 0.468. Thus the disc
remains separated after TAA, bloom, adaptation and Neutral tone mapping rather
than becoming the previous many-degree plateau.

For cloudy upper-sky pixels in `golden-hour`, mean pre-composite cloud scatter
is RGB=(0.466, 0.321, 0.260): R/G=1.45 and R/B=1.79. This checks that the
long-path solar spectrum survives single and multiple cloud scattering instead
of returning to neutral white. Cloud coverage remains 39.3%; this is not a
clear-sky workaround.

The Moon remains physically sized in the canonical view. A validation-only
5° camera crop (same shader and source size) resolved LROC/LOLA surface
contrast with disc luminance coefficient of variation 0.16 and range
0.517–0.984. A half-phase crop produced the spherical terminator and a
lit/unlit hemisphere ratio of 11.4. Generic low cloud cover no longer creates
the former synthetic 22° dark circular patch.

The added detail does not add a full-frame texture path: LROC/LOLA accesses are
inside the lunar-disc branch. The atmospheric hot path also removed two vector
`pow` operations, and removal of the false 22° halo eliminates a per-pixel
`acos`, exponentials and ring shaping at night.

### Shared volumetric sky/cloud environment — 2026-08-31

The canonical `golden-hour` scene was captured at 640×360/frame 48 on the same
portable Chromium/SwiftShader stack after introducing the 128² half-float HDR
cube. This candidate remains in `tools/probe-out`; it is **not** a promoted
golden.

The repro pass projects both radiance sources into the exact jittered camera:
(1) resolved screen clouds composited over the celestial atmosphere and (2)
the world-direction environment cube. A scale-4 Laplacian suppresses the
smooth atmospheric gradient, then searches ±6 pixels for cloud-detail
alignment:

| Sky registration metric | Result |
|---|---:|
| Best full-resolution offset | −1, −1 px |
| Angular offset | 0.193° |
| Offset in 128² cube angular texels | **0.274 texel** |
| Detail correlation at zero / best | 0.511 / 0.522 |
| Linear RGB RMSE / relative RMSE | 0.0288 / 0.0625 |
| Log-luminance RMSE | 0.0131 |

Thus the optimum remains inside one angular environment texel; there is no
face-orientation, camera-frustum or mirrored-coordinate displacement. Residual
difference is expected from the cube's angular prefilter, stable per-direction
jitter, screen TAA and the amortized age of individual faces. Both paths
contain the identical `GL_CLOUD_MARCH` source, so this is estimator/filter
difference rather than a second density or scattering model.

No cloud, water or output quality knob was reduced: both volume paths use all
48 cloud steps and the existing detail/light marches; screen clouds stay at
their prior half resolution, the water grid/SSR/output resolution are
unchanged. The environment adds one 128² face every other frame after a
six-frame warm-up. On software SwiftShader, coarse pass-query medians changed
as follows (useful for A/B plumbing, not a hardware frame budget):

| Group | Before, ms | Shared environment, ms | Change |
|---|---:|---:|---:|
| simulation (control) | 124.75 | 126.91 | +1.7% |
| atmosphere | 915.33 | 955.03 | +4.3% |
| opaque scene | 855.33 | 927.04 | +8.4% |
| water | 1045.56 | 1163.07 | +11.2% |
| post | 158.75 | 157.45 | −0.8% |

The capture-frame draw count rises by exactly one fullscreen triangle pair
(99→100); CPU median is 1.1→1.2 ms. Real-hardware performance still needs a
browser/GPU budget because SwiftShader cube sampling and pass timers are not a
60-fps predictor.

### Fragment texture-unit budget — 2026-08-31

A real-device report (`FRAGMENT shader texture image units count exceeds
MAX_TEXTURE_IMAGE_UNITS(16)`) exposed that the ocean surface fragment shader
declared 18 samplers, 17 of them active — one over the WebGL2 minimum. On
16-unit GPUs the program fails to LINK and the ocean renders black, while
SwiftShader (32 units) compiles it fine, so the browser-based smoke/pixel
probes never saw the failure.

Static recount of every reconstructed fragment shader:

| Shader | Declared | Active |
|---|---:|---:|
| ocean surface | 18 | **17** (over budget) |
| terrain | 11 | 10 |
| boat / buoys | 9 | 8 |
| sky / clouds / repro | 7 | 6–7 |
| post / taa / fft / foam / ripples / probe | 1–4 | 1–4 |

Fix (no visual change — the canonical `daylight` capture is bit-identical
after: RMSE=0, ΔE=0, SSIM=1):

1. The seabed height is now passed as the `vBed` varying (computed in the
   vertex shader, which already samples the terrain for the shoaling
   breaker) instead of re-sampling `uTerrain` per fragment. −1 sampler.
2. The two star-catalog textures (`uStarIdx` 128×64 + `uStarList` 2048×N)
   are merged into one `uStarAtlas` (rows 0..63 = index grid, rows 64.. =
   star list). −1 sampler.

Result: **15 active fragment samplers** in the ocean surface, under budget
with one unit of headroom. A new static guard (`tools/sampler-budget.mjs`,
`npm run samplers`) enforces ≤16 active samplers for every fragment shader
and runs in both `npm test` and CI, since the software-rasterized browser
cannot detect this class of failure.

The `X4000: use of potentially uninitialized variable (f_skyAmbientC)`
warning from ANGLE's HLSL lowering was silenced by converting
`skyAmbientC` to a single return point with an initialized result.

### AgX black-sun regression — 2026-08-31

User report: under AgX the solar disc renders black (under Neutral a dark
halo was reported; see below). Root cause isolated to the AgX backend in
`src/shaders/tonemap.js`: a "luma-preserving" port fed the rational AgX
curve raw linear HDR. That curve is only meaningful on log2-encoded,
[0,1]-normalized exposure; applied to unbounded linear radiance it peaks at
x≈1.45 (value 0.053) and then decays ~1/x³, so the solar disc
(HDR ≈ 30–50×) maps to ~0.0005.

Canonical `sun-gaze`, 640×360, frame 48, seed 1337 (SwiftShader):

| Tonemap | Solar disc core (LDR luma) | RGB |
|---|---:|---|
| Neutral | 235 | 254,233,204 |
| AgX (broken) | **64** | 72,64,47 |
| AgX (reference) | **238** | 244,238,227 |

Fix: replaced the backend with the reference AgX (three.js / Filament /
Blender, rec.2020 primaries) — inset matrix → log2 encode → normalize to a
bounded EV range → `agxContrast` sigmoid → outset matrix → linearize →
back to sRGB. Bright sources now roll off toward white. The harness check
was updated to assert the reference sigmoid (`agxContrast`).

To make this class of bug A/B-testable, `?repro=1` now honours
`?tonemap=agx|aces|reinhard|neutral` (rebuilds the final composite the same
way the UI switch does) and `?fov=` (4..100). These are capture-only knobs
and do not affect interactive defaults.

Neutral halo: not reproducible. The `sun-gaze` scene was captured at FOV
48/24/10 and `golden-hour` + `daylight` were re-measured; the radial
luminance profile around the disc is monotonic in every case (no local
minimum). The Neutral curve is monotonic per-pixel and bloom is purely
additive, so a literal dark ring cannot originate in the tonemapper — a
persisting halo would be scene-specific (clouds/haze near the disc) and
needs the exact preset/camera to reproduce.

### Bright clouds at night — 2026-08-31

User report: at night the clouds read as much too light. Measured on a
temporary probe view (moonlit night, broken cloud, `cloudCover 0.6`,
`moonPhase 1`, 640×360, SwiftShader): the volume scatter had mean luma
0.069 while the cloudless sky around it was 0.015, i.e. clouds ≈ 4.9× the
sky, and after Neutral tone mapping they rendered at ≈49/255 with a flat
blue-grey RGB (39,51,64).

Root cause: the cloud ambient fill (`uAmbient`, the "scattered skylight"
term in `GL_CLOUD_MARCH`) was a **constant 0.72** — declared once at pass
construction and never updated per frame. Only its tint (`uFogColor` /
`uHazeColor`) dims at night (×0.2–0.25), so the fill dropped only ~4–5×
while the real sky collapses ~100× (day ≈1–10 → night ≈0.015). The clouds
therefore kept a ~0.05 luma blue floor independent of the moon — brighter
than the moonless sky itself.

Fix (`src/clouds.js`), three parts, all night-only (day is bit-identical by
construction — `night = 0` leaves every expression at its daytime value):

1. **Ambient fill** — the scattered-sky fill was a constant 0.72 with only
   its tint dimming ~4×, so clouds kept a blue floor brighter than the
   moonless sky.

2. **Beam boost** — the moonlight beam carried a ×2.2 "scotopic" gain all
   night (`uSunStrength = 3.0*(1 + 1.2·night)`), even though `SUN.color`
   already holds the ~400 000× moonlight dimming; it washed moonlit clouds
   into a grey band. Beam now stays at its physical 3.0 strength.

3. **Haze/fog energy** (the one that actually mattered) — `uHazeColor` and
   `uFogColor` were dimmed only to 25% / 20% of day, and they tint the
   **multiply-scattered glow** (`multiTint = mix(uSunColor, uHazeColor,
   0.28+0.24·…)`), whose floor was brighter than the moon beam itself. The
   sky-light energy now collapses with the sun:

```js
const skyLight = 1.0 - 0.95*SUN.night;
u.uFogColor.value.set( (0.30+0.18*el)*skyLight, … );
u.uHazeColor.value.set( (1.0+(0.60-1.0)*k)*skyLight, … );
```

Measured (broken cloud `cloudCover 0.6`, 640×360, SwiftShader):

| Scene | Cloud LDR luma | Sky LDR luma | Cloud/sky | Cloud RGB |
|---|---:|---:|---:|---|
| Before (moonlit) | 49 | 9.1 | 4.9× | 39,51,64 |
| After (full moon) | 12 | 9.1 | 1.3× | 4,13,24 |
| After (moonless) | 5.0 | 9.8 | **0.5×** | 6,4,11 |

Moonless clouds now render **darker than the sky** — true silhouettes
against the starlit background — and full-moon clouds are a faint
silver-blue. The sky itself is unchanged; only the cloud volume moves
(screen buffer and the shared 128² environment/IBL cube reuse the same
uniforms). The canonical `golden-hour` day capture is bit-identical after
(cloud scatter RGB 0.475,0.328,0.265; coverage 39.3%). Three harness checks
guard the behaviour: haze collapses <0.10 at `sunElev −25`, restores >0.70
in daylight, and the beam strength stays 3.0 at night.

### Physical aerial perspective + marine haze — 2026-08-31

The horizon fog on water and terrain was a flat, scalar
`1 - exp(-d²·ρ²)` with a fixed `uFogDensity = 8.5e-5` — no wavelength
dependence and inconsistent with the sky's own extinction. It is replaced by
a shared spectral transmittance built from the SAME Rayleigh/Mie coefficients
the sky uses, plus a near-surface marine-haze term (sea-salt aerosol +
humidity) that is height-graded and driven per frame:

```glsl
vec3 aerialT(vec3 dir, float d){
  float h = 1.0 - sat((dir.y - 0.001)/0.06);   // densest at the waterline
  return exp(-(uBetaR + uBetaM + vec3(uHaze*h))*max(d, 0.0));
}
```

with the single-scatter blend `col*T + skyH*(1 - T)` toward the sky radiance
in the view direction — the same structure Bruneton's model applies to
distant geometry. `uHaze` is computed per frame in `refreshSkyUniforms`:
clear-day base 9e-5 m⁻¹ (~25–40 km visibility), tripling through twilight
so dawn/dusk get their low golden/grey haze.

Measured on `golden-hour` (640×360, SwiftShader), the change is confined to
the distant water/island band (rows ~130–150, ~35% of pixels, mean Δ4 luma):
the island now picks up the warm sunset haze (e.g. island pixel 108,89,73 →
125,101,84). Near water and the sky itself are unchanged; the horizon still
dissolves seamlessly because at the 24 km grid edge the transmittance falls
below ~3%. The wavelength dependence also means distant water/island stays
blue-hazed at noon and reddens toward sunset instead of a uniform grey veil.

### Multiple scattering (2nd order) for sunset/dawn — 2026-08-31

The sky was single-scatter Preetham: `Lin = E·P(θ)·(1−Fex)`, which leaves the
anti-solar hemisphere a dark blue dip and mutes sunset colour. Added an
analytic second-order term (Hosek–Wilkie-style floor + forward lobe):

```glsl
vec3 Lms = E*uMultiScatter*(0.55 + 0.45*sat(ct))*uMSColor*(vec3(1.0) - Fex);
res = ((Lin + L0 + Lms)*0.045 + base)*uSkyGain;
```

`uMultiScatter` grows with the slant path (0.13 at noon → 0.22 at the
horizon) and `uMSColor` is the max-normalised chromaticity of the extincted
solar spectrum — white at noon, orange-red at sunset — so the glow's colour
follows the sun automatically. It is energy-scaled by `E = uE0·uSunE`, so it
vanishes at night and follows the sun-power control.

Measured on `golden-hour` (640×360, SwiftShader), HDR sky:

| Sample point | Before (single scatter) | After (multi scatter) |
|---|---:|---:|
| Anti-solar upper sky | 0.05, 0.07, 0.10 | 0.10, 0.10, 0.11 |
| Horizon (away from sun) | 0.39, 0.31, 0.28 | 0.47, 0.34, 0.29 |
| Sky mean R/B (excl. sun) | 1.28 | 1.52 |

The anti-solar dip is filled (upper-sky luma roughly doubles and turns
neutral-warm instead of blue) and the whole sunset warms by ~19% in R/B.
At noon the sky stays blue (R/B 0.41, R/G 0.53) because the 13% ms term is
dwarfed by single Rayleigh scatter; the night frame is unchanged (mean luma
≈ 2e-2, no added glow). A/B image: `docs/research/golden-hour-aerial-ms.png`
(left = before, right = after).

### Volumetric low marine fog + spectral god rays — 2026-08-31

Half-res screen-space raymarch of a low fog bank (Phase C): density is an
exponential height falloff above sea level (scale 6 m) times a 2-octave fBm
bank mask, drifted by the wind; the march integrates in-scatter (RGB) and
transmittance (A) in world space to the nearest surface. Light reaching a
sample is the direct sun through the local bank (`exp(-σ·uSunShadow)`, a
soft mean-free-path self-shadow) plus a sky-ambient fill — so the spectrum
follows `SUN.color` automatically (warm at dawn/dusk, white-grey at noon,
faint moonlit at night) instead of a fixed tint. Underwater god rays were
also made spectral: `tint = SUN.color · exp(-absorb(λ)·depth)` (Beer–Lambert
of the water column) instead of the fixed teal `(0.25,0.65,0.7)`.

Measured on `golden-hour` (640×360, SwiftShader), fog-pass raw output
(RGB = in-scatter, A = transmittance):

| Point | In-scatter (linear) | Transmittance |
|---|---:|---:|
| Near the sun | 1.77, 0.59, 0.20 | 0.32 |
| Horizon away from sun | 0.88, 0.31, 0.12 | 0.55 |
| Water just below horizon | 0.42, 0.14, 0.05 | 0.84 |
| Near water (camera) | 0.17, 0.06, 0.02 | 0.93 |
| Sky above horizon | 0.33, 0.11, 0.04 | 0.86 |

The bank is a warm glow hugging the waterline (R≫B near the sun), partially
transparent toward the camera and opaque along the horizon — a classic low
marine fog. Daylight (`sunElev 38°`) fog stays faint and neutral
(horizon in-scatter ≈ 0.41, A ≈ 0.85) and the sky is clean (A ≈ 0.97);
the night frame adds nothing (in-scatter ≈ 0.002–0.007, mean LDR luma 16.3,
no moon-glow artifact). A/B image: `docs/research/fog-comparison.png`
(2×2: golden-hour fog off/on, daylight, night).

### Sunset / sunrise presets + civil-twilight afterglow — 2026-08-31

Two new reference scenes (`sunset`, `sunrise`) and their presets («Закат»,
«Рассвет») drove the first *below-horizon* sun exercise.  A sun below the
horizon collapses the whole warm pipeline: `vis` (and with it `SUN.color`,
`uE0`, the fog sun colour) goes to zero, and `SUN.dir` is crossfaded toward
the moon — so `skyAmbientC`'s single/multiple scatter fell back to the
neutral `L0` floor and the sky rendered as a dark grey slab exactly when it
should turn warmest.  Fixed with a dedicated civil-twilight source:

- `uTwilightE`/`uTwilightColor`: tangent-sunlight energy (peak just below
  the horizon, gone by −8°) with a warm orange → red chromaticity.  A new
  `Ltw` term adds a Mie forward lobe hugging the horizon at the sun's
  **azimuth** (`uSunTrue`, not `uSunDir` — the moon crossfade would point it
  at the anti-solar sky), weighted by `1 − Fex`.
- The solar disc (`sunDiscVis`/`solarDisc`) is now keyed to `uSunTrue` so it
  sets with the real sun instead of following the moon through twilight.
- The fog bank's direct light uses `SUN.color + uTwilightColor·uTwilightI`
  (warm after the disc sets) and `uSunTrue` for its direction until night
  hands over to the moon.

Measured on the two scenes (640×360, SwiftShader), HDR:

| Scene | Point | HDR RGB | note |
|---|---|---|---:|---|
| sunset | sky warm band (320,155) | 0.37, 0.18, 0.11 | R/B 3.4 at sun azimuth |
| sunset | fog in-scatter (horizon) | 2.14, 0.83, 0.43 | warm, A 0.22 |
| sunset | upper sky | 0.05, 0.03, 0.02 | dark warm |
| sunrise | sun disc (319,179) | 8.34, 1.58, 0.63 | +2.8° disc above horizon |
| sunrise | sky low band | 1.90, 1.07, 0.66 | R/B 2.5 |
| sunrise | fog in-scatter (water) | 1.55, 0.48, 0.25 | warm |

Both scenes are clean: 0 NaN in HDR, 0.00% clipped pixels, no banding step
> 0.07 luma.  `sunset` LDR Y50 = 0.70, `sunrise` LDR Y50 = 0.27.

### Fog jitter lattice + atmosphere controls — 2026-08-31

The denser sunset bank exposed a periodic *grid* in the fog pass: the old
interleaved-gradient-noise offset `fract(52.9829·fract(dot(px,(0.067,0.0058))))`
is periodic in x (~15 px), and at high `σ0` that lattice surfaced as a
visible mesh over the frame. Replaced it with an aperiodic 3D hash
(`h3 = fract(h3·0.1031); h3 += dot(h3, h3.zyx+31.32); jit = fract((h3.x+h3.y)·h3.z)`),
which keeps the banding-breaking jitter without the lattice.  Verified by
autocorrelation: the old buffer peaked at lag ~17 (0.88), the new one decays
monotonically (lag 1 = 0.91 → lag 17 ≈ 0.5) across `sunset`, `golden-hour`
and `daylight`.

The fog bank was also ~3× the sky radiance at the sun azimuth (in-scatter
2.14 vs sky 0.6) because `SUN.color` is zero below the horizon while the
tangent-twilight source kept the bank lit — washing out the post-sunset
frame once the eye's dark adaptation (then keyed to a −5° cutoff) kicked in.
Fixes: `uTwilightI` 0.35 → 0.20, sunset preset `fog` 1.1 → 0.85 / `exposure`
0.95 → 0.78, and the photopic→scotopic transition now spans the real
twilight range (`smoothstep(−15°, 12°)` instead of `(−5°, 12°)`).  Night is
unchanged (mean LDR luma 16.2 vs 16.3).

New UI: an «Атмосфера» group exposes `fog` (low bank), `fogFalloff`
(bank height, m), `haze` (marine aerosol ×, feeds `uHaze`) and `fogSteps`
(raymarch quality, added to `Q` and the quality presets for dynamic
perf scaling).

### Exact dielectric Fresnel + spectral crest SSS (Phase 1) — 2026-08-31

Water optics brought to Poseidon parity.  The Schlick approximation
(`0.02 + 0.98·(1−ct)⁵`) is replaced by the exact dielectric Fresnel
`R(θ) = ½(Rs² + Rp²)` at `WATER_IOR = 1.34` (sea water), applied to the
reflection/refraction blend, the GGX specular and the SSR early-out; the
refraction and Snell-window paths now share the same 1.34 index.

Numerical cross-check (JS mirror of the GLSL vs an independent Snell
formulation): F0 = ((n−1)/(n+1))² = 0.0211 (err < 5e-4), grazing → 1, and
the full R(θ) curve agrees to < 1e-6.  At 60° incidence the exact curve is
above Schlick (the classic underestimate), which is where the look differs.

The crest SSS is now spectral: `sunC · exp(−uAbsorb·d) · HG(g=0.55) · crest
· back · sunUp` — a Henyey–Greenstein forward lobe replacing the old pow4,
and one transmittance exponential carrying the colour (thin crest tips stay
sun-gold, thicker water turns jade) instead of the flat `uSSSColor` (now
removed from the uniform, UI and config).  The far-face (water→air) exit
transmittance is applied by the main composite's `(1 − Fr)` mix, so it is
not double-counted.

A/B on `golden-hour` (640×360, SwiftShader), old vs new shader:

| Metric | Schlick + flat SSS (old) | exact Fresnel + spectral SSS (new) |
|---|---:|---:|
| HDR RMSE (whole frame) | — | 0.0124 |
| changed pixels (>0.03 Σ|ΔRGB|) | — | 26% |
| water HDR R/B | 1.668 | 1.716 |
| sky (320,140) | 1.202, 1.032, 0.808 | 1.202, 1.032, 0.808 (untouched) |

The change is confined to the water (sky bit-identical) and is small but
measurable — exactly the expected magnitude for the Fresnel mid-range
correction plus the warmer low-sun SSS.  `underwater` (Snell window with the
new 1.34 index) and `daylight` (no SSS at noon) both render clean: 0 NaN,
0.00% clipped.

### 2nd-order Stokes free surface (H2, G12) — 2026-09-01

The free surface gains the quadratic Stokes harmonic `h2(k) = (k/2)·h(k/2)²`
(deep water `η2 = (k·a²/2)·cos 2θ`) in all three backends (FFT specPass,
Gerstner, WGSL).  It feeds the height and its slope derivatives so the
surface normal sharpens crests and flattens troughs, while the foam λmin
Jacobian stays on the linear field.

Validation (CPU mirror `tools/h2-numeric.mjs` — a JS port of spectrum.js +
specPass, including the `(-1)^(x+y)` fftshift sign): a single deep-water wave
`a·cos(k0·x)` gives skewness **0.0485** at h2=1 vs the analytic Stokes value
`1.0607·k0·a = 0.0486`.  Ensemble skewness (20 seeds) rises +0.0012 per unit
h2 on `sun-gaze` and +0.008 on a 24 m/s storm — the shipped seas are
low-steepness, so the effect is small but correct and grows with steepness.

Correction to the original plan: the Stokes **vertical** term does not change
the upwind/downwind *slope* ratio — `cos 2θ` vanishes exactly at the linear
slope's inflection points, so the steepest faces stay symmetric.  That ratio
is the signature of the *horizontal* displacement (choppiness, `x→x+D(x)`),
not H2.  The right measures are elevation skewness and crest/trough amplitude
ratio; pxprobe `waveAsymmetry()` now reports both alongside the (choppiness)
slope ratio.

### Spectral sky aureole (G6) — 2026-09-01

The aerosol (Mie) forward lobe gains its Ångström wavelength dependence: a
per-channel asymmetry `g` (red forward-scatters sharpest, blue widest) so the
circumsolar aureole is red at the core and blue at the rim.  `P.spectralSky`
(0..1, default 0.6) scales it — the sky-side counterpart of the water's
chromatic refraction (`P.dispersion`).

A/B (640×360, SwiftShader) — `skySpectral()` bins sky HDR R/B by angular
distance from the sun:

| scene | spectral | core R/B | rim R/B | core/rim |
|---|---:|---:|---:|---:|
| sun-gaze (clear, sun 17°) | 0 | 0.975 | 0.739 | 1.319 |
| sun-gaze (clear, sun 17°) | 0.6 | 1.380 | 0.736 | 1.875 |
| golden-hour (clouds, sun 5.5°) | 0 | 1.987 | 1.327 | 1.497 |
| golden-hour (clouds, sun 5.5°) | 0.6 | 2.309 | 1.322 | 1.746 |

The core reddens **+41%** (clear) / **+16%** (cloudy) in R/B while the
Rayleigh blue rim is unchanged (±0.3%) and the frame luminance is bit-stable
(Y p50 0.411→0.411) — a pure chromatic, energy-preserving shift: 0 browser
errors, 0.00% clipped.

### Persistent shore swash (G13) — 2026-09-02

The receding surf now leaves a persistent record: a world-space grid fixed
around the island (`SHORE_N`², `SHORE_SIZE` m) recharges to 1 where the
surface covers the swash band and decays with two time constants —
**channel R ≈ 6 s** (foam trail, read by `surface.js`) and **channel G ≈ 30 s**
(wet sand, read by `terrain.js`).  Both are sampled in the *vertex* shaders,
so the fragment shader stays at 15 of 16 texture units.  `P.shoreFoam`
(0..2) scales the visible trail, `P.shoreDecay` (0.25..4×) speeds drying.

Sampled in the *vertex* shaders to respect the fragment-sampler budget and
validated on `shore` (640×360, SwiftShader, frame 48 ≈ 0.8 s of runup):

- swash-memory grid: **4.28%** of cells carry memory (max 1.0) — the
  waterline band is being recorded.
- trail A/B (`?shore=0` vs `?shore=1`): +**175** total foam (Σ alpha), 1037 px
  touched, max +0.73 — the receding foam band appears above the waterline.
- decay constants (harness, numeric): `R(6 s)=e⁻¹`, `G(30 s)=e⁻¹`, and
  `G(6 s)=0.819` — the sand outlasts the foam 5×.
- 152 harness checks all pass; GLSL lint 0 errors; sampler budget ok
  (fragment ≤ 16).

Implementation note: the swash grid is **FloatType** (not HalfFloat) — SwiftShader
`readRenderTargetPixels` returns zeros for RGBA16F, which silently blanked the
probe readback.  Float32 linear sampling is already required app-wide
(`OES_texture_float_linear` is requested at boot), so the cost is unchanged
semantics, +4 MB per 512² buffer.

### Multi-realization Component Registry (`backends.js`) — 2026-09-03

All planned visual components are unified under `defineComponent`:
- `water`: `fft` (WebGL2), `gerstner` (analytical), `webgpu` (compute)
- `clouds`: `raymarch` (3D volume)
- `tonemap`: `neutral`, `aces`, `agx`
- `fog`: `raymarch` (half-res 3D volume), `analytical` ($O(1)$ closed-form height-integrated Beer-Lambert), `off`
- `sky`: `twoscatter` (2-scatter + Ångström spectral Mie aureole, G6), `preetham` (1-scatter)

Validated: 159 harness checks pass across all component switches; zero runtime errors.

## Targets for later phases

- Final daylight clipping: <0.5% excluding the geometric solar disc.
- Foam coverage at U10≈10.5 m/s: 1.2–1.8% of valid water pixels.
- Reflected/cloud directional registration: ≤1 environment angular texel
  (current canonical result: 0.274).
- Exact dielectric Fresnel: numerical error <1e-4 against the analytic curve.
- H2 elevation skewness: >0 and growing with h2 (ensemble, CPU mirror);
  crest/trough amplitude ratio >1.  (Not the slope ratio — that is
  choppiness, see the H2 section.)
- Atmospheric transmittance: compare RGB against the shared Rayleigh/Mie LUT,
  not a hand-tuned horizon colour.
- Golden regression defaults: RMSE ≤0.02, p95 ΔE2000 ≤2, SSIM ≥0.99; tighter
  same-GPU gates may be introduced after baseline promotion.
