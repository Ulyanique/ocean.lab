/* ══════════════════════════════════════════════════════════════════════
   CLOUDS — switchable component "clouds" (registry: app/backends.js)
   ─────────────────────────────────────────────────────────────────────
   raymarch — volumetric clouds in a horizontally infinite atmospheric
              layer in every quality preset.  The old procedural 2-D fallback
              is deliberately no longer selectable: it broke lighting and
              made low-quality mode visibly non-photorealistic.  The former
              camera-following ±6 km box exposed its four side walls as a
              square in the sky; only the physical base/top planes remain.
              The volume is rendered at half resolution into HDR scatter +
              transmittance and temporally resolved.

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

   Shared environment: the exact same marchCloud() renders a camera-centred
   128² HDR cubemap. All six faces become valid before it is published; then
   one face is refreshed every other frame. Its mip chain supplies rough
   water, horizon, zenith and IBL radiance without an unrelated cloud model.

   Shadows: a separate cheap pass renders a TOP-DOWN XZ map of sun-direction
   transmittance (12-step march through the layer). When uCloudMode=1 the
   shared cloudShadow() (water + terrain) samples it — real drifting cloud
   shadows replace the analytic 2-D ones. The god-rays bright pass sees the
   already-shadowed sky, so cloud gaps carve the beams for free.

   Sky compositing: the sky dome renders skyAmbient WITHOUT the analytic
   deck and composites the high-resolution screen buffer (scatter + T·sky),
   so stars in gaps stay crisp at night. Rough consumers use the shared cube.

   Reference approach: achrefelouafi/WaterThreeJS (Clouds.js), adapted to
   this codebase's RawShaderMaterial/quad-pass conventions.
   ══════════════════════════════════════════════════════════════════════ */
import * as THREE from 'three';
import { makePass, rtSmooth, renderer, camera, COLOR_RT_TYPE } from './gfx.js';
import { GL_HEAD } from './shaders/head.js';
import { GL_SKY } from './shaders/chunks.js';
import { GL_IBL_FACE_DIRS } from './shaders/ibl.js';
import { GL_CLOUD_LAYER_UNIFORMS, GL_CLOUD_UNIFORMS, GL_CLOUD_NOISE,
         GL_CLOUD_MARCH, GL_CLOUD_VOL, GL_CLOUD_SHADOW,
         GL_CLOUD_RESOLVE } from './shaders/clouds.js';
import { P, B, Q, CLOUD_SLAB, SUN_POWER_REF } from './config.js';
import { WX } from './app/weather.js';
import { SUN, SKY_U } from './sky.js';
import { T } from './app/targets.js';
import { defineComponent } from './app/backends.js';

const S = CLOUD_SLAB;
/* A square, view-independent XZ shadow map.  512² is already ~23 m/texel
   over the 12 km footprint; higher screen resolutions add no shadow detail. */
const SHADOW_SIZE = 512;

/* ── pass 1: the volume march (half-res HDR, scatter.rgb + transmittance.a) ─ */
const VOL_FS = `${GL_HEAD}${GL_CLOUD_UNIFORMS}${GL_CLOUD_NOISE}${GL_CLOUD_MARCH}${GL_CLOUD_VOL}`;

/* ── pass 2: top-down XZ sun-transmittance map (cloud shadows) ─────────
   Every screen pixel is unprojected onto the y=0 plane; the result is a
   map of transmittance of a ray shot UP the sun direction from that
   point. Water/terrain sample it with (vW.xz - uCamPos.xz)/2h + 0.5. */
const SHADOW_FS = `${GL_HEAD}${GL_CLOUD_UNIFORMS}${GL_CLOUD_NOISE}${GL_CLOUD_SHADOW}`;

/* ── temporal resolve — reproject last frame's result and blend ────────
   Reprojection runs through a representative point on the layer
   midplane (stable for any camera motion); a 5-tap neighbourhood clamp
   kills ghosting at cloud boundaries. */
const RESOLVE_FS = `${GL_HEAD}${GL_CLOUD_RESOLVE}`;

