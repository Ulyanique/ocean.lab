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
import { P, B, Q, CLOUD_SLAB } from './config.js';
import { SUN, SKY_U } from './sky.js';
import { T } from './app/targets.js';
import { defineComponent } from './app/backends.js';

const S = CLOUD_SLAB;
const SHADOW_STEPS = 12;

/* ── shared uniforms (referenced by the noise/envelope chunk below) ─── */
const GL_CLOUD_UNIFORMS = `
uniform mat4 uInvProj, uInvView;
uniform vec3 uCamPos, uSunDir, uDrift;
uniform float uBase, uHeight, uHalfXZ, uDensity, uCoverage, uCoverageEdge,
              uNoiseScale, uHeightFalloff, uEdgeFade;
`;

/* ── shared noise/envelope GLSL (view march + shadow pass must agree) ── */
const GL_CLOUD_NOISE = `
float ch13(vec3 p){
  p = fract(p*0.3183099 + 0.1);
  p *= 17.0;
  return fract(p.x*p.y*p.z*(p.x + p.y + p.z));
}
float cvn(vec3 x){
  vec3 i = floor(x), f = fract(x);
  f = f*f*(3.0 - 2.0*f);
  return mix(
    mix(mix(ch13(i+vec3(0,0,0)), ch13(i+vec3(1,0,0)), f.x),
        mix(ch13(i+vec3(0,1,0)), ch13(i+vec3(1,1,0)), f.x), f.y),
    mix(mix(ch13(i+vec3(0,0,1)), ch13(i+vec3(1,0,1)), f.x),
        mix(ch13(i+vec3(0,1,1)), ch13(i+vec3(1,1,1)), f.x), f.y), f.z);
}
float cfbm(vec3 p, int oct){
  float v = 0.0, a = 0.5;
  mat3 m = mat3(0.0,0.8,0.6, -0.8,0.36,-0.48, -0.6,-0.48,0.64);
  for (int i = 0; i < 5; i++){
    if (i >= oct) break;
    v += a*cvn(p); p = m*p*2.02; a *= 0.5;
  }
  return v;
}
/* vertical / slab-wall envelope, 0 outside the layer; yl = 0..1 in-layer */
float cprof(vec3 p, out float yl){
  yl = (p.y - uBase) / max(uHeight, 1e-3);
  vec2 rel = abs(p.xz - uCamPos.xz);
  vec2 e = uHalfXZ - rel;
  float edge = smoothstep(0.0, uEdgeFade, min(e.x, e.y));
  if (yl <= 0.0 || yl >= 1.0 || edge <= 0.001) return 0.0;
  return edge * smoothstep(0.0, 0.10, yl) * smoothstep(1.0, 0.80, yl);
}
/* cheap density (shadow pass, light march): 3 octaves, no detail erosion */
float cdens(vec3 p){
  float yl;
  float prof = cprof(p, yl);
  if (prof <= 0.0) return 0.0;
  float n = cfbm(p*uNoiseScale + uDrift, 3)*1.07;
  float cov = uCoverage*(1.0 - uHeightFalloff*yl);
  float th = 1.0 - cov;
  return smoothstep(th - uCoverageEdge, th + uCoverageEdge, n)*prof*uDensity;
}
`;

