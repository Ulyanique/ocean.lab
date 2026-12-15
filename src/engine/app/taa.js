/* ── TAA: temporal antialiasing ─────────────────────────────────────────
   Sub-pixel Halton jitter on the projection matrix + exponential history
   accumulation with depth reprojection and 3×3 neighbourhood clamping.
   Effectively supersamples every pixel over 8 frames: kills wave-normal
   shimmer and glitter flicker, and makes lower render scales look close
   to native — the cheap way to buy back GPU time without losing quality.
   Off (F.taa=false): zero cost, no jitter, pipeline untouched. */
import * as THREE from 'three';
import { F } from '../config.js';
import { camera, makePass, colorRT } from '../gfx.js';
import { T } from './targets.js';
import { GL_HEAD } from '../shaders/head.js';

/* Halton(2,3) 8-point sub-pixel jitter sequence */
function halton(i, b){ let f = 1, r = 0; while (i > 0){ f /= b; r += f * (i % b); i = Math.floor(i / b); } return r; }
const JIT = []; for (let i = 1; i <= 8; i++) JIT.push([halton(i, 2) - 0.5, halton(i, 3) - 0.5]);

let histA = null, histB = null, first = true, frame = 0;
const curVP = new THREE.Matrix4(), prevVP = new THREE.Matrix4();
const invVP = new THREE.Matrix4(), reproj = new THREE.Matrix4();

const pass = makePass(`${GL_HEAD}
uniform sampler2D uCurr, uPrev, uDepth;
uniform mat4  uReproj;              // current NDC → previous clip
uniform vec2  uTexel;
uniform float uBlend;
layout(location=0) out vec4 oC;
void main(){
  vec2 uv = gl_FragCoord.xy*uTexel;
  vec3 curr = texture(uCurr, uv).rgb;
  float w = uBlend;
  if (w < 0.001){ oC = vec4(curr, 1.0); return; }
  /* reproject via depth: works for camera motion; wave motion is
     handled by the neighbourhood clamp below */
  float d = texture(uDepth, uv).r;
  vec4 pc = uReproj*vec4(uv*2.0 - 1.0, d*2.0 - 1.0, 1.0);
  if (pc.w <= 1e-5){ oC = vec4(curr, 1.0); return; }
  vec2 puv = pc.xy/pc.w*0.5 + 0.5;
  if (puv.x < 0.0 || puv.x > 1.0 || puv.y < 0.0 || puv.y > 1.0){
    oC = vec4(curr, 1.0); return;   // disocclusion / off-screen
  }
  vec3 hist = texture(uPrev, puv).rgb;
  /* 3×3 neighbourhood clamp: rejects stale history (moving waves,
     lighting changes) without storing velocity */
  vec3 mn = curr, mx = curr;
  for (int y = -1; y <= 1; y++)
    for (int x = -1; x <= 1; x++){
      if (x == 0 && y == 0) continue;
      vec3 c = texture(uCurr, uv + vec2(float(x), float(y))*uTexel).rgb;
      mn = min(mn, c); mx = max(mx, c);
    }
  hist = clamp(hist, mn, mx);
  oC = vec4(mix(curr, hist, w), 1.0);
}`, {
  uCurr:{ value: null }, uPrev:{ value: null }, uDepth:{ value: null },
  uReproj:{ value: reproj }, uTexel:{ value: new THREE.Vector2() },
  uBlend:{ value: 0.88 }
});

/* (re)allocate history buffers at the current render size */
export function taaResize(){
  if (histA) histA.dispose();
  if (histB) histB.dispose();
  histA = colorRT(T.RW, T.RH, false);
  histB = colorRT(T.RW, T.RH, false);
  first = true;
}

/* Index of the current TAA jitter sample (0..7). Other temporal passes
   (e.g. the fog ray-march jitter) decorrelate against the SAME cycle so
   their noise is averaged by the history instead of standing still —
   and it stays deterministic, unlike a wall-clock seed. */
export function taaFrameIndex(){ return frame % 8; }

/* call AFTER updateCamera, BEFORE rendering: captures the unjittered
   view-proj for reprojection, then applies this frame's jitter */
export function taaJitter(){
  camera.updateProjectionMatrix();
  camera.updateMatrixWorld(true);
  camera.matrixWorldInverse.copy(camera.matrixWorld).invert();
  curVP.multiplyMatrices(camera.projectionMatrix, camera.matrixWorldInverse);
  if (!F.taa){ first = true; return; }
  const j = JIT[frame++ % 8];
  /* NDC offset via the projection skew terms — sub-pixel amplitude */
  camera.projectionMatrix.elements[8] += (2 * j[0]) / T.RW;
  camera.projectionMatrix.elements[9] += (2 * j[1]) / T.RH;
  /* Any screen-space ray reconstruction (volumetric clouds) must invert
     the jittered projection, not the pre-jitter matrix cached by three.js. */
  camera.projectionMatrixInverse.copy(camera.projectionMatrix).invert();
}

/* call AFTER the water pass: resolves history, returns the texture the
   rest of the post chain should read (mainRT when TAA is off) */
export function taaResolve(){
  if (!F.taa) return T.mainRT.texture;
  if (first) prevVP.copy(curVP);
  reproj.multiplyMatrices(prevVP, invVP.copy(curVP).invert());
  pass.u.uCurr.value  = T.mainRT.texture;
  pass.u.uPrev.value  = histB.texture;
  pass.u.uDepth.value = T.mainRT.depthTexture;
  pass.u.uTexel.value.set(1 / T.RW, 1 / T.RH);
  pass.u.uBlend.value = first ? 0.0 : 0.88;
  pass.to(histA);
  const t = histA; histA = histB; histB = t;
  prevVP.copy(curVP);
  first = false;
  return histB.texture;               // the target just written
}

/* Render target backing the texture taaResolve() just returned.

   Callers that need to composite INTO the resolved frame (the rain layer,
   which must bypass the neighbourhood clamp) cannot assume mainRT: with TAA
   on, the resolved image lives in the history buffer that was just written,
   and mainRT still holds the unresolved jittered frame. */
export function taaResolveTarget(){
  return F.taa ? histB : T.mainRT;
}
