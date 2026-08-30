/* ══════════════════════════════════════════════════════════════════════
   CLOUDS — switchable component "clouds" (registry: app/backends.js)
   ─────────────────────────────────────────────────────────────────────
   fbm2d    — the original procedural 2-D fbm deck (shaders/sky/clouds.js),
              zero cost, always available as a fallback.
   raymarch — REAL volumetric clouds: a camera-following horizontal slab
              (CLOUD_SLAB: base 380 m, 150 m thick, ±6 km) raymarched at
              HALF resolution into an HDR buffer (scatter.rgb + view
              transmittance.a) and temporally resolved with mid-plane
              reprojection — jittered 44-step marches converge to a clean
              film image in ~16 frames.

   Lighting (all in-shader):
     • 5-tap exponential light march toward the sun — self-shadowing,
       ~12× the base step for the price of a short march;
     • Wrenninge/Schneider-style multi-scatter: three phase-weighted
       octaves (sharp forward lobe → isotropic) so thick cores glow
       instead of going black;
     • dual-lobe Henyey–Greenstein (g + −g mix) — backlit silver lining;
     • Beer–Powder edge term — thin "sugary" rims darken;
     • height-graded ambient (sky-lit tops, occluded bases) + horizon
       haze melt.

   Shadows: a second cheap half-res pass renders a TOP-DOWN XZ map of
   sun-direction transmittance (12-step march through the layer). When
   uCloudMode=1 the shared cloudShadow() (water + terrain) samples it —
   real drifting cloud shadows on the sea replace the analytic 2-D ones,
   and the god-rays chain needs no changes: its bright pass sees the
   already-shadowed sky, so cloud gaps carve the beams for free.

   Sky compositing: the sky dome renders skyAmbient WITHOUT the analytic
   deck and composites the buffer (scatter + T·sky), so stars in gaps
   stay crisp at night. Rough water reflections keep a 45 % ghost of the
   analytic deck (uCloudRef) so the far horizon does not read cloudless.

   Reference approach: achrefelouafi/WaterThreeJS (Clouds.js), adapted to
   this codebase's RawShaderMaterial/quad-pass conventions.
   ══════════════════════════════════════════════════════════════════════ */
import * as THREE from 'three';
import { makePass, rtSmooth, renderer, camera } from './gfx.js';
import { GL_HEAD } from './shaders/head.js';
import { GL_CLOUD_UNIFORMS, GL_CLOUD_NOISE, GL_CLOUD_VOL,
         GL_CLOUD_SHADOW, GL_CLOUD_RESOLVE } from './shaders/clouds.js';
import { P, B, Q, CLOUD_SLAB, SUN_POWER_REF } from './config.js';
import { SUN, SKY_U } from './sky.js';
import { T } from './app/targets.js';
import { defineComponent } from './app/backends.js';

const S = CLOUD_SLAB;
const SHADOW_STEPS = 12;

/* ── pass 1: the volume march (half-res HDR, scatter.rgb + transmittance.a) ─ */
const VOL_FS = `${GL_HEAD}${GL_CLOUD_UNIFORMS}${GL_CLOUD_NOISE}${GL_CLOUD_VOL}`;

/* ── pass 2: top-down XZ sun-transmittance map (cloud shadows) ─────────
   Every screen pixel is unprojected onto the y=0 plane; the result is a
   map of transmittance of a ray shot UP the sun direction from that
   point. Water/terrain sample it with (vW.xz - uCamPos.xz)/2h + 0.5. */
const SHADOW_FS = `${GL_HEAD}${GL_CLOUD_UNIFORMS}${GL_CLOUD_NOISE}${GL_CLOUD_SHADOW}`;

/* ── pass 3: temporal resolve — reproject last frame's result and blend ──
   Reprojection runs through a representative point on the layer
   midplane (stable for any camera motion); a 5-tap neighbourhood clamp
   kills ghosting at cloud boundaries. */
const RESOLVE_FS = `${GL_HEAD}${GL_CLOUD_RESOLVE}`;

/* ── render targets + passes (allocated lazily on first activation) ──── */
let rtCur = null, rtA = null, rtB = null, rtShadow = null;   // A = output/history
let frame = 0, histValid = false;
const _prevVP = new THREE.Matrix4().identity();