/* Full-sphere HDR environment. It stores final radiance (cloud scatter +
   transmittance × celestial sky), so water and IBL need one filtered cube
   lookup rather than another atmospheric/cloud model. 128² per face resolves
   cloud structure below one degree; one face is refreshed every other frame. */
export const CLOUD_ENV_SIZE = 128;
export const CLOUD_ENV_MAX_LOD = Math.log2(CLOUD_ENV_SIZE);
const ENV_FS = `${GL_HEAD}${GL_SKY}
in vec2 vUv;
uniform vec3 uCamPos;
uniform int uFace;
${GL_CLOUD_LAYER_UNIFORMS}${GL_CLOUD_NOISE}${GL_CLOUD_MARCH}${GL_IBL_FACE_DIRS}
layout(location=0) out vec4 oC;
void main(){
  vec3 dir = iblFaceDir(uFace, vUv);
  /* Stable world-direction dither: unlike the screen buffer this face is
     updated intermittently, so a frame-varying seed would make reflections
     shimmer. Directional hashing also agrees on adjacent cube faces. */
  float dither = ch13(dir*173.31 + 11.7);
  vec4 cb = marchCloud(uCamPos, dir, dither);
  vec3 base = nightSky(skyAmbientC(dir, 0.0), dir);
  oC = vec4(cb.rgb + base*cb.a, 1.0);
}`;

/* ── render targets + passes (allocated lazily on first activation) ──── */
let rtCur = null, rtA = null, rtB = null, rtShadow = null, rtEnvironment = null;
let frame = 0, histValid = false, shadowValid = false, clearValid = false;
let environmentReady = false, environmentFace = 0, environmentTick = 0;
const _prevVP = new THREE.Matrix4().identity();
const _prevEnvironmentCamera = new THREE.Vector3(Number.POSITIVE_INFINITY, 0, 0);
const _cloudLightColor = new THREE.Vector3();

const volPass = makePass(VOL_FS, {
  uInvProj:{ value: new THREE.Matrix4() }, uInvView:{ value: new THREE.Matrix4() },
  uCamPos:{ value: new THREE.Vector3() }, uSunDir:{ value: new THREE.Vector3(0, 1, 0) },
  uSunColor:{ value: new THREE.Vector3(1, 1, 1) }, uFogColor:{ value: new THREE.Vector3(0.4, 0.5, 0.6) },
  uHazeColor:{ value: new THREE.Vector3(0.6, 0.74, 0.9) }, uDrift:{ value: new THREE.Vector3() },
  uFrame:{ value: 0 }, uBase:{ value: S.base }, uHeight:{ value: S.height },
  uHalfXZ:{ value: S.halfXZ }, uHeightFalloff:{ value: 0.30 }, uDensity:{ value: 0.009 },
  uCoverage:{ value: 0.42 }, uCoverageEdge:{ value: 0.13 }, uOvercast:{ value: 0 },
  uNoiseScale:{ value: 0.00135 }, uDetail:{ value: 0.34 }, uDetailScale:{ value: 5.2 },
  uSteps:{ value: Q.cloudSteps }, uMaxSpan:{ value: S.maxDistance }, uLightStepSize:{ value: 80 },
  uAniso:{ value: 0.58 }, uAmbient:{ value: 0.72 }, uSunStrength:{ value: 3.0 }
});
const environmentUniforms = { ...SKY_U, uFace:{ value: 0 } };
for (const name of [
  'uCamPos','uSunDir','uDrift','uBase','uHeight','uHalfXZ','uDensity',
  'uCoverage','uCoverageEdge','uNoiseScale','uHeightFalloff','uOvercast',
  'uSunColor','uFogColor','uHazeColor','uFrame','uDetail','uDetailScale',
  'uSteps','uMaxSpan','uLightStepSize','uAniso','uAmbient','uSunStrength'
]) environmentUniforms[name] = volPass.u[name];
const environmentPass = makePass(ENV_FS, environmentUniforms);

