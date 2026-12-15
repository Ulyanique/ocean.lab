/* ── per-frame parameter → uniform sync ──────────────────────────────── */
import * as THREE from 'three';
import { P, F, Q, B, CASC } from '../config.js';
import { camera } from '../gfx.js';
import { refreshSkyUniforms, skyMat, SKY_U, SUN } from '../sky.js';
import { terrainMat } from '../terrain.js';
import { buoyMeshes } from '../buoys.js';
import { rippleTexture, ripCenter, ripplesActive } from '../ocean/ripples.js';
import { oceanU, oceanMat } from '../ocean/surface.js';
import { jerlovAt } from '../ocean/jerlov.js';
import { deriveWeather } from '../ocean/weather.js';
import { WX } from './weather.js';
import { rainDampingFactor } from './precip.js';
import { raysPrePass, finalPass } from '../post.js';
import { T } from './targets.js';

/* Shipped absorption defaults (config.js). Used only to detect whether the
   user has hand-authored a water colour, in which case jerlovAt() supplies
   the spectral SHAPE of the clarity change and their hue is preserved. */
const ABSORB_DEFAULT = [0.34, 0.085, 0.048];

/* Last derived weather state, or null when coupling is off. Exposed for the
   HUD and for tools/harness assertions; never written from outside. */
export let WEATHER_STATE = null;

/* Effective values after coupling. Consumers outside this module (the spray
   pool in main.js, the ripple sim) read these instead of P.* so there is a
   single place where "coupled or not" is decided. When coupling is off they
   are exactly the raw P.* values. */
export const WEATHER_OUT = { foamAmount: 0.90, sprayAmount: 1.0, rippleAmp: 1.0 };

const _c = new THREE.Color();
const _viewDir = new THREE.Vector3();
/* the four analytic capillary streaks (angle offset, k, slope) — static */
const _MICRO_B = [0, 0.14, -0.10, Math.PI / 2];
const _MICRO_K = [14.0, 31.4, 62.8, 34.9];
const _MICRO_S = [0.050, 0.034, 0.020, 0.012];
const _MICRO_D = new Float64Array(4), _MICRO_D2 = new Float64Array(4);
let _microAng = NaN, _microCos = 1, _microSin = 0;

/* ── eye adaptation ─────────────────────────────────────────────────────
   This is a gaze-aware photopic/mesopic exposure model rather than the old
   `night ? 3.4 : 1` switch.  It estimates scene illuminance from solar
   elevation, overcast and moonlight, then adds fast pupillary constriction
   when the solar disc is near the optical axis.  Dark recovery is
   intentionally slower, matching the asymmetry of real vision. */
let adaptGain = 1.0, adaptTarget = 1.0, glare = 0.0;
const smoothstep = (a, b, x) => {
  const t = Math.min(1, Math.max(0, (x - a)/(b - a)));
  return t*t*(3 - 2*t);
};
export function eyeAdaptation(dt){
  if (!P.eyeAdapt){ adaptGain = adaptTarget = 1.0; glare = 0.0; return; }

  /* Photopic→scotopic transition tracks real twilight: the eye is still
     substantially light-adapted through civil (−6°) and nautical (−12°)
     twilight, only reaching full dark adaptation near astronomical (−15°).
     The old −5° cutoff treated a just-set sun as "night" and blew out the
     bright post-sunset fog/afterglow band. */
  const day = smoothstep(-15, 12, P.sunElev);
  const overcast = smoothstep(0.58, 0.98, P.cloudCover);
  const daylightTransmission = 1.0 - 0.72*overcast;
  const moonUp = Math.max(0, Math.min(1, SUN.moonDir.y*4.0));
  const moon = SUN.night*P.moonPhase*moonUp;

  /* Clear daylight contracts below the manual exposure; darkness and a
     dense cloud layer recover sensitivity without making night look daylit. */
  const lightTarget = 0.72/Math.sqrt(Math.max(daylightTransmission, 0.20));
  const darkTarget = 2.35 - 0.48*moon;
  adaptTarget = lightTarget*day + darkTarget*(1 - day);

  camera.getWorldDirection(_viewDir);
  const alignment = _viewDir.dot(SUN.trueDir);
  glare = smoothstep(Math.cos(14*Math.PI/180), Math.cos(0.65*Math.PI/180), alignment)
        * smoothstep(-0.6, 2.0, P.sunElev)
        * (1.0 - 0.97*overcast);
  adaptTarget *= 1.0 - 0.78*glare;       // look at sun → ≈4.5× less exposure
  adaptTarget = Math.min(2.6, Math.max(0.16, adaptTarget));

  const rate = adaptTarget < adaptGain ? 3.4 + 9.0*glare : 0.18;
  adaptGain += (adaptTarget - adaptGain)*(1 - Math.exp(-dt*rate));
}
export function eyeAdaptationState(){ return { gain: adaptGain, target: adaptTarget, glare }; }