/* ── pass 1: the volume march (half-res HDR, scatter.rgb + transmittance.a) ─ */
const VOL_FS = `${GL_HEAD}${GL_CLOUD_UNIFORMS}${GL_CLOUD_NOISE}
in vec2 vUv;
uniform vec3 uSunColor, uFogColor, uHazeColor;
uniform float uFrame, uDetail, uDetailScale, uSteps, uMaxSpan, uLightStepSize,
              uAniso, uAmbient, uSunStrength;
layout(location=0) out vec4 oC;

/* full density (view march): 4 octaves + a detail octave that frays edges */
float cdensFull(vec3 p, out float yl){
  float prof = cprof(p, yl);
  if (prof <= 0.0) return 0.0;
  vec3 q = p*uNoiseScale + uDrift;
  float n = cfbm(q, 4);
  float cov = uCoverage*(1.0 - uHeightFalloff*yl);
  float th = 1.0 - cov;
  float d = smoothstep(th - uCoverageEdge, th + uCoverageEdge, n);
  if (d > 0.001 && uDetail > 0.0)
    d = clamp(d - (1.0 - d)*cfbm(q*uDetailScale + uDrift*2.0 + 19.0, 3)*uDetail, 0.0, 1.0);
  return d*prof*uDensity;
}
/* sun-ward optical depth: 5 exponentially spaced cheap samples */
float ctau(vec3 p, vec3 L){
  float d0 = uLightStepSize;
  return cdens(p + L*(0.5*d0))*(1.0*d0) + cdens(p + L*(1.5*d0))*(1.4*d0)
       + cdens(p + L*(3.2*d0))*(2.4*d0) + cdens(p + L*(6.0*d0))*(3.6*d0)
       + cdens(p + L*(10.5*d0))*(5.0*d0);
}
float hg(float c, float g){
  float g2 = g*g;
  return (1.0 - g2)/(12.5663706*pow(1.0 + g2 - 2.0*g*c, 1.5));
}
vec2 hitBox(vec3 ro, vec3 rd, vec3 bmin, vec3 bmax){
  vec3 inv = 1.0/rd;
  vec3 t0 = (bmin - ro)*inv, t1 = (bmax - ro)*inv;
  vec3 tmin = min(t0, t1), tmax = max(t0, t1);
  return vec2(max(max(tmin.x, tmin.y), tmin.z),
              min(min(tmax.x, tmax.y), tmax.z));
}
void main(){
  vec4 view = uInvProj*vec4(vUv*2.0 - 1.0, 1.0, 1.0);
  view /= view.w;
  vec3 rd = normalize((uInvView*view).xyz - uCamPos);
  vec3 cen = vec3(uCamPos.x, 0.0, uCamPos.z);
  vec2 hit = hitBox(uCamPos, rd,
                    cen + vec3(-uHalfXZ, uBase, -uHalfXZ),
                    cen + vec3( uHalfXZ, uBase + uHeight, uHalfXZ));
  float tN = max(hit.x, 0.0);
  float tF = min(hit.y, tN + uMaxSpan);
  if (tF <= tN){ oC = vec4(0.0); return; }

  float span = tF - tN;
  float stepLen = span/uSteps;
  float cosT = dot(rd, uSunDir);
  /* per-ray multi-scatter phase set: sharp forward lobe + back lobe,
     flattening toward isotropic with each "scattering" */
  float ph0 = mix(hg(cosT, uAniso), hg(cosT, -0.22), 0.22);
  float ph1 = mix(hg(cosT, uAniso*0.55), 0.0796, 0.35);
  const float ph2 = 0.0796;

  /* per-frame jitter — the temporal resolve averages it to smoothness */
  float dither = ch13(vec3(gl_FragCoord.xy, mod(uFrame, 64.0)));
  float t = tN + stepLen*dither;
  float trans = 1.0;
  vec3 scat = vec3(0.0);

  for (int i = 0; i < 128; i++){
    if (float(i) >= uSteps || t > tF) break;
    vec3 p = uCamPos + rd*t;
    float yl;
    float d = cdensFull(p, yl);
    if (d > 0.001){
      float tau = ctau(p, uSunDir);
      float sunE = ph0*exp(-tau) + ph1*0.55*exp(-tau*0.40) + ph2*0.25*exp(-tau*0.15);
      float pw = 1.0 - 0.6*exp(-d*10.0);                     // Beer–Powder
      vec3 amb = uFogColor*uAmbient*(0.35 + 0.65*yl);        // height-graded
      vec3 lum = uSunColor*(uSunStrength*sunE*pw) + amb;
      float ai = 1.0 - exp(-d*stepLen);
      scat += trans*ai*lum;
      trans *= 1.0 - ai;
      if (trans < 0.03) break;
    }
    t += stepLen;
  }

  /* aerial perspective: distant clouds melt into horizon haze */
  float hazeAmt = 1.0 - exp(-tN*0.00016);
  scat = mix(scat, uHazeColor*(1.0 - trans), hazeAmt);
  oC = vec4(scat, trans);
}`;

/* ── pass 2: top-down XZ sun-transmittance map (cloud shadows) ─────────
   Every screen pixel is unprojected onto the y=0 plane; the result is a
   map of transmittance of a ray shot UP the sun direction from that
   point. Water/terrain sample it with (vW.xz - uCamPos.xz)/2h + 0.5. */
