/* ══════════════════════════════════════════════════════════════════════
   CONFIGURATION — resolution, cascades, feature toggles, quality knobs
   ══════════════════════════════════════════════════════════════════════ */
export const QS = new URLSearchParams(location.search);
export const REPRO_MODE = QS.get('repro') === '1';
export const IS_PHONE = matchMedia('(pointer: coarse)').matches || innerWidth <= 820;

export const N     = [128, 256, 512, 1024].includes(+QS.get('n')) ? +QS.get('n') : (IS_PHONE ? 256 : 512);
export const LOG2N = Math.round(Math.log2(N));
export const CASC   = 3;                                   // number of spectral cascades
export const CASC_L = [768.0, 121.0, 19.0];                // tile size (m) per cascade
// spectral band boundaries so cascades partition k-space without overlap
const BOUND = [2 * Math.PI * 6.0 / CASC_L[1], 2 * Math.PI * 6.0 / CASC_L[2]];
export const CUT_LO = [0.0001, BOUND[0], BOUND[1]];
export const CUT_HI = [BOUND[0], BOUND[1], 9999.0];

export const TERRAIN_SIZE = 2400.0;   // world extent of the island / seabed patch
export const TERRAIN_RES  = 768;      // heightfield resolution (mesh + lookup texture)

export const OCEAN_RMIN = 1.5, OCEAN_RMAX = 24000;

/* interactive ripple simulation (2-D damped wave equation on the GPU) */
export const RIP_N    = IS_PHONE ? 256 : 512;   // ripple grid resolution
export const RIP_SIZE = 170.0;                  // ripple domain extent (m), follows the camera

/* persistent shore-swash memory (G13): a camera-following world-space grid
   that records how recently each patch of the swash zone was covered by
   water.  It recharges to 1 where the surface currently covers the beach and
   decays — channel R (fast) leaves the foam trail, channel G (slow) dries
   the sand.  Sampled in the VERTEX shaders (surface.js + terrain.js) so it
   costs no fragment texture unit. */
export const SHORE_N    = IS_PHONE ? 256 : 512; // swash memory resolution
export const SHORE_SIZE = 900.0;                // swash memory extent (m), fixed around the island

/* ── F : feature toggles — every component can be switched off at runtime.
        Disabling a feature skips its GPU passes entirely (not just hides it). */
export const F = {
  waves:     true,          // spectral FFT animation (off → frozen surface, sim paused)
  ripples:   true,          // interactive ripple layer (rain / splashes)
  foam:      true,          // Jacobian foam sim + shading
  swell2:    true,          // secondary swell system in the spectrum
  island:    true,          // procedural island + seabed (off → infinite open ocean)
  buoys:     true,          // GPU-buoyancy buoys
  boat:      true,          // circling boat with analytic Kelvin wake
  birds:     true,          // procedural seabird flock (day only)
  audio:     true,          // procedural sound: wind / sea / surf / rain
  ssr:       !IS_PHONE,     // screen-space reflections
  sss:       true,          // subsurface scattering through crests
  refraction:true,          // screen-space refraction + absorption
  glitter:   true,          // GGX sun specular
  caustics:  true,          // wave-derived caustics on the seabed (needs island)
  godRays:   true,          // underwater light shafts
  bloom:     true,          // bloom post-pass
  vignette:  true,          // vignette + grain in the composite
  snow:      true,          // precipitation phase follows P.airTemp (app/weather.js, Dai 2008)
  lightning: true,          // convective-rain lightning flashes + thunder cue (app/weather.js)
  probe:     true,          // GPU water-height probe (underwater detection)
  sky:       true,          // analytic sky (off → simple gradient, cheaper)
  starsCat:  true,          // real stars: Yale catalog + analytic bright ones
  starsProc: false,         // procedural star layer (extra faint fill)
  taa:       true,          // temporal antialiasing (jitter + history)
  spray:     true           // wind-torn spray particles off breaking crests
};

/* ── B : backends — active implementation of each switchable component.
        Registry: src/app/backends.js; persisted with P/F/Q (persist.js). */
export const B = {
  /* Neutral keeps the hue and texture of very bright sunlit water instead
     of driving most of the frame to ACES white. */
  tonemap: 'neutral', // neutral | aces | agx | reinhard (post/tonemap)
  clouds:  'raymarch',// physical volumetric layer in every quality mode
  water:   'fft',     // fft | gerstner | webgpu
  fog:     'raymarch',// raymarch | analytical | off
  sky:     'twoscatter'// twoscatter | preetham
};

/* Geometry of the volumetric atmosphere, metres.  Only the vertical
   interval is finite: the density field is infinite in XZ, so there are no
   box side-walls to become visible as a square in the sky. `halfXZ` is only
   the radius covered by the camera-following ground shadow map. */