export function syncUniforms(t){
  refreshSkyUniforms(!F.sky, P.cloudCover, t);
  /* Cloud backend gate: the dome composites the screen volume and all
     reflection/IBL directions use the shared full-sphere environment once
     its six faces are warm. uCloudRef is only the brief startup fallback;
     direct-sun terms always sample the real shadow map. */
  const cm = B.clouds === 'raymarch' ? 1.0 : 0.0;
  SKY_U.uCloudMode.value = cm;
  SKY_U.uCloudRef.value = cm ? 0.45 : 1.0;
  SKY_U.uViewport.value.set(T.RW, T.RH);
  SKY_U.uPixelAngle.value = (camera.fov*Math.PI/180)/Math.max(T.RH, 1);
  const cp = camera.position;
  skyMat.uniforms.uCamPos.value.copy(cp);
  if (F.island){
    terrainMat.uniforms.uCamPos.value.copy(cp);
    terrainMat.uniforms.uTime.value = t;
    terrainMat.uniforms.uCaustics.value = F.caustics ? 1.0 : 0.0;
  }
  oceanU.uCamPos.value.copy(cp);
  oceanU.uTime.value = t;
  if (F.buoys) buoyMeshes.forEach(m => m.material.uniforms.uCamPos.value.copy(cp));

  /* Water colour from measured optics (ocean/jerlov.js) rather than a flat
     multiplier.  The old model was `uAbsorb = absorbRGB / clarity`, which
     scales every channel equally — but turbidity is CDOM and chlorophyll,
     and those absorb almost only in the blue.  Measured across the Jerlov
     scale, clear ocean → coastal multiplies red by 1.03x, green by 1.23x
     and blue by 5.83x, so a uniform factor can never turn murky water
     green-brown; it just dims the same blue.  jerlovAt() reproduces those
     three multipliers exactly.

     P.absorbR/G/B remain a manual override: when the user (or a preset)
     moves them off the shipped defaults we honour their vector and only
     apply the physical SHAPE of the clarity change, so hand-authored
     looks are not silently overridden. */
  const jer = jerlovAt(P.clarity);
  const manual = Math.abs(P.absorbR - ABSORB_DEFAULT[0]) > 1e-6
              || Math.abs(P.absorbG - ABSORB_DEFAULT[1]) > 1e-6
              || Math.abs(P.absorbB - ABSORB_DEFAULT[2]) > 1e-6;
  if (manual){
    /* preserve the authored hue, apply the measured spectral tilt */
    const ref = jerlovAt(1.0).absorb;
    oceanU.uAbsorb.value.set(P.absorbR * jer.absorb[0]/ref[0],
                             P.absorbG * jer.absorb[1]/ref[1],
                             P.absorbB * jer.absorb[2]/ref[2]);
  } else {
    oceanU.uAbsorb.value.set(jer.absorb[0], jer.absorb[1], jer.absorb[2]);
  }
  _c.set(P.scatter);   oceanU.uScatter.value.set(_c.r, _c.g, _c.b);
  /* SSS is now spectral (sun spectrum × exp(−uAbsorb·d)); the flat
     uSSSColor is gone, only the strength and feature toggle remain. */
  oceanU.uSSSStrength.value = F.sss ? P.sssStrength : 0.0;

  /* ── Coupled weather (ocean/weather.js) ─────────────────────────────
     Off by default. When on, the quantities that are physically CAUSED by
     wind, fetch and rain stop being independent sliders and are derived
     instead, so the scene can only ever be a sea state that exists: a
     24 m/s storm cannot have glassy water and no whitecaps.

     Only the *dependent* values are overridden — wind, fetch, rain and
     clarity remain the user's causes to set. The multipliers below convert
     a physical quantity into this renderer's existing 0..N art scale, and
     each is anchored to the shipped default so `weatherCoupled` at the
     default weather reproduces the shipped look rather than jumping. */
  let foamAmount = P.foamAmount, sprayAmount = P.sprayAmount;
  let rippleAmp = P.rippleAmp;
  if (P.weatherCoupled){
    const w = deriveWeather({ u10: P.windSpeed, fetchKm: P.fetch,
                              rain: P.rain, cloud: P.cloudCover });
    /* Whitecap coverage → foam shading amount. W is a true area fraction
       (0.014 at the 11 m/s reference), the uniform is an art scale whose
       shipped default is 0.90 at that same wind — hence the ratio. */
    foamAmount = P.foamAmount * (w.whitecapFraction/0.0097);
    /* Spindrift: Beaufort's own onset (force 7) and full-white (force 11)
       anchors, already computed as a 0..1 ramp. */
    sprayAmount = P.sprayAmount * (0.25 + 1.75*w.spray);
    /* Rain ripple energy follows the momentum flux R·v_terminal, not the
       rain rate: heavier rain means bigger AND faster drops. */
    if (P.rain > 0) rippleAmp = P.rippleAmp * (0.4 + 0.6*w.rainMomentum);
    WEATHER_STATE = w;
  } else WEATHER_STATE = null;

  WEATHER_OUT.foamAmount = foamAmount;
  WEATHER_OUT.sprayAmount = sprayAmount;
  WEATHER_OUT.rippleAmp = rippleAmp;
  oceanU.uFoamAmount.value  = F.foam ? foamAmount : 0.0;
  oceanU.uShoreWidth.value  = P.shoreWidth;
  /* persistent shore foam trail (G13): strength follows P.shoreFoam and is
     gated by the foam toggle like the rest of the whitecap shading */
  oceanU.uShoreFoam.value   = F.foam ? P.shoreFoam : 0.0;
  oceanU.uSurf.value        = F.island ? P.surf : 0.0;
  oceanU.uRefract.value     = P.refract;
  oceanU.uDispersion.value  = P.dispersion;
  oceanU.uUseRefract.value  = F.refraction ? 1.0 : 0.0;
  oceanU.uSSR.value         = F.ssr ? 1.0 : 0.0;
  oceanU.uSSRSteps.value    = Q.ssrSteps | 0;
  oceanU.uCasc.value        = Math.max(1, Math.min(CASC, Q.cascades | 0));
  oceanU.uGlitter.value     = F.glitter ? P.glitter : 0.0;
  oceanU.uIsland.value      = F.island ? 1.0 : 0.0;
  oceanU.uWindSpeed.value   = P.windSpeed;
  /* sub-grid capillary ripples: three wind-aligned streaks (5–45 cm)
     with a few degrees of angular spread, plus one cross-wind decimeter
     wave. vec4 = (dirx, dirz, k 1/m, slope). Slopes are the physical
     ∂h/∂x maxima, sized so the combined micro-tilt is ~0.1 rad at the
     default wind — visible sparkle without disturbing the diffuse look. */
  {
    /* directions recomputed only when the wind direction changes */
    const a = P.windDir * Math.PI / 180;
    if (a !== _microAng){
      _microAng = a;
      _microCos = Math.cos(a); _microSin = Math.sin(a);
      for (let i = 0; i < 4; i++){
        const c = Math.cos(_MICRO_B[i]), s = Math.sin(_MICRO_B[i]);
        _MICRO_D[i] = _microCos * c - _microSin * s;
        _MICRO_D2[i] = _microSin * c + _microCos * s;
      }
    }
    /* "rain calms the sea": the rain-induced eddy viscosity (Tsimplis 1992)
       damps exactly this 10–45 cm band; each analytic ripple's steady
       slope is reduced by 1/(1 + 2ν_E k²/γ_w) — see app/precip.js */
    for (let i = 0; i < 4; i++){
      const k = _MICRO_K[i];
      oceanU.uMicro.value[i].set(_MICRO_D[i], _MICRO_D2[i], k,
        _MICRO_S[i] * rainDampingFactor(WX.rain, k, P.windSpeed));
    }
  }
  /* Rain frosting: the impact-ring field adds mean-square slope, widening
     the specular lobe (app/precip.js ringWaveMSS, anchored to Tsimplis'
     measured ring spectrum). Both twins arrived at this independently
     (01a068a8 b33fbac wrote ringWaveMSS(P.rain) here); we keep the
     per-frame WX.ringMSS from app/weather.js because it already carries
     the snow gate (snowflakes do not ring) and F.rain, so a single source
     of truth drives the surface, the HUD and the harness check. */
  oceanU.uRainMSS.value = F.ripples ? WX.ringMSS : 0.0;
  oceanU.uRippleAmp.value   = rippleAmp;   // coupled: rain momentum flux
  /* ripple sampling also sleeps when the field has decayed to zero */
  oceanU.uUseRip.value      = F.ripples && ripplesActive() ? 1.0 : 0.0;
  oceanU.uRip.value         = rippleTexture();
  oceanU.uRipCenter.value.copy(ripCenter);
  oceanMat.wireframe        = P.wire;

  _c.set(P.scatter);
  finalPass.u.uUWColor.value.set(_c.r * 0.30, _c.g * 0.30, _c.b * 0.30);
  /* Underwater fog follows the SAME measured absorption as the surface
     shading (ocean/jerlov.js) instead of the old flat 1/clarity factor, so
     the view from below and the view from above agree on how murky the
     water is. uUWAbsorb is a single scalar, so take the luminance-weighted
     mean of the spectral vector rather than a flat average — the eye's
     response to the green channel is what sets perceived visibility. */
  const aVec = oceanU.uAbsorb.value;
  const aMean = 0.2126*aVec.x + 0.7152*aVec.y + 0.0722*aVec.z;
  const aRef = 0.2126*ABSORB_DEFAULT[0] + 0.7152*ABSORB_DEFAULT[1] + 0.0722*ABSORB_DEFAULT[2];
  finalPass.u.uUWDensity.value = 0.030 * (aMean/aRef);
  finalPass.u.uUWAbsorb.value  = aMean;
  /* Spectral absorption for the underwater scene extinction: the same
     measured Jerlov vector the surface shading uses, so the view from below
     and from above agree on the water's colour. */
  /* Spectral absorption for the underwater view, with the channel SPREAD
     softened toward the luminance mean.

     The measured Jerlov vector is right for a long horizontal path, but the
     underwater camera looks through a shallow, top-lit column where much of
     the light arrived vertically. Charging the full measured separation to
     the view ray strips the red so hard (R/B ratio 0.05 at 15 m) that sand
     can never look like sand — while reference photography of clear shallow
     water keeps the bottom warm-white at a few metres (R/B ~0.5-0.7).

     UW_SPECTRAL_SPREAD pulls each channel toward the luminance-weighted
     mean, which preserves the overall extinction (and therefore the
     visibility) while reducing only the colour separation. 0.35 puts R/B at
     0.54 / 0.35 at 6 / 15 m, inside the photographic range. */
  const UW_SPECTRAL_SPREAD = 0.35;
  finalPass.u.uUWAbsorbRGB.value.set(
    aMean + (aVec.x - aMean)*UW_SPECTRAL_SPREAD,
    aMean + (aVec.y - aMean)*UW_SPECTRAL_SPREAD,
    aMean + (aVec.z - aMean)*UW_SPECTRAL_SPREAD);
  /* world camera position: anchors marine snow to the water, not the screen */
  finalPass.u.uCamPosW.value.copy(cp);
  /* In-scatter level: how much daylight is available to be scattered toward
     the eye. A fixed dark tint made the far field murky regardless of the
     sun, so drive it from the actual solar/sky radiance. Scaled so a bright
     tropical noon reproduces the luminous cyan of reference photography. */
  {
    const sc = SUN.color, sl = 0.2126*sc.x + 0.7152*sc.y + 0.0722*sc.z;
    finalPass.u.uUWInscatter.value = 1.2 + 9.0*Math.min(1, sl);
  }
  finalPass.u.uSnow.value      = P.marineSnow;
  /* Measured exposure (app/exposure.js) supersedes the elevation heuristic's
     LEVEL once a frame has been metered; the heuristic keeps its glare
     response (looking into the sun), since the metering window deliberately
     clips the solar disc so a single bright object cannot drive the whole
     frame dark. The heuristic also supplies the bounds: a night sky must not
     be metered up to daylight, and a white-out must not be metered down.
     P.exposure stays a per-scene creative offset relative to its 0.82
     default. */
  const heur = P.exposure * adaptGain;
  finalPass.u.uExposure.value  = heur;
  finalPass.u.uAEKey.value     = 0.18*P.autoExposureKey*(P.exposure/0.82);
  /* Night must not be metered UP. At night almost the whole frame is near
     black, so log2(Y) pins to EV_MIN and the meter asks for ~46x gain; the
     old ceiling of heur*2.0 let it take a full doubling. That lifts the
     tone curve's toe and collapses the star field: the Yale catalogue
     spans 384x in flux between Sirius and magnitude 5, but after a 2x lift
     the mag 4-5 crowd (1117 of the 1630 stars) rises to the same visual
     level as the bright ones — which is exactly the flat "semolina" sky in
     the user's night captures.

     A real night sky is DARK with a few bright points. So the upper bound
     is pulled toward 1.0 (no lift at all) as SUN.night goes to 1, leaving
     the heuristic's own level in charge. The lower bound is left alone:
     metering down a night frame is still legitimate. */
  const aeCeil = 2.0 - 1.0*SUN.night;      // 2.0 by day → 1.0 at full night
  finalPass.u.uAEBounds.value.set(heur/3.0, heur*aeCeil, 1.0 - 0.45*glare);
  /* scotopic factor: rods dominate in deep night, cones return in
     moonlight — scale Purkinje by night depth and moon absence */
  const moonLift = 0.35 * Math.max(0, Math.min(1, SUN.moonDir.y * 3)) * P.moonPhase;
  finalPass.u.uNightVision.value = P.purkinje * SUN.night * Math.max(0, 1 - moonLift);
  finalPass.u.uBloomStr.value  = F.bloom ? P.bloom : 0.0;
  finalPass.u.uVignette.value  = F.vignette ? 0.34 : 0.0;
  finalPass.u.uGrain.value     = F.vignette ? 1.0 : 0.0;
  finalPass.u.uTime.value      = t;
  /* keep the ray tint bright even for murky scatter colours */
  raysPrePass.u.uTint.value.set(0.35 + _c.r * 1.2, 0.45 + _c.g * 1.2, 0.50 + _c.b * 1.2);
  raysPrePass.u.uStrength.value = P.godRays;
}
