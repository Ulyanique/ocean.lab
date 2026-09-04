/* ── volumetric low marine fog: half-res screen-space raymarch ────────
   A low bank hugging the water: the density is the same marine aerosol as
   the aerial perspective, condensed near the surface.  It is strongest at
   dawn/dusk (cooling air → fog forms) and fades to a subtle haze at noon.
   The light that reaches each sample is the direct sun through the fog
   column plus a sky-ambient fill, so the bank's colour follows the sun's
   spectrum automatically — warm at sunrise/sunset, white-grey at noon,
   faintly moonlit at night.  sceneTex is not needed: the pass reads the
   mainRT depth and integrates to the nearest surface.                     */
import * as THREE from 'three';
import { P, Q, B } from '../config.js';
import { camera } from '../gfx.js';
import { SUN } from '../sky.js';
import { fogPass, finalPass } from '../post.js';
import { T } from './targets.js';
import { taaFrameIndex } from './taa.js';
import { deriveFog } from '../ocean/seafog.js';

/* Last derived sea-fog diagnosis, or null when coupling is off. Read by the
   HUD and by tools/harness assertions; never written from outside. */
export let SEAFOG_STATE = null;
import { defineComponent } from './backends.js';

defineComponent('fog', {
  raymarch:   { label: 'Объёмный (raymarch)' },
  analytical: { label: 'Аналитический (aerial)' },
  off:        { label: 'Выключен' }
}, () => {});

const _amb = new THREE.Vector3();
const _fogSun = new THREE.Vector3();

export function renderFog(under, simTime){
  /* underwater has its own depth fog; the marine bank lives above water */
  const el = P.sunElev;
  const tw = Math.min(1, Math.max(0, 1.0 - Math.abs(el)/12.0));
  /* Surface scattering coefficient (m⁻¹): a clear-day hint that condenses
     into a proper low bank through twilight.  At the default P.fog = 0.45
     the day term gives σ ≈ 4e-3 (Koschmieder visibility ≈ 1 km at sea
     level, ~10 km at the 16 m camera height with the 6 m falloff).  The
     former 0.020 coefficient put σ at 9e-3 — a 430 m visibility "clear
     day" whose horizon transmittance measured 0.26 in the daylight probe
     and bleached the whole horizon band brighter than the sky behind it. */
  let sigma0 = P.fog * (0.009 + 0.055*tw*tw*(3.0 - 2.0*tw));

  /* ── Coupled sea fog (ocean/seafog.js) ────────────────────────────────
     With «Связная погода» on, the extinction stops being a slider keyed to
     twilight and becomes condensation physics: fog exists only when the sea
     is at or below the dew point of the air above it, within the observed
     wind window (1.6–10.8 m/s — a gale mixes the saturated layer away).
     The module returns σ in 1/m directly, the same unit this pass already
     works in, so it substitutes cleanly. P.fog stays a creative multiplier
     on top, anchored to its 0.45 default so the coupled default matches. */
  if (P.weatherCoupled){
    const f = deriveFog({ airTempC: P.airTemp, rhPercent: P.humidity,
                          sstC: P.seaTemp, u10: P.windSpeed });
    sigma0 = f.extinction * (P.fog/0.45);
    SEAFOG_STATE = f;
  } else SEAFOG_STATE = null;
  const mode = B.fog || 'raymarch';
  const want = !under && sigma0 > 2e-4 && mode !== 'off';
  finalPass.u.uFogOn.value = want ? 1.0 : 0.0;
  if (!want) return false;

  fogPass.u.uMode.value = (mode === 'analytical') ? 1.0 : 0.0;
  fogPass.u.uDepth.value = T.mainRT.depthTexture;
  fogPass.u.uTexel.value.set(1/T.fogRT.width, 1/T.fogRT.height);
  finalPass.u.uFogTexel.value.set(1/T.fogRT.width, 1/T.fogRT.height);
  fogPass.u.uCamPos.value.copy(camera.position);
  fogPass.u.uProjInv.value.copy(camera.projectionMatrixInverse);
  fogPass.u.uViewInv.value.copy(camera.matrixWorld);
  /* The fog's direct-light direction: the real sun through civil twilight
     (the afterglow comes from the set sun's azimuth), the moon once night
     rules.  SUN.dir is crossfaded toward the moon below the horizon, which
     would point the warm bank at the anti-solar sky. */
  const sunLit = SUN.E0 > 0.02 || SUN.twilightI > 0.05;
  fogPass.u.uSunDir.value.copy(sunLit ? SUN.trueDir : SUN.moonDir);
  /* Direct sun when the disc is up; once it sets (SUN.color → 0) blend to
     the warm tangent-twilight source so the bank keeps its low sun-lit glow
     instead of dropping to a cold ambient-only wall. */
  _fogSun.copy(SUN.color).addScaledVector(SUN.twilightColor, SUN.twilightI);
  fogPass.u.uSunColor.value.copy(_fogSun);
  /* ambient: the sky light the bank reflects — blue-grey by day, warm
     toward the horizon at twilight, faint moonlit blue at night.  Sized to
     the horizon-sky radiance so the bank reads as mist, not a dark wall. */
  const day  = Math.min(1, Math.max(0, (el - 4)/10));
  const warm = Math.min(1, Math.max(0, 1.0 - Math.abs(el)/10)) * (1 - SUN.night);
  const ngt  = 1 - day;
  _amb.set(
    0.32*day + 0.85*warm + 0.02*ngt,
    0.40*day + 0.52*warm + 0.026*ngt,
    0.58*day + 0.28*warm + 0.05*ngt);
  fogPass.u.uAmbient.value.copy(_amb);
  fogPass.u.uDensity.value = sigma0;
  fogPass.u.uFalloff.value = P.fogFalloff;
  fogPass.u.uMaxDist.value = 1200.0;
  fogPass.u.uSteps.value = Math.max(16, Math.min(96, Q.fogSteps | 0));
  fogPass.u.uG.value = 0.4;
  fogPass.u.uSunShadow.value = 10.0;
  fogPass.u.uTime.value = simTime;
  /* decorrelate the march jitter across the TAA cycle (see post.js uJitter) */
  fogPass.u.uJitter.value = taaFrameIndex()*0.1731;
  /* In-scatter energy ceiling: the bank must never outshine the sky it sits
     in.  Estimated horizon-sky luminance from the SAME uniforms the pass
     uses (ambient fill + direct/twilight sun), soft-kneed in-shader. */
  const ambL = 0.2126*_amb.x + 0.7152*_amb.y + 0.0722*_amb.z;
  const sunL = 0.2126*_fogSun.x + 0.7152*_fogSun.y + 0.0722*_fogSun.z;
  fogPass.u.uCeiling.value = Math.max(0.55, 0.9*(ambL*1.6 + sunL*0.35) + 0.25);
  /* the banks drift downwind, slowly */
  const wa = P.windDir * Math.PI / 180;
  fogPass.u.uWind.value.set(Math.cos(wa)*P.windSpeed*0.15, Math.sin(wa)*P.windSpeed*0.15);
  fogPass.u.uNear.value = camera.near; fogPass.u.uFar.value = camera.far;
  fogPass.to(T.fogRT);
  return true;
}
