/* ══════════════════════════════════════════════════════════════════════
   BUOYS — GPU buoyancy: anchored, displaced and tilted by the wave field
   ══════════════════════════════════════════════════════════════════════ */
import * as THREE from 'three';
import { CASC_L } from './config.js';
import { SKY_U, SUN, mix2 } from './sky.js';
import { GL_HEAD, GL_SKY } from './shaders/chunks.js';
import { GL_HYDRO } from './shaders/hydro.js';
import { irradRT, specRT, IBL_GAIN } from './app/ibl.js';

const BUOY_ANCHORS = [
  [ 335,   70], [-300,  215], [ 130, -430],
  [-470, -175], [ 545,  360], [ -70,  735]
];
/* A 1.35 m-radius navigation buoy. Draft is the static submergence of a
   half-immersed float; Ca = 0.5 is the heaving-cylinder added-mass value
   and zeta = 0.16 the measured heave damping ratio of a spar-type buoy
   (Fluids 2025, 10(11):281, baseline configuration). Being small and
   anchored, a buoy DOES follow short chop — unlike the yacht — and the
   shared model reproduces that difference from geometry alone. */
const BUOY_R = 1.35;
const BUOY_DRAFT = 0.68;
const buoyGeo = new THREE.SphereGeometry(BUOY_R, 28, 20);

export const buoyMeshes = BUOY_ANCHORS.map((a, i) => {
  const m = new THREE.RawShaderMaterial({
    glslVersion: THREE.GLSL3,
    uniforms: mix2(SKY_U, {
      uCamPos:{ value: new THREE.Vector3() }, uSunColor:{ value: SUN.color },
      uAnchor:{ value: new THREE.Vector2(a[0], a[1]) },
      uD0:{ value: null }, uD1:{ value: null }, uD2:{ value: null },
      uV0:{ value: null }, uV1:{ value: null }, uV2:{ value: null },
      uL0:{ value: CASC_L[0] }, uL1:{ value: CASC_L[1] }, uL2:{ value: CASC_L[2] },
      uTint:{ value: new THREE.Color(i % 2 ? 0xd8492f : 0xe8b83a) },
      uHalfL:{ value: BUOY_R }, uHalfB:{ value: BUOY_R },
      uDraft:{ value: BUOY_DRAFT }, uCa:{ value: 0.5 }, uZeta:{ value: 0.16 },
      /* IBL (app/ibl.js): normal-dependent sky irradiance + env spec */
      uIrrad:{ value: irradRT.texture }, uIrradSpec:{ value: specRT.texture },
      uIrradK:{ value: IBL_GAIN }
    }),
    vertexShader: `${GL_HEAD}${GL_HYDRO}
in vec3 position; in vec3 normal;
uniform mat4 modelViewMatrix, projectionMatrix, viewMatrix;
uniform sampler2D uD0,uD1,uD2,uV0,uV1,uV2;
uniform vec2 uAnchor;
uniform float uL0,uL1,uL2;
uniform float uHalfL,uHalfB,uDraft,uCa,uZeta;
out vec3 vW; out vec3 vN; out vec3 vL;
void main(){
  /* Same waterplane flotation as the yacht (shaders/hydro.js). A buoy is
     anchored, so speed = 0 and the encounter frequency is the wave
     frequency itself. Its footprint is ~11x smaller than the hull's, so
     the Smith-effect cancellation barely bites and it tracks the chop —
     the size difference alone produces the contrast, with no per-object
     tuning. */
  float heave; vec3 up;
  hydroFloat(uAnchor, vec2(0.0, 1.0), uHalfL, uHalfB, uDraft, 0.0, uCa, uZeta,
             uD0, uD1, uD2, uL0, uL1, uL2, heave, up);
  vec3 disp = vec3(0.0, heave, 0.0);
  vec3 rt = normalize(cross(up, vec3(0.0, 0.0, 1.0)));
  vec3 fw = cross(rt, up);
  vec3 anchorPos = vec3(uAnchor.x, 0.0, uAnchor.y) + disp;
  vec3 local = mat3(rt, up, fw)*position;
  vW = anchorPos + local + vec3(0.0, 0.35, 0.0);
  vN = normalize(mat3(rt, up, fw)*normal);
  vL = position;
  gl_Position = projectionMatrix*viewMatrix*vec4(vW, 1.0);
}`,
    fragmentShader: `${GL_HEAD}${GL_SKY}
in vec3 vW; in vec3 vN; in vec3 vL;
uniform vec3 uCamPos, uSunColor, uTint, uIrradK;
uniform samplerCube uIrrad, uIrradSpec;
layout(location=0) out vec4 oC;
void main(){
  vec3 N = normalize(vN);
  vec3 V = normalize(uCamPos - vW);
  float band = step(0.18, fract(vL.y*1.1 + 0.5));
  vec3 alb = mix(vec3(0.88), uTint, band);
  if (vL.y < -0.15) alb *= 0.45;                       // waterline scuff
  float ndl = sat(dot(N, uSunDir));
  vec3 sunL = uSunColor*cloudShadow(vW.xz, uCamPos.xz);
  /* ambient = true hemisphere integral of the live sky (IBL cube) */
  vec3 amb = texture(uIrrad, N).rgb * uIrradK;
  vec3 col = alb*(sunL*ndl*0.9 + amb*0.75);
  vec3 H = normalize(uSunDir + V);
  col += sunL*pow(sat(dot(N,H)), 60.0)*0.55;
  /* environment reflection: glossy plastic shell */
  vec3 R = reflect(-V, N);
  float fr = 0.02 + 0.98*pow(1.0 - sat(dot(V, N)), 5.0);
  col += texture(uIrradSpec, R).rgb * fr * 0.25;
  oC = vec4(min(col, vec3(900.0)), 1.0);
}`
  });
  const mesh = new THREE.Mesh(buoyGeo, m);
  mesh.frustumCulled = false;
  return mesh;
});