export const CLOUD_SLAB = {
  halfXZ: 6000,
  base: 620,
  height: 1080,
  maxDistance: 16000
};

/* ── ISL : procedural island generator — seeded, rebuildable at runtime */
export const ISL = {
  /* 'tropical' is the shipped default: a low coral cay in a broad turquoise
     lagoon ringed by pale reef-limestone, white sand, dense green canopy.
     'island' | 'atoll' | 'archipelago' are the other procedural shapes. */
  type: 'tropical',     // 'tropical' | 'island' | 'atoll' | 'archipelago'
  seed: 1337,
  size: 1.0,            // feature radius scale 0.5..1.6
  height: 1.0,          // relief scale 0.3..2
  rough: 1.0,           // coastline irregularity / domain warp 0..2
  lagoon: 7.0,          // atoll / tropical: lagoon depth (m)
  reef: 1.0             // atoll ring density / island fringing reef 0..1.5
};

/* ── Q : quality knobs — continuous / stepped controls, hot-swappable. */
export const Q = {
  /* Native resolution + TAA is visibly cleaner per millisecond than the old
     1.5× supersample default (2.25× as many shaded pixels). */
  scale:      1.0,                    // render scale (supersampling ↔ upscale)
  auto:       false,                  // auto-quality: adapt scale to hold target fps
  targetFps:  60,                     // auto-quality target
  simRate:    0,                      // FFT sim updates per second (0 = every frame)
  fftInterleave: true,                // cascade 0 IFFT every other frame (invisible)
  gerstner:   false,                  // analytic Gerstner sum instead of FFT (weak GPUs)
  cascades:   3,                      // active cascades 1..3 (3 = full detail)
  ssrSteps:   40,                     // SSR ray-march steps 8..64
  cloudSteps: IS_PHONE ? 32 : 48,     // temporal volumetric ray-march steps
  fogSteps:   IS_PHONE ? 32 : 48,     // low-fog screen-space ray-march steps
  bloomLevels:5,                      // bloom mip chain depth 1..5
  meshRings:  IS_PHONE ? 320 : 480,   // ocean grid rings
  meshSegs:   IS_PHONE ? 480 : 720,   // ocean grid segments
  anisotropy: 1
};

/* ── ASTRO : real celestial mechanics (sun + moon from lat/lon/time) ── */
export const ASTRO = {
  enabled: false,        // on → sunElev/sunAzim/moonPhase are computed, not sliders
  lat: 35.23,            // observer latitude, °N
  lon: -80.84,           // observer longitude, °E (negative = west)
  dateISO: new Date().toISOString().slice(0, 10),
  timeH: 12.0,           // local solar time, hours 0..24
  speed: 0               // time-lapse: simulated seconds per real second
};

/* ── C : camera behaviour ────────────────────────────────────────────── */
export const C = {
  mode: 'fly',            // 'fly' | 'orbit'
  fov: 50,
  sensitivity: 1.0,       // look sensitivity multiplier
  inertia: 0.12,          // smoothing time-constant (s), 0 = instant
  invertY: false,
  speed: 26,              // base fly speed m/s
  boost: 3.2,             // Shift multiplier
  collide: true,          // keep the camera out of the water unless diving
  orbitDist: 60, orbitMinD: 4, orbitMaxD: 4000
};