const shadowPass = makePass(SHADOW_FS, {
  uInvProj:{ value: new THREE.Matrix4() }, uInvView:{ value: new THREE.Matrix4() },
  uCamPos:{ value: new THREE.Vector3() }, uSunDir:{ value: new THREE.Vector3(0, 1, 0) },
  uDrift:{ value: new THREE.Vector3() }, uBase:{ value: S.base }, uHeight:{ value: S.height },
  uHalfXZ:{ value: S.halfXZ }, uDensity:{ value: 0.009 }, uCoverage:{ value: 0.42 },
  uCoverageEdge:{ value: 0.13 }, uOvercast:{ value: 0 },
  uNoiseScale:{ value: 0.00135 }, uHeightFalloff:{ value: 0.30 }
});
const resolvePass = makePass(RESOLVE_FS, {
  tCurrent:{ value: null }, tHistory:{ value: null },
  uInvProj:{ value: new THREE.Matrix4() }, uInvView:{ value: new THREE.Matrix4() },
  uPrevViewProj:{ value: new THREE.Matrix4() }, uCamPos:{ value: new THREE.Vector3() },
  uTexel:{ value: new THREE.Vector2() }, uMidY:{ value: S.base + S.height*0.5 }, uBlend:{ value: 0 }
});

export function cloudsActive(){ return B.clouds === 'raymarch'; }
export function cloudTexture(){ return rtA ? rtA.texture : null; }
export function cloudEnvironmentTexture(){ return rtEnvironment ? rtEnvironment.texture : null; }
export function cloudEnvironmentReady(){ return environmentReady; }
export { volPass, environmentPass, shadowPass, resolvePass }; // tests / GLSL lint

function cloudSize(){
  /* Temporal reprojection reconstructs half-res cleanly.  Cap only extreme
     supersample modes; otherwise a 2× scene scale would also quadruple this
     already temporally supersampled pass for no visible gain. */
  const sc = Math.min(0.5, 960/Math.max(T.RW, 1));
  return [Math.max(80, Math.round(T.RW*sc)), Math.max(45, Math.round(T.RH*sc))];
}
function clampTargets(...targets){
  targets.forEach(rt => {
    rt.texture.wrapS = THREE.ClampToEdgeWrapping;
    rt.texture.wrapT = THREE.ClampToEdgeWrapping;
    rt.texture.generateMipmaps = false;
  });
}
function ensure(){
  if (rtA) return;
  const [rw, rh] = cloudSize();
  rtCur = rtSmooth(rw, rh); rtA = rtSmooth(rw, rh); rtB = rtSmooth(rw, rh);
  rtShadow = rtSmooth(SHADOW_SIZE, SHADOW_SIZE);
  rtEnvironment = new THREE.WebGLCubeRenderTarget(CLOUD_ENV_SIZE, {
    type: COLOR_RT_TYPE, format: THREE.RGBAFormat,
    minFilter: THREE.LinearMipmapLinearFilter, magFilter: THREE.LinearFilter,
    depthBuffer: false, stencilBuffer: false, generateMipmaps: true
  });
  rtEnvironment.texture.generateMipmaps = true;
  rtEnvironment.texture.minFilter = THREE.LinearMipmapLinearFilter;
  rtEnvironment.texture.magFilter = THREE.LinearFilter;
  clampTargets(rtCur, rtA, rtB, rtShadow);
  SKY_U.uClouds.value = rtA.texture;
  SKY_U.uClShadow.value = rtShadow.texture;
  SKY_U.uSkyEnv.value = rtEnvironment.texture;
  SKY_U.uSkyEnvReady.value = 0;
  SKY_U.uSkyEnvMaxLod.value = CLOUD_ENV_MAX_LOD;
  SKY_U.uClHalfXZ.value = S.halfXZ;
}
export function cloudsResize(){
  if (!rtA) return;
  const [rw, rh] = cloudSize();
  rtCur.setSize(rw, rh); rtA.setSize(rw, rh); rtB.setSize(rw, rh);
  histValid = false;
  /* Resize/backend transitions force coherent shadow and environment state. */
  shadowValid = false;
  environmentReady = false;
  environmentFace = environmentTick = 0;
  _prevEnvironmentCamera.set(Number.POSITIVE_INFINITY, 0, 0);
  SKY_U.uSkyEnvReady.value = 0;
}