const volPass = makePass(VOL_FS, {
  uInvProj:{ value: new THREE.Matrix4() }, uInvView:{ value: new THREE.Matrix4() },
  uCamPos:{ value: new THREE.Vector3() }, uSunDir:{ value: new THREE.Vector3(0, 1, 0) },
  uSunColor:{ value: new THREE.Vector3(1, 1, 1) }, uFogColor:{ value: new THREE.Vector3(0.4, 0.5, 0.6) },
  uHazeColor:{ value: new THREE.Vector3(0.6, 0.74, 0.9) }, uDrift:{ value: new THREE.Vector3() },
  uFrame:{ value: 0 }, uBase:{ value: S.base }, uHeight:{ value: S.height },
  uHalfXZ:{ value: S.halfXZ }, uHeightFalloff:{ value: 0.38 }, uDensity:{ value: 0.8 },
  uCoverage:{ value: 0.42 }, uCoverageEdge:{ value: 0.16 }, uNoiseScale:{ value: 0.002 },
  uDetail:{ value: 0.3 }, uDetailScale:{ value: 4.0 }, uEdgeFade:{ value: 1600 },
  uSteps:{ value: Q.cloudSteps }, uMaxSpan:{ value: 4200 }, uLightStepSize:{ value: 30 },
  uAniso:{ value: 0.55 }, uAmbient:{ value: 0.85 }, uSunStrength:{ value: 3.0 }
});
const shadowPass = makePass(SHADOW_FS, {
  uInvProj:{ value: new THREE.Matrix4() }, uInvView:{ value: new THREE.Matrix4() },
  uCamPos:{ value: new THREE.Vector3() }, uSunDir:{ value: new THREE.Vector3(0, 1, 0) },
  uDrift:{ value: new THREE.Vector3() }, uBase:{ value: S.base }, uHeight:{ value: S.height },
  uHalfXZ:{ value: S.halfXZ }, uDensity:{ value: 0.8 }, uCoverage:{ value: 0.42 },
  uCoverageEdge:{ value: 0.16 }, uNoiseScale:{ value: 0.002 }, uHeightFalloff:{ value: 0.38 },
  uEdgeFade:{ value: 1600 }
});
const resolvePass = makePass(RESOLVE_FS, {
  tCurrent:{ value: null }, tHistory:{ value: null },
  uInvProj:{ value: new THREE.Matrix4() }, uInvView:{ value: new THREE.Matrix4() },
  uPrevViewProj:{ value: new THREE.Matrix4() }, uCamPos:{ value: new THREE.Vector3() },
  uTexel:{ value: new THREE.Vector2() }, uMidY:{ value: S.base + S.height*0.5 }, uBlend:{ value: 0 }
});

export function cloudsActive(){ return B.clouds === 'raymarch'; }
export function cloudTexture(){ return rtA ? rtA.texture : null; }
export { volPass, shadowPass, resolvePass };   // exposed for tests / GLSL lint

function cloudSize(){
  return [Math.max(80, (T.RW*0.5)|0), Math.max(45, (T.RH*0.5)|0)];
}
function ensure(){
  if (rtA) return;
  const [rw, rh] = cloudSize();
  rtCur = rtSmooth(rw, rh); rtA = rtSmooth(rw, rh); rtB = rtSmooth(rw, rh);
  rtShadow = rtSmooth(rw, rh);
  SKY_U.uClouds.value = rtA.texture;
  SKY_U.uClShadow.value = rtShadow.texture;
  SKY_U.uClHalfXZ.value = S.halfXZ;
}
export function cloudsResize(){
  if (!rtA) return;
  const [rw, rh] = cloudSize();
  rtCur.setSize(rw, rh); rtA.setSize(rw, rh); rtB.setSize(rw, rh); rtShadow.setSize(rw, rh);
  histValid = false;
}

/* per-frame driver — call after taaJitter, before the scene pass.
   Renders (shadow, volume, resolve) only while the backend is active. */