const SHADOW_FS = `${GL_HEAD}${GL_CLOUD_UNIFORMS}${GL_CLOUD_NOISE}
in vec2 vUv;
layout(location=0) out vec4 oC;
void main(){
  vec4 view = uInvProj*vec4(vUv*2.0 - 1.0, 1.0, 1.0);
  view /= view.w;
  vec3 ro = uCamPos;
  vec3 rd = (uInvView*view).xyz - ro;
  if (abs(rd.y) < 1e-7){ oC = vec4(1.0); return; }
  float tP = -ro.y/rd.y;
  if (tP <= 0.0){ oC = vec4(1.0); return; }        // sky pixel: nothing below
  vec3 p0 = ro + rd*tP;
  vec2 uvw = (p0.xz - uCamPos.xz)/uHalfXZ*0.5 + 0.5;
  if (uvw.x < 0.0 || uvw.x > 1.0 || uvw.y < 0.0 || uvw.y > 1.0){ oC = vec4(1.0); return; }
  if (uSunDir.y < 0.015){ oC = vec4(1.0); return; } // sun below horizon
  vec3 cen = vec3(uCamPos.x, 0.0, uCamPos.z);
  vec3 bmin = cen + vec3(-uHalfXZ, uBase, -uHalfXZ);
  vec3 bmax = cen + vec3( uHalfXZ, uBase + uHeight, uHalfXZ);
  vec3 inv = 1.0/uSunDir;
  vec3 ta = (bmin - p0)*inv, tb = (bmax - p0)*inv;
  float tN = max(max(ta.x, ta.y), ta.z);
  float tF = min(min(tb.x, tb.y), tb.z);
  if (tF <= tN){ oC = vec4(1.0); return; }
  float st = (tF - tN)/${SHADOW_STEPS}.0;
  float tau = 0.0;
  for (int i = 0; i < ${SHADOW_STEPS}; i++)
    tau += cdens(p0 + uSunDir*(tN + st*(float(i) + 0.5)))*st;
  oC = vec4(exp(-tau));
}`;

/* ── pass 3: temporal resolve — reproject last frame's result and blend ──
   Reprojection runs through a representative point on the layer
   midplane (stable for any camera motion); a 5-tap neighbourhood clamp
   kills ghosting at cloud boundaries. */
const RESOLVE_FS = `${GL_HEAD}
in vec2 vUv;
uniform sampler2D tCurrent, tHistory;
uniform mat4 uInvProj, uInvView, uPrevViewProj;
uniform vec2 uTexel;
uniform float uMidY, uBlend;
layout(location=0) out vec4 oC;
void main(){
  vec4 cur = texture(tCurrent, vUv);
  vec4 c1 = texture(tCurrent, vUv + vec2( uTexel.x, 0.0));
  vec4 c2 = texture(tCurrent, vUv + vec2(-uTexel.x, 0.0));
  vec4 c3 = texture(tCurrent, vUv + vec2(0.0,  uTexel.y));
  vec4 c4 = texture(tCurrent, vUv + vec2(0.0, -uTexel.y));
  vec4 mn = min(cur, min(min(c1, c2), min(c3, c4)));
  vec4 mx = max(cur, max(max(c1, c2), max(c3, c4)));
  vec4 ex = (mx - mn)*0.25 + 0.002;

  vec4 view = uInvProj*vec4(vUv*2.0 - 1.0, 1.0, 1.0);
  view /= view.w;
  vec3 rd = normalize((uInvView*view).xyz - uCamPos);
  float denom = abs(rd.y) < 0.02 ? sign(rd.y + 1e-5)*0.02 : rd.y;
  float tMid = (uMidY - uCamPos.y)/denom;
  tMid = tMid <= 0.0 ? 3000.0 : clamp(tMid, 250.0, 9000.0);
  vec3 wp = uCamPos + rd*tMid;
  vec4 pc = uPrevViewProj*vec4(wp, 1.0);
  vec2 puv = pc.xy/max(pc.w, 1e-4)*0.5 + 0.5;
  float blend = uBlend;
  if (pc.w <= 0.0 || puv.x < 0.0 || puv.x > 1.0 || puv.y < 0.0 || puv.y > 1.0) blend = 0.0;
  vec4 hist = clamp(texture(tHistory, puv), mn - ex, mx + ex);
  oC = mix(cur, hist, blend);
}`;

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
  u.uSunStrength.value = 3.0*Math.min(1, sunLum/0.5)*Math.min(1, el*1.8 + 0.25);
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