function renderEnvironmentFace(face){
  environmentPass.u.uFace.value = face;
  environmentPass.to(rtEnvironment, face);
}
function renderEnvironment(){
  /* A camera cut changes parallax through the finite-height layer. Normal
     motion over the 12-frame refresh cycle is only a few metres; a large
     one-frame jump invalidates all faces instead of showing stale clouds. */
  const cp = volPass.u.uCamPos.value;
  const hadPrevious = Number.isFinite(_prevEnvironmentCamera.x);
  if (hadPrevious && cp.distanceToSquared(_prevEnvironmentCamera) > 200*200){
    environmentReady = false;
    environmentFace = environmentTick = 0;
    SKY_U.uSkyEnvReady.value = 0;
  }
  _prevEnvironmentCamera.copy(cp);

  if (!environmentReady){
    /* Warm one face per frame: the analytic path remains active until all six
       are valid, avoiding a heavy first-frame spike or uninitialized seams. */
    renderEnvironmentFace(environmentFace++);
    if (environmentFace >= 6){
      environmentReady = true;
      environmentFace = 0;
      environmentTick = 0;
      SKY_U.uSkyEnvReady.value = 1;
    }
    return;
  }
  /* Clouds and celestial motion are slow on a frame timescale. Refreshing one
     face every other frame gives a complete 360° update in 0.2 s at 60 Hz,
     while amortizing the extra marcher to 1/12 of a cube per frame. */
  if ((environmentTick++ & 1) === 0){
    renderEnvironmentFace(environmentFace);
    environmentFace = (environmentFace + 1)%6;
  }
}

