/* ══════════════════════════════════════════════════════════════════════
   SUN / SKY — Preetham analytic model, CPU-side derived uniforms + dome
   ══════════════════════════════════════════════════════════════════════ */
import * as THREE from 'three';
import { P, F, ASTRO, SUN_POWER_REF, CLOUD_SLAB, REPRO_MODE, B } from './config.js';
import { astroNow, starMatrix, planetPositions, astroDate } from './astro.js';
import { buildStarLUT } from './stars.js';
import { GL_HEAD, GL_SKY } from './shaders/chunks.js';
import { defineComponent } from './app/backends.js';
import { WX } from './app/weather.js';

defineComponent('sky', {
  twoscatter: { label: '2-Scatter + Спектр (G6)' },
  preetham:   { label: 'Preetham (1-scatter)' }
}, () => {});

export const SUN = {
  dir:   new THREE.Vector3(0, 1, 0),
  betaR: new THREE.Vector3(),
  betaM: new THREE.Vector3(),
  E: 1000, color: new THREE.Vector3(1, 1, 1),
  /* unified direct-sun factor E0 = P.sunPower × twilight visibility,
     normalized by SUN_POWER_REF (see config.js). One scalar drives the
     water tint (SUN.color), cloud sun strength and — via uE0 — the sky
     in-scatter, so sun position and the «Сила солнца» slider move all
     components in lockstep. */
  E0: 1,
  /* Civil-twilight in-scatter energy: the sky is still fed by tangent
     sunlight after the disc sets (peak just below the horizon, gone by
     -8°). Carried separately because E0 collapses to zero with the disc. */
  twilightE: 0,
  /* Chromaticity of the tangent twilight light (orange at the horizon,
     deepening toward red as the sun sinks).  A sun below the horizon has
     zero direct colour, so the afterglow sky band and the marine fog bank
     borrow this spectrum instead. */
  twilightColor: new THREE.Vector3(1.0, 0.34, 0.14),
  /* Scalar intensity of that twilight source, in SUN.color radiance units
     (dimmed relative to the noon disc). */
  twilightI: 0,
  /* Spectral source terms retained separately from the active directional
     light. `solarColor` drives the photosphere; `cloudColor` is direct
     sunlight after the slightly shorter path to the cloud layer. */
  solarColor: new THREE.Vector3(1, 1, 1),
  cloudColor: new THREE.Vector3(1, 1, 1),
  /* night state */
  night: 0,                                  // 0 day … 1 deep night
  moonDir: new THREE.Vector3(0, 1, 0),
  moonColor: new THREE.Vector3(0, 0, 0),     // shading light from the moon
  trueDir: new THREE.Vector3(0, 1, 0)        // real sun dir, no moon crossfade
};
const MIE_K = [0.686, 0.678, 0.666];
const MIE_CONST = 1.8399918514433978e14;
const SIMPLE_RAYLEIGH = [0.0005 / 94, 0.0005 / 40, 0.0005 / 18];
/* Remaining exponential atmospheric columns above the cloud density centre. */
const CLOUD_MEAN_Y = CLOUD_SLAB.base + CLOUD_SLAB.height*0.5;
const CLOUD_RAYLEIGH_COLUMN = 8.4e3 * Math.exp(-CLOUD_MEAN_Y/8.4e3);
const CLOUD_MIE_COLUMN = 1.25e3 * Math.exp(-CLOUD_MEAN_Y/1.25e3);

/* Lowest solar elevation the renderer is coherent at.

   Below roughly -15° the subsystems stop agreeing: SUN.night has already
   saturated to 1.0 at -8.5°, the eye adaptation in uniformSync reaches full
   night at -15° (`smoothstep(-15, 12, elev)`), but the Mie term is driven by
   turbidity alone and keeps painting a lit, orange sky with a visible solar
   disc. The result is a frame lit as dusk and metered as night — an orange
   haze over everything that reads as a dust storm (reported by a user at
   -29°, with the sun disc still drawn well below the horizon).

   The real fix is to make the sky itself extinguish the disc and the Mie
   glow continuously with depth below the horizon; until that is done, clamp
   here so a preset, a restored session or a stale slider cannot reach the
   incoherent region. Clamped in updateSun rather than only in the UI because
   the UI bound is advisory — P is also written by presets and persistence. */