export function renderClouds(t){
  if (!cloudsActive()) return;
  ensure();
  const cam = camera;
  const u = volPass.u, su = shadowPass.u, ru = resolvePass.u;

  u.uInvProj.value.copy(cam.projectionMatrixInverse);
  u.uInvView.value.copy(cam.matrixWorld);
  u.uCamPos.value.copy(cam.position);
  su.uInvProj.value.copy(u.uInvProj.value);
  su.uInvView.value.copy(u.uInvView.value);
  su.uCamPos.value.copy(u.uCamPos.value);
  ru.uInvProj.value.copy(u.uInvProj.value);
  ru.uInvView.value.copy(u.uInvView.value);
  ru.uCamPos.value.copy(u.uCamPos.value);
  ru.uPrevViewProj.value.copy(_prevVP);
  ru.uTexel.value.set(1/rtA.width, 1/rtA.height);
  ru.uMidY.value = S.base + S.height*0.5;
  ru.uBlend.value = histValid ? 0.88 : 0.0;

  /* lighting state: SUN.color/dir are already crossfaded to the moon at
     night, so the SAME formula gives a faint silver moonlit deck for free */
  const sunLum = 0.2126*SUN.color.x + 0.7152*SUN.color.y + 0.0722*SUN.color.z;
  const el = Math.max(0, SUN.dir.y);
  u.uSunDir.value.copy(SUN.dir);
  su.uSunDir.value.copy(SUN.dir);
  if (sunLum > 1e-6)
    u.uSunColor.value.copy(SUN.color).divideScalar(sunLum);   // pure tint
  /* sun strength from the unified E0 (sky.js); the crossfaded sunLum
     stays as a floor so the moonlit deck keeps its faint silver glow */
  u.uSunStrength.value = 3.0*Math.min(1, Math.max(SUN.E0*SUN_POWER_REF, sunLum)/0.5)
                         *Math.min(1, el*1.8 + 0.25);
  u.uFogColor.value.set((0.30 + 0.18*el)*(1 - 0.80*SUN.night),
                        (0.40 + 0.16*el)*(1 - 0.80*SUN.night),
                        (0.55 + 0.12*el)*(1 - 0.80*SUN.night));
  const k = Math.min(1, el*2.2);
  u.uHazeColor.value.set((1.0 + (0.60 - 1.0)*k)*(1 - 0.75*SUN.night),
                         (0.62 + (0.74 - 0.62)*k)*(1 - 0.75*SUN.night),
                         (0.42 + (0.90 - 0.42)*k)*(1 - 0.75*SUN.night));
  /* mapped so that slider 0 ≈ a few fair-weather cumulus (like the
     analytic deck) and 1 → a full overcast film */
  u.uCoverage.value = 0.10 + 0.85*P.cloudCover;
  su.uCoverage.value = u.uCoverage.value;
  u.uSteps.value = Q.cloudSteps;
  /* wind drift in noise space — tied to the same wind that drives the waves */
  const wa = P.windDir*Math.PI/180;
  const ws = 0.022*(0.35 + 0.65*Math.min(1, P.windSpeed/15));
  u.uDrift.value.set(Math.cos(wa)*t*ws, 0.05*t*ws, Math.sin(wa)*t*ws);
  su.uDrift.value.copy(u.uDrift.value);
  u.uFrame.value = frame;

  const prev = renderer.getRenderTarget();
  shadowPass.to(rtShadow);
  volPass.to(rtCur);
  ru.tCurrent.value = rtCur.texture;
  ru.tHistory.value = rtA.texture;
  resolvePass.to(rtB);
  const tmp = rtA; rtA = rtB; rtB = tmp;            // fresh buffer = out+history
  SKY_U.uClouds.value = rtA.texture;
  _prevVP.multiplyMatrices(cam.projectionMatrix, cam.matrixWorldInverse);
  frame++;
  histValid = true;
  renderer.setRenderTarget(prev);
}

/* ── registry entry ─────────────────────────────────────────────────── */
defineComponent('clouds', {
  fbm2d:    { label: 'Процедурные (2D fbm)' },
  raymarch: { label: 'Объёмные (raymarch)' }
}, id => {
  if (id === 'raymarch') ensure();      // allocate the buffers on first use
});