/* per-frame driver — call after taaJitter, before the scene pass.
   Renders shadow, screen volume/resolve, and an amortized full-sphere cache. */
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
  ru.uBlend.value = histValid ? 0.93 : 0.0;   // ~14-frame window under variance clipping

  /* Wavelength-aware beam radiance, evaluated once on the CPU.  The old
     luminance normalisation made a heavily extinguished sunset as energetic
     as noon, blowing warm spectral ratios back to white.  cloudColor carries
     Beer-law extinction to the layer; the night endpoint uses the active
     moonlight colour without touching the volume shader's hot loop. */
  const el = Math.max(0, SUN.dir.y);
  u.uSunDir.value.copy(SUN.dir);
  su.uSunDir.value.copy(SUN.dir);
  _cloudLightColor.copy(SUN.color).divideScalar(SUN_POWER_REF);
  u.uSunColor.value.copy(SUN.cloudColor).lerp(_cloudLightColor, SUN.night);
  /* Volume particles intercept beam radiance rather than horizontal-plane
     irradiance, so no extra low-elevation cosine belongs here.  The beam
     keeps its physical daytime strength all night: SUN.color already carries
     the ~400 000× moonlight dimming plus moon phase and elevation, so a
     night boost would only wash moonlit clouds into a grey band. */
  u.uSunStrength.value = 3.0;
  /* Scattered-sky energy (haze, fog and the ambient-fill tint) collapses
     with the sun at night.  The old 0.75/0.80 factors dimmed the haze only
     ~4-5× and left TWO fixed night-time floors on top of moonlight: the
     ambient fill, and — worse — the multiply-scattered "glow" (multiTint
     mixes in uHazeColor), which is brighter than the moon beam itself.
     Both read as "bright clouds at night".  Moonlight keeps lighting
     clouds through the beam (uSunColor → moon): the only non-zero cloud
     light source at deep night.  uAmbient stays a scalar (its tint carries
     the energy). */
  const skyLight = 1.0 - 0.95*SUN.night;
  /* rain darkens the deck from below: the precipitating cloud is thick
     (large LWC) and the rain shaft under it absorbs the up-welling sea
     light the base is lit by.  Nimbostratus bases measure 1/4–1/3 of the
     luminance of a fair-weather stratocumulus base (Hulburt 1941; WMO
     Cloud Atlas: "dark grey, uniform base").  Scale the ambient fill by
     the same rain-column transmittance the sea-level sun gets. */
  u.uAmbient.value = 0.72*(0.35 + 0.65*WX.sunDim);
  u.uFogColor.value.set((0.30 + 0.18*el)*skyLight,
                        (0.40 + 0.16*el)*skyLight,
                        (0.55 + 0.12*el)*skyLight);
  const k = Math.min(1, el*2.2);
  u.uHazeColor.value.set((1.0 + (0.60 - 1.0)*k)*skyLight,
                         (0.62 + (0.74 - 0.62)*k)*skyLight,
                         (0.42 + (0.90 - 0.42)*k)*skyLight);
  /* Meteorological cover: zero is genuinely clear; the last quarter of
     the control closes into stratus so 100% never leaks sun pinholes. */
  u.uCoverage.value = Math.min(0.98, Math.max(0, P.cloudCover)*0.98);
  su.uCoverage.value = u.uCoverage.value;
  const overcast = Math.max(0, Math.min(1, (P.cloudCover - 0.72)/0.26));
  const overcastSmooth = overcast*overcast*(3 - 2*overcast);
  u.uOvercast.value = overcastSmooth;
  su.uOvercast.value = overcastSmooth;
  u.uSteps.value = Math.max(16, Math.min(96, Q.cloudSteps | 0));
  /* wind drift in noise space — tied to the same wind that drives the waves */
  const wa = P.windDir*Math.PI/180;
  const ws = 0.022*(0.35 + 0.65*Math.min(1, P.windSpeed/15));
  u.uDrift.value.set(Math.cos(wa)*t*ws, 0.05*t*ws, Math.sin(wa)*t*ws);
  su.uDrift.value.copy(u.uDrift.value);
  u.uFrame.value = frame;

  const prev = renderer.getRenderTarget();
  /* Clear-sky gate: below 2 % cover the shaped density is zero everywhere
     (threshold 1 − cov − edge > the fbm range), so the screen march, the
     shadow map and the environment faces would all integrate an empty
     slab.  The sun-gaze reference scene (cloudCover 0) spent 1.1 s of
     SwiftShader time per frame doing exactly that.  Clear the buffers once
     to transmittance 1 and skip until the cover returns. */
  const clearSky = P.cloudCover < 0.02;
  if (clearSky){
    if (!clearValid){
      for (const rt of [rtCur, rtA, rtB]){
        renderer.setRenderTarget(rt); renderer.setClearColor(0x000000, 1); renderer.clear(true, false, false);
      }
      renderer.setRenderTarget(rtShadow); renderer.setClearColor(0xffffff, 1); renderer.clear(true, false, false);
      renderer.setClearColor(0x000000, 1);
      clearValid = true; histValid = false; shadowValid = false;
    }
    SKY_U.uClouds.value = rtA.texture;
    renderEnvironment();                 // sky-only faces keep IBL/reflections valid
    _prevVP.multiplyMatrices(cam.projectionMatrix, cam.matrixWorldInverse);
    frame++;
    renderer.setRenderTarget(prev);
    return;
  }
  clearValid = false;
  /* Cloud motion is far below one shadow texel per two frames.  Reusing one
     frame removes a 512²×12 density march with no image-quality loss. */
  if (!shadowValid || (frame & 1) === 0){
    shadowPass.to(rtShadow);
    shadowValid = true;
  }
  volPass.to(rtCur);
  ru.tCurrent.value = rtCur.texture;
  ru.tHistory.value = rtA.texture;
  resolvePass.to(rtB);
  const tmp = rtA; rtA = rtB; rtB = tmp;            // fresh buffer = out+history
  SKY_U.uClouds.value = rtA.texture;
  renderEnvironment();
  _prevVP.multiplyMatrices(cam.projectionMatrix, cam.matrixWorldInverse);
  frame++;
  histValid = true;
  renderer.setRenderTarget(prev);
}

/* ── registry entry ─────────────────────────────────────────────────── */
defineComponent('clouds', {
  raymarch: { label: 'Объёмные (raymarch)' }
}, () => {
  ensure();                              // allocate the buffers on first use
  histValid = false;
  shadowValid = false;
  environmentReady = false;
  environmentFace = environmentTick = 0;
  _prevEnvironmentCamera.set(Number.POSITIVE_INFINITY, 0, 0);
  SKY_U.uSkyEnvReady.value = 0;
});