export const SUN_ELEV_MIN = -15.0;

export function updateSun(){
  /* real ephemeris drives the sliders when ASTRO is on */
  if (ASTRO.enabled){
    P.sunElev = astroNow.sunEl;
    P.sunAzim = astroNow.sunAz;
    P.moonPhase = astroNow.moonPhase;
  }
  /* Real ephemerides legitimately put the sun at -60° at local midnight, and
     that is fine: with ASTRO on, the night path (moon, stars, Purkinje) is
     what should be showing. The clamp exists for the MANUAL slider, where a
     value past the coherent range produces the dust-storm frame. */
  if (!ASTRO.enabled && P.sunElev < SUN_ELEV_MIN) P.sunElev = SUN_ELEV_MIN;
  const el = P.sunElev * Math.PI / 180, az = P.sunAzim * Math.PI / 180;
  SUN.dir.set(Math.cos(el) * Math.cos(az), Math.sin(el), Math.cos(el) * Math.sin(az)).normalize();
  SUN.trueDir.copy(SUN.dir);                 // kept before any moon crossfade

  const fade = 1.0 - Math.min(1, Math.max(0, 1.0 - Math.exp(SUN.dir.y)));
  const rc   = P.rayleigh - (1.0 - fade);
  SUN.betaR.set(SIMPLE_RAYLEIGH[0] * rc, SIMPLE_RAYLEIGH[1] * rc, SIMPLE_RAYLEIGH[2] * rc);
  const mc = 0.434 * ((0.2 * P.turbidity) * 10e-18) * MIE_CONST * P.mie;
  SUN.betaM.set(mc * MIE_K[0], mc * MIE_K[1], mc * MIE_K[2]);

  const cutoff = Math.PI / 1.95, steep = 1.5, EE = 1000.0;
  const cz = Math.min(1, Math.max(-1, SUN.dir.y));
  SUN.E = EE * Math.max(0, 1.0 - Math.exp(-((cutoff - Math.acos(cz)) / steep)));

  // direct-sun transmittance along the slant path → warm colour at low elevation
  const zen = Math.acos(Math.max(0, cz));
  const inv = 1.0 / (Math.cos(zen) + 0.15 * Math.pow(Math.max(93.885 - zen * 180 / Math.PI, 1e-3), -1.253));
  const bR = [SUN.betaR.x, SUN.betaR.y, SUN.betaR.z], bM = [SUN.betaM.x, SUN.betaM.y, SUN.betaM.z];
  const fx = bR.map((b, i) => Math.exp(-(b * 8.4e3 + bM[i] * 1.25e3) * inv));
  /* direct sun vanishes once the disc is below the horizon: full strength
     above +2°, smooth fade through refraction band, zero below ~-0.6° */
  const t = Math.min(1, Math.max(0, (SUN.dir.y + 0.010) / 0.045));
  const vis = t * t * (3 - 2 * t);
  SUN.color.set(fx[0], fx[1], fx[2]).multiplyScalar(P.sunPower * vis);
  /* direct sun through the rain column between the cloud base and the sea
     (app/weather.js sunDim = exp(−β_rain·L), L = 620 m / sin h): under a
     10 mm/h shaft at 40° only 22 % of the beam reaches the water.  Only
     the sea-level beam: the cloud tops above the shaft stay fully lit. */
  SUN.color.multiplyScalar(WX.sunDim);
  /* Lightning lights the SEA and the hull too, not only the sky dome: a
     return stroke radiates ~10⁹–10¹⁰ W optical (Uman 1987; Guo & Krider
     1982: peak ~2e9 W in 0.4–1.1 µm), which at 3 km is an irradiance of
     ~20–200 W/m² — comparable to a heavily overcast noon (the sun under a
     10 mm/h shaft delivers ~1000·sunDim ≈ 200 W/m²).  The direct beam
     comes from the flash direction, so the lift is applied to SUN.color
     (read by reference by water, hull, buoys, spray, fog) scaled by how
     much of the flash's horizon lobe faces the sun's own azimuth — a
     cheap stand-in for a second directional light: +2.5× at full flash,
     the same gain Океанос (01a068a2) measured as a coherent visible
     stroke (LDR Y50 0.54 → 0.68).  The IBL cubes pick it up through the
     forced refresh in main.js. */
  if (WX.flash > 1e-4) SUN.color.multiplyScalar(1.0 + WX.flash * 2.5 * (0.4 + 0.6 * WX.sunDim));
  /* Relative source radiance for the geometric disc. Horizon clipping is
     applied per fragment, so visibility is deliberately not baked in here. */
  SUN.solarColor.set(fx[0], fx[1], fx[2]).multiplyScalar(P.sunPower / SUN_POWER_REF);
  /* Evaluate the remaining Rayleigh (8.4 km scale height) and aerosol
     (1.25 km) columns above the cloud centre separately. This preserves
     wavelength-aware sunset reddening without extinction work in the march. */
  const cfx = bR.map((b, i) => Math.exp(-(b*CLOUD_RAYLEIGH_COLUMN
                                        + bM[i]*CLOUD_MIE_COLUMN)*inv));
  SUN.cloudColor.set(cfx[0], cfx[1], cfx[2])
                .multiplyScalar(P.sunPower * vis / SUN_POWER_REF);
  SUN.E0 = (P.sunPower * vis) / SUN_POWER_REF;   // unified E0 (1.0 at default)

  /* Civil-twilight afterglow energy.  Once the disc visibility collapses
     below the horizon the single-scatter term loses its source, leaving only
     the neutral L0 floor — the sky goes grey exactly at the moment it should
     turn warmest.  Feed the in-scatter a decaying tangent-sunlight energy:
     ramping up from +2°, peaking just under the horizon, gone by -8°. */
  {
    const el = P.sunElev;
    const ss = (a, b, x) => { const t = Math.min(1, Math.max(0, (x - a) / (b - a))); return t * t * (3 - 2 * t); };
    const twUp   = 1.0 - ss(-1.0, 2.0, el);   // 0 at +2° → 1 at -1°
    const twDown = ss(-8.0, -1.0, el);        // 0 at -8° → 1 at -1°
    SUN.twilightE = 4.0 * twUp * twDown * (P.sunPower / SUN_POWER_REF);
    /* Chromaticity of the tangent light: warm orange at the horizon,
       deepening toward red as the sun sinks deeper below it. */
    const depth = Math.min(1, Math.max(0, -el / 8.0));  // 0 at 0° → 1 at -8°
    const tg = 0.34 - 0.20 * depth;
    const tb = 0.15 - 0.10 * depth;
    SUN.twilightColor.set(1.0, tg, tb);
    /* Intensity in SUN.color units: the afterglow is a few tenths of the
       direct-disc radiance, falling to zero through civil twilight. */
    SUN.twilightI = 0.20 * twUp * twDown * P.sunPower;
  }

  /* ── night factor: fades in as the sun sinks through twilight ─────── */
  const tw = Math.min(1, Math.max(0, (-P.sunElev - 0.5) / 8.0));   // 0 at -0.5°, 1 at -8.5°
  SUN.night = tw * tw * (3 - 2 * tw) * P.nightAmount;

  if (ASTRO.enabled){
    /* real ephemeris: the moon is where it actually is */
    const mEl = astroNow.moonEl * Math.PI / 180, mAz = astroNow.moonAz * Math.PI / 180;
    SUN.moonDir.set(Math.cos(mEl) * Math.cos(mAz), Math.sin(mEl), Math.cos(mEl) * Math.sin(mAz)).normalize();
  } else {
    /* stylised: moon rises opposite the sun, then sinks toward the horizon
       as the night deepens.  The old mapping ((-el)*0.9 + 0.35) kept the
       full moon at 20–33° all night — plausible astronomically, but a high
       moon's glitter path is geometrically squeezed under the viewer (the
       path ends at ≈ h/tan(elev) ≈ 1.3 camera heights for 31°) and the
       classic lunar road across the water never forms.  This arc gives
       ≈27° at dusk and ≈11° at full night (−12°), where the rough GGX wings
       (α_eff ≈ 0.09 at 7.5 m/s) stretch the path across the lower third of
       the frame — compare the moon-road photographs in Minnaert, "Light
       and Colour in the Open Air", §13: the road is longest and brightest
       for a moon under ~15°.  Found by 01a068a6 5ab6bca, adopted through
       01a068a2 955e4d0; verified here with a night capture before/after
       (docs/CROSS-REVIEW §6.3). */
    const mEl = Math.max(0.09, Math.min(1.1, 0.42 + el * 1.1));
    const mAz = az + Math.PI;
    SUN.moonDir.set(Math.cos(mEl) * Math.cos(mAz), Math.sin(mEl), Math.cos(mEl) * Math.sin(mAz)).normalize();
  }

  /* moonlight: cool dim directional light, scaled by phase and night;
     zero when the moon itself is below the horizon.
     0.045 gave a physically "correct" but invisible sea: the full-moon
     irradiance is ~1/400 000 of the sun's (0.25 lx vs 100 klx), and after
     the night exposure the GGX WINGS of the lunar lobe — where the path
     energy lives — sat ~30× under the water's ambient floor, so the night
     frame had no glitter path at all (capture before: water p50 0.045,
     no road).  0.42 puts the wing radiance just above that floor; the
     display cannot show the true dynamic range anyway.
     BUT 0.42 (the value 01a068a2/01a068a6 ship) is applied through
     SUN.color to EVERY water term — in-scatter body, SSS, foam, hull —
     and our night capture showed the consequence: the water body near the
     camera came out at LDR 206/255 while the sky stayed at 0.006, a
     water/sky ratio of 94.  That is a hazy noon, not a moonlit sea.  A real
     moonlit sea body is near-black (Minnaert §13; any long-exposure moon
     photograph): the eye sees the ROAD — specular — and almost nothing of
     the diffuse body, because the body's radiance is albedo (≈2–4 %) ×
     E_moon while the road is Fresnel × L_moon over the GGX wings.
     Calibration by ratio, not by absolute value: in this renderer the
     daytime direct term is sunC ≈ 2.2 against a zenith ambient ≈ 2.0
     (ratio 1.1 standing in for the real E_sun/E_sky ≈ 6); a full moon at
     11° delivers E_moon ≈ 0.25 lx·sin 11°·0.5 (extinction) ≈ 0.025 lx
     against a moonlit-sky E ≈ π·0.003 cd/m² ≈ 0.01 lx, ratio ≈ 2.5 — i.e.
     the moon/sky ratio is ~0.4 of the sun/sky ratio, so the renderer's
     moon direct term should be ~0.4·1.1·zenAmb_night(0.006) ≈ 0.003 in
     sunC units.  0.045 already gives ~0.07 (body 5.6× sky, a compromise
     for the hull, buoys and foam to be readable at all); 0.42 gives 0.7
     and a water body 90× brighter than the sky — a hazy noon, not a moonlit
     sea.  Kept at 0.045 for the diffuse terms; the ROAD, which is what the
     eye actually sees at night, gets its own night gain in the specular
     term (ocean/surface.js moonGain) and the back-lit SSS glow is faded at
     scotopic levels.  Verified by three captures (docs/CROSS-REVIEW §6.3). */
  const phase = ASTRO.enabled ? astroNow.moonPhase : P.moonPhase;
  const moonUp = Math.max(0, Math.min(1, (SUN.moonDir.y + 0.02) * 12));
  const moonI = 0.045 * phase * SUN.night * P.sunPower * moonUp;
  SUN.moonColor.set(0.62 * moonI, 0.74 * moonI, 1.0 * moonI);

  /* while night rules, the shading light becomes the moon.
     Blend by RELATIVE LUMINANCE of the two sources, not by the night
     factor itself: once the sun is below the horizon its colour is
     zero, so the direction must be purely lunar — otherwise the
     glitter path points between the set sun and the moon and shifts
     with 'Глубина ночи' (user-reported bug). */
  if (SUN.night > 0.001){
    const sunL  = 0.2126 * SUN.color.x + 0.7152 * SUN.color.y + 0.0722 * SUN.color.z;
    const moonL = 0.2126 * SUN.moonColor.x + 0.7152 * SUN.moonColor.y + 0.0722 * SUN.moonColor.z;
    const w = moonL / (moonL + sunL + 1e-7);
    SUN.color.lerp(SUN.moonColor, w);
    SUN.dir.lerp(SUN.moonDir, w).normalize();
  }
}
updateSun();