/* ── P : physical / visual parameters ────────────────────────────────── */
export const P = {
  // spectrum (JONSWAP + TMA + Donelan-Banner spreading, gravity-capillary dispersion)
  /* When true, the dependent weather quantities (spray, foam coverage,
     visibility, rain ripple energy) are DERIVED from wind + fetch + rain by
     ocean/weather.js instead of being set independently. Off by default so
     existing presets and hand-authored looks behave exactly as before; the
     UI exposes it as «Связная погода». See docs/WEATHER-2026-09-04.md. */
  weatherCoupled: false,
  /* Marine thermodynamics — the causes sea fog derives from (ocean/seafog.js).
     Defaults are a mild temperate coast: 17 °C air at 75% RH over a 16 °C sea,
     which sits just short of saturation and therefore renders clear.
     ONE air temperature serves both sea fog (dew point) and precipitation
     phase (app/weather.js, Dai 2008) — it is the same 2 m air. */
  airTemp: 17.0, humidity: 75.0, seaTemp: 16.0,
  // measured auto-exposure (app/exposure.js): log-average luminance metering
  // on top of the solar-elevation heuristic; key = mid-grey target multiplier
  autoExposure: true, autoExposureKey: 1.0,
  windSpeed: 11.0, windDir: 38.0, fetch: 210.0 /*km*/, depth: 420.0,
  swell: 0.72, spread: 0.62, shortWaves: 0.0075, amplitude: 1.0, choppiness: 1.30,
  h2Strength: 1.0, timeScale: 1.0,
  // independent secondary swell (crossed sea)
  swellHs: 0.9, swellPeriod: 11.5, swellDir: 305.0, swellSpread: 0.16,
  // foam
  foamThreshold: 0.71, foamStrength: 1.05, foamDecay: 1.0, foamAmount: 0.90,
  foamDrift: 1.0, shoreWidth: 2.6, surf: 1.0, sprayAmount: 1.0, marineSnow: 0.6,
  // persistent shoreline (G13): foam trail left by the receding swash + the
  // wet sand that dries over time (see ocean/shore.js for the time constants)
  shoreFoam: 1.0, shoreDecay: 1.0,
  boatSpeed: 7.0, wakeAmp: 1.0,
  // interaction (ripple physics)
  // weather (app/weather.js): rain rate in mm/h liquid equivalent (WMO
  // classes: drizzle < 0.5, light < 2.5, moderate < 10, heavy < 50, violent
  // ≥ 50).  P.airTemp (declared above with the sea-fog thermodynamics)
  // sets the rain/snow phase and snow wetness.
  rain: 0.0,
  splashStrength: 1.4, rippleAmp: 1.0, rainbowGain: 1.0, wetLens: 1.0,
  volume: 0.7,
  // sky / sun
  sunElev: 17.0, sunAzim: 128.0, turbidity: 2.7, rayleigh: 1.9,
  mie: 0.0075, mieG: 0.80, sunPower: 2.2, skyGain: 1.0, cloudCover: 0.28,
  // spectral sky (G6): Ångström wavelength dependence of the aerosol forward
  // lobe → red core / blue rim on the circumsolar aureole.  The sky-side
  // counterpart of the water's chromatic refraction (`dispersion`, below).
  spectralSky: 0.6,
  fog: 0.45, fogFalloff: 6.0, haze: 1.0,
  nightAmount: 1.0, moonPhase: 1.0, starsCatGain: 1.0, starsProcGain: 1.0,
  eyeAdapt: true, purkinje: 0.7,
  // measured auto-exposure (app/exposure.js): log-average luminance metering
  // on top of the solar-elevation heuristic; key = mid-grey target multiplier
  autoExposure: true, autoExposureKey: 1.0,
  // water optics — clear tropical water: low red absorption (red is
  // absorbed first in the visible band) and a bright blue-green scatter that
  // makes shallow white sand glow turquoise and deep water stay blue.
  clarity: 1.0, absorbR: 0.34, absorbG: 0.085, absorbB: 0.048,
  scatter: '#0e6f83', sssStrength: 1.5, refract: 0.55, dispersion: 0.6,
  // render — calibrated for Neutral tonemapping; adaptation is applied on top
  exposure: 0.82, bloom: 0.18, godRays: 0.85, glitter: 1.0,
  wire: false
};

/* Calibration point of the unified solar factor E0 (= P.sunPower × twilight
   visibility, see sky.js).  Keeping the ratio at one for the shipped value
   lets the absolute direct light be reduced without changing atmospheric
   colour ratios. */
export const SUN_POWER_REF = 2.2;