const _starLUT = buildStarLUT();

/* Compact measured lunar surface maps.  At the physical 0.533° apparent
   diameter, 1024×512 is comfortably beyond screen resolution even at 8K.
   Mipmaps suppress shimmer; the elevation map remains linear data. */
const _moonTexel = new THREE.Vector2(1/1024, 1/512);
const _moonColorUrl = new URL('./assets/moon/lroc_color_1k.jpg', import.meta.url).href;
const _moonHeightUrl = new URL('./assets/moon/lola_elevation_1k.jpg', import.meta.url).href;
function moonTexture(url, color, onLoad){
  /* The Node render harness has no image element; a neutral texel keeps its
     module graph headless while real browsers load the measured maps. */
  const canLoadImage = typeof globalThis.document?.createElementNS === 'function';
  const tex = canLoadImage
    ? new THREE.TextureLoader().load(url, loaded => {
        const image = loaded.image;
        if (onLoad && image?.width && image?.height) onLoad(image.width, image.height);
      })
    : new THREE.DataTexture(new Uint8Array([128, 128, 128, 255]), 1, 1,
                            THREE.RGBAFormat, THREE.UnsignedByteType);
  tex.wrapS = THREE.RepeatWrapping;
  tex.wrapT = THREE.ClampToEdgeWrapping;
  tex.minFilter = canLoadImage ? THREE.LinearMipmapLinearFilter : THREE.LinearFilter;
  tex.magFilter = THREE.LinearFilter;
  tex.generateMipmaps = canLoadImage;
  if (!canLoadImage) tex.needsUpdate = true;
  if (color) tex.colorSpace = THREE.SRGBColorSpace;
  return tex;
}
const _moonColorMap = moonTexture(_moonColorUrl, true);
const _moonHeightMap = moonTexture(_moonHeightUrl, false,
  (w, h) => _moonTexel.set(1/w, 1/h));

export const SKY_U = {
  uSunDir:{ value: SUN.dir }, uSolarColor:{ value: SUN.solarColor },
  uBetaR:{ value: SUN.betaR }, uBetaM:{ value: SUN.betaM },
  uSunE:{ value: SUN.E }, uE0:{ value: SUN.E0 }, uTwilightE:{ value: 0 }, uTwilightColor:{ value: SUN.twilightColor }, uMieG:{ value: P.mieG }, uSpectral:{ value: P.spectralSky }, uSkyGain:{ value: P.skyGain },
  uHaze:{ value: 0.0 }, uPrecipExt:{ value: 0.0 }, uRainWet:{ value: 0.0 },
  uFlash:{ value: 0.0 }, uFlashDir:{ value: new THREE.Vector3(0, 0.3, 1) },
  uMultiScatter:{ value: 0.13 }, uMSColor:{ value: new THREE.Vector3(1, 1, 1) },
  uSkySimple:{ value: 0 }, uCloudCover:{ value: 0 }, uCloudTime:{ value: 0 },
  /* volumetric cloud backend (clouds.js) — values driven per frame there */
  uCloudMode:{ value: 0 }, uCloudRef:{ value: 1.0 }, uClHalfXZ:{ value: 6000 },
  uClouds:{ value: null }, uClShadow:{ value: null },
  uSkyEnv:{ value: null }, uSkyEnvReady:{ value: 0 }, uSkyEnvMaxLod:{ value: 0 },
  uMoonDir:{ value: SUN.moonDir }, uNight:{ value: 0 }, uMoonPhase:{ value: 1 },
  uMoonColorMap:{ value: _moonColorMap }, uMoonHeightMap:{ value: _moonHeightMap },
  uMoonTexel:{ value: _moonTexel },
  uStarRot:{ value: new THREE.Matrix3() }, uSunTrue:{ value: SUN.trueDir },
  uStarAtlas:{ value: _starLUT.atlasTex },
  uPlanets:{ value: [new THREE.Vector4(), new THREE.Vector4(), new THREE.Vector4(), new THREE.Vector4()] },
  uStarsCat:{ value: 1 }, uStarsProc:{ value: 0 }, uRainbow:{ value: 0 },
  uViewport:{ value: new THREE.Vector2(1, 1) }, uPixelAngle:{ value: 0.001 }
};
const _sm = new Float64Array(9);
let _planetTimer = 0, _reproPlanetsReady = false;
export function refreshSkyUniforms(skySimple, cloudCover, t){
  updateSun();
  const isPreetham = B.sky === 'preetham';
  SKY_U.uSunE.value = SUN.E;
  SKY_U.uE0.value = SUN.E0;
  SKY_U.uTwilightE.value = SUN.twilightE;
  SKY_U.uTwilightColor.value.copy(SUN.twilightColor);
  SKY_U.uMieG.value = P.mieG;
  SKY_U.uSpectral.value = isPreetham ? 0.0 : P.spectralSky;
  SKY_U.uSkyGain.value = P.skyGain;
  /* Marine haze (sea-salt aerosol + humidity, m^-1): the clear-day base is
     ~9e-5 (~25-40 km visibility, the characteristic hazy marine horizon);
     it triples through twilight as the air cools and fog forms, giving dawn
     and dusk their low golden/grey haze.  P.haze scales the whole profile
     (1 = clear-day reference, 0 = crystal air, up to ~4 = thick haze). */
  {
    const s = P.sunElev;
    const tw = Math.min(1, Math.max(0, 1.0 - Math.abs(s)/8.0));
    SKY_U.uHaze.value = 9.0e-5*P.haze*(1.0 + 2.2*tw*tw*(3.0 - 2.0*tw));
  }
  /* precipitation (app/weather.js): column extinction, ground wetness,
     lightning — all read from the per-frame WX state */
  SKY_U.uPrecipExt.value = WX.extinction;
  SKY_U.uRainWet.value = WX.groundWet;
  SKY_U.uFlash.value = WX.flash;
  SKY_U.uFlashDir.value.set(WX.flashDir[0], WX.flashDir[1], WX.flashDir[2]);
  /* Multiple scattering grows with the slant path (longer at low sun); its
     colour is the chromaticity of the extincted solar spectrum — white at
     noon, orange-red at sunset.  Max-channel normalised so the peak channel
     is 1 and energy is carried by uMultiScatter. */
  if (isPreetham){
    SKY_U.uMultiScatter.value = 0.0;
  } else {
    SKY_U.uMultiScatter.value = 0.13 + 0.09*(1.0 - Math.min(1, Math.abs(P.sunElev)/14.0));
    const m = Math.max(SUN.solarColor.x, SUN.solarColor.y, SUN.solarColor.z, 1e-4);
    SKY_U.uMSColor.value.set(SUN.solarColor.x/m, SUN.solarColor.y/m, SUN.solarColor.z/m);
  }
  SKY_U.uSkySimple.value = skySimple ? 1 : 0;
  SKY_U.uCloudCover.value = cloudCover;
  SKY_U.uCloudTime.value = t;
  SKY_U.uNight.value = SUN.night;
  SKY_U.uMoonPhase.value = P.moonPhase;
  SKY_U.uStarsCat.value = F.starsCat ? P.starsCatGain : 0;
  SKY_U.uStarsProc.value = F.starsProc ? P.starsProcGain : 0;
  /* A bow is direct sunlight refracted by drops, so it cannot exist under a
     closed deck: fade it over the same overcast window clouds.js uses to kill
     the solar disc (cover 0.72 → 0.98) so bow and sun disappear together. */
  const rbOvercast = Math.max(0, Math.min(1, (P.cloudCover - 0.72)/0.26));
  const rbClear = 1.0 - rbOvercast*rbOvercast*(3 - 2*rbOvercast);
  /* Rainbow: the primary bow's radiance is the direct beam scattered by
     drops at 42° — proportional to the liquid water the beam meets
     (LWC ∝ R^0.84, Marshall–Palmer) up to the point the sheet is optically
     thick, which we place at ~10 mm/h (moderate rain; Lee & Fraser "The
     Rainbow Bridge" 2001: bows are brightest in moderate showers, not in
     cloudbursts).  Snow makes no bow (no spherical refractors).  The beam
     that lights the bow comes from BEHIND the observer, through the edge
     of the shaft — about half the slant column an observer under the cell
     sees the sun through — hence √sunDim rather than sunDim. */
  SKY_U.uRainbow.value = Math.min(Math.pow(WX.rain / 10, 0.84), 1) * (1 - WX.snow)
                       * Math.sqrt(WX.sunDim) * P.rainbowGain * rbClear;
  /* celestial orientation: stars wheel with sidereal time */
  const m = starMatrix(_sm);
  SKY_U.uStarRot.value.set(m[0], m[1], m[2], m[3], m[4], m[5], m[6], m[7], m[8]);
  /* planets: cheap Kepler solve, refresh twice a second is plenty */
  const now = performance.now();
  if ((REPRO_MODE && !_reproPlanetsReady) || (!REPRO_MODE && now - _planetTimer > 500)){
    _planetTimer = now;
    _reproPlanetsReady = true;
    const jd = astroDate().getTime() / 86400000 + 2440587.5;
    const pl = planetPositions(jd, ASTRO.lat, ASTRO.lon);
    for (let i = 0; i < 4; i++){
      const p = pl[i], v = SKY_U.uPlanets.value[i];
      if (p.el < -1){ v.w = 0; continue; }
      const elR = p.el * Math.PI / 180, azR = p.az * Math.PI / 180;
      /* az 0=N(+X), 90=E(+Z) → world */
      /* Perceptual point-source radiance.  Astronomical flux spans many
         orders of magnitude; a display cannot, so preserve rank while
         keeping Venus/Jupiter below the bloom-explosion range. */
      const pointRadiance = Math.min(2.8, Math.max(0.025,
        0.11*Math.pow(10, -0.4*p.V)));
      v.set(Math.cos(elR) * Math.cos(azR), Math.sin(elR), Math.cos(elR) * Math.sin(azR),
            pointRadiance);
    }
  }
}
export const mix2 = (...o) => Object.assign({}, ...o);