export const PRESETS = {
  'Тропический остров': { windSpeed: 5.5, fetch: 90, swell: 0.95, choppiness: 0.95, amplitude: 0.9,
    swellHs: 0.5, swellPeriod: 14, sunElev: 56, sunAzim: 150, turbidity: 2.0, clarity: 2.0,
    cloudCover: 0.12, foamAmount: 0.4, absorbR: 0.30, absorbG: 0.05, absorbB: 0.022,
    scatter: '#19b7c8', exposure: 0.86, bloom: 0.22, swellSpread: 0.5, shortWaves: 0.004,
    fog: 0.2, haze: 0.5, rain: 0,
    /* the turquoise lagoon needs the island's white sand to show through,
       so refraction + low red absorption do the work (no extra foam). */
    surf: 0.9, sssStrength: 1.4 },
  'Golden hour': { windSpeed: 10.5, fetch: 230, swell: 0.7, choppiness: 1.3, amplitude: 1.0,
    swellHs: 1.1, swellPeriod: 11, sunElev: 5.5, sunAzim: 118, turbidity: 3.4, rayleigh: 2.4,
    cloudCover: 0.42, clarity: 1.0, foamAmount: 0.85, scatter: '#0d5560', exposure: 0.90, bloom: 0.24 },
  'Закат': { windSpeed: 7.5, fetch: 190, swell: 0.65, choppiness: 1.2, amplitude: 1.0,
    swellHs: 0.9, swellPeriod: 12, sunElev: -1.5, sunAzim: 270, turbidity: 4.2, rayleigh: 2.7,
    cloudCover: 0.38, clarity: 0.95, fog: 0.85, foamAmount: 0.7, scatter: '#0c4a55',
    exposure: 0.78, bloom: 0.26 },
  'Рассвет': { windSpeed: 5.5, fetch: 150, swell: 0.8, choppiness: 1.05, amplitude: 0.95,
    swellHs: 0.55, swellPeriod: 14, sunElev: 2.8, sunAzim: 92, turbidity: 3.6, rayleigh: 2.5,
    cloudCover: 0.26, clarity: 1.25, fog: 0.85, foamAmount: 0.45, scatter: '#0e6270',
    exposure: 0.88, bloom: 0.22 },
  'Open storm': { windSpeed: 24, fetch: 700, depth: 1500, swell: 0.35, spread: 0.85,
    swellHs: 2.6, swellPeriod: 14, swellDir: 250, choppiness: 1.75, amplitude: 1.15,
    sunElev: 26, turbidity: 7.5, rayleigh: 1.1, clarity: 0.55, cloudCover: 0.8, foamAmount: 1.5,
    foamThreshold: 0.65, foamStrength: 1.0, foamDecay: 0.67, scatter: '#124049', exposure: 0.74, bloom: 0.16 },
  'Glass morning': { windSpeed: 3.2, fetch: 60, swell: 0.95, choppiness: 0.8, amplitude: 0.9,
    swellHs: 0.35, swellPeriod: 15, sunElev: 11, sunAzim: 96, turbidity: 2.0, rayleigh: 2.6,
    cloudCover: 0.08, clarity: 2.0, foamAmount: 0.25, scatter: '#0f6b78', exposure: 0.86, bloom: 0.20 },
  'Monsoon rain': { windSpeed: 15, fetch: 320, swell: 0.5, spread: 0.7, choppiness: 1.5,
    amplitude: 1.05, swellHs: 1.4, swellPeriod: 10, rain: 30, airTemp: 27, sunElev: 33, turbidity: 9.5,  /* 30 mm/h: WMO 'heavy', a real monsoon cell */
    rayleigh: 0.8, clarity: 0.7, cloudCover: 0.95, foamAmount: 1.1, scatter: '#0e4750', exposure: 0.76, bloom: 0.14 },
  'Moonlit night': { windSpeed: 7.5, fetch: 180, swell: 0.8, choppiness: 1.1, amplitude: 1.0,
    swellHs: 0.7, swellPeriod: 12, sunElev: -12, sunAzim: 128, turbidity: 2.0, rayleigh: 2.2,
    cloudCover: 0.12, moonPhase: 1.0, nightAmount: 1.0, clarity: 1.2, foamAmount: 0.5,
    scatter: '#0a3540', exposure: 0.95, bloom: 0.16, glitter: 1.4 },
  'Регата': { windSpeed: 9, fetch: 200, swell: 0.75, choppiness: 1.25, amplitude: 1.0,
    swellHs: 0.8, swellPeriod: 12, sunElev: 38, sunAzim: 140, turbidity: 2.6, rayleigh: 2.0,
    cloudCover: 0.30, clarity: 1.4, foamAmount: 0.8, boatSpeed: 13, wakeAmp: 1.4,
    sprayAmount: 1.3, scatter: '#106a76', exposure: 0.84, bloom: 0.18, rain: 0 }
};

/* quality presets: one click → coherent set of F/Q switches */
export const QUALITY_PRESETS = {
  'Минимум': {
    Q: { scale: 0.6, simRate: 30, cascades: 2, ssrSteps: 12, cloudSteps: 24, fogSteps: 24, bloomLevels: 2, meshRings: 200, meshSegs: 320, gerstner: true },
    F: { ssr: false, godRays: false, bloom: false, vignette: false, sss: false, caustics: false }
  },
  'Баланс': {
    Q: { scale: 1.0, simRate: 0, cascades: 3, ssrSteps: 24, cloudSteps: 36, fogSteps: 40, bloomLevels: 4, meshRings: 360, meshSegs: 540, gerstner: false },
    F: { ssr: !IS_PHONE, godRays: true, bloom: true, vignette: true, sss: true, caustics: true }
  },
  'Максимум': {
    Q: { scale: 1.5, simRate: 0, cascades: 3, ssrSteps: 56, cloudSteps: 56, fogSteps: 64, bloomLevels: 5, meshRings: 560, meshSegs: 840, gerstner: false },
    F: { ssr: true, godRays: true, bloom: true, vignette: true, sss: true, caustics: true }
  }
};