/* ── sky dome ────────────────────────────────────────────────────────── */
export const skyMat = new THREE.RawShaderMaterial({
  glslVersion: THREE.GLSL3, side: THREE.BackSide, depthWrite: false, depthTest: false,
  uniforms: mix2(SKY_U, { uCamPos:{ value: new THREE.Vector3() },
                          uUnderSky:{ value: 0 }, uUnderBody:{ value: new THREE.Vector3(0.02, 0.14, 0.18) } }),
  vertexShader: `${GL_HEAD}
in vec3 position;
uniform mat4 modelViewMatrix, projectionMatrix, modelMatrix;
out vec3 vW;
void main(){ vW = (modelMatrix*vec4(position,1.0)).xyz;
             gl_Position = projectionMatrix*modelViewMatrix*vec4(position,1.0); }`,
  fragmentShader: `${GL_HEAD}${GL_SKY}
in vec3 vW;
uniform vec3 uCamPos, uUnderBody;
uniform float uUnderSky;
layout(location=0) out vec4 oC;
void main(){
  vec3 dir = normalize(vW - uCamPos);
  /* Seen from below the surface, every ray below the horizon ends in the
     water body, never in the sky.  The ocean grid is finite (24 km) and
     its rim let the bright dome through as a white band at the horizon
     (underwater probe: HDR 2.9–3.9 where depth = far plane). */
  if (uUnderSky > 0.5 && dir.y < 0.02){ oC = vec4(uUnderBody, 1.0); return; }
  vec3 c;
  if (uCloudMode > 0.5){
    /* volumetric backend: cloudless base sky + raymarched buffer.
       T·sky keeps stars/moon in the gaps; scatter adds on top. */
    c = nightSky(skyAmbientC(dir, 0.0), dir);
    /* gl_FragCoord is exact for this render target.  Interpolating projected
       UVs across a low-poly sphere caused the volume texture to fold into a
       visible quadrilateral near the horizon. */
    vec2 skyUv = gl_FragCoord.xy/max(uViewport, vec2(1.0));
    vec4 cb = texture(uClouds, clamp(skyUv, vec2(0.0), vec2(1.0)));
    c = cb.rgb + c*cb.a;
  } else {
    c = skyRadiance(dir);
  }
  oC = vec4(c, 1.0); }`
});
/* Enough tessellation for direction interpolation to stay sub-pixel even at
   a narrow FOV; it is one static background draw and costs little. */
export const skyMesh = new THREE.Mesh(new THREE.SphereGeometry(20000, 96, 64), skyMat);
skyMesh.frustumCulled = false;
skyMesh.renderOrder = -1000;
