/* ══════════════════════════════════════════════════════════════════════
   BOAT — a small cruiser circling the island, riding the FFT wave field
   exactly like the buoys (GPU buoyancy in the vertex shader).  Its wake
   is NOT rendered here: the ocean surface shader carries the analytic
   Kelvin-wedge solution, fed by this boat's arc state (see surface.js).
   ══════════════════════════════════════════════════════════════════════ */
import * as THREE from 'three';
import { CASC_L } from './config.js';
import { SKY_U, SUN, mix2 } from './sky.js';
import { GL_HEAD, GL_SKY } from './shaders/chunks.js';
import { irradRT, specRT, IBL_GAIN } from './app/ibl.js';

export const BOAT_R = 330;                 // circle radius, m (clear of the shelf)
const TWO_PI = Math.PI * 2;

/* start on the camera side of the island so the boat is in view at spawn */
export const boatState = { angle: 1.75, x: 0, z: 0, fx: 0, fz: 1 };

export function updateBoat(dt, speed){
  boatState.angle += (speed / BOAT_R) * dt;
  if (boatState.angle > TWO_PI) boatState.angle -= TWO_PI;   // keep shader mod() precise
  const a = boatState.angle;
  boatState.x  =  Math.cos(a) * BOAT_R;
  boatState.z  =  Math.sin(a) * BOAT_R;
  boatState.fx = -Math.sin(a);             // tangent = travel direction
  boatState.fz =  Math.cos(a);
}
updateBoat(0, 0);

/* hull + cabin share one material (one uniforms object) */
const hullGeo = new THREE.SphereGeometry(1, 28, 18);
hullGeo.scale(2.0, 1.05, 5.6); hullGeo.translate(0, 0.35, 0);
const cabGeo = new THREE.BoxGeometry(2.2, 1.5, 3.1);
cabGeo.translate(0, 1.5, -0.8);
const mastGeo = new THREE.CylinderGeometry(0.06, 0.09, 3.4, 8);
mastGeo.translate(0, 3.6, -1.6);

export const boatU = mix2(SKY_U, {
  uCamPos:{ value: new THREE.Vector3() }, uSunColor:{ value: SUN.color },
  uPos:{ value: new THREE.Vector2(BOAT_R, 0) },
  uFwd:{ value: new THREE.Vector2(0, 1) },
  uHeel:{ value: 0 },                      // roll on the turn, radians
  uD0:{ value: null }, uD1:{ value: null }, uD2:{ value: null },
  uV0:{ value: null }, uV1:{ value: null }, uV2:{ value: null },
  uL0:{ value: CASC_L[0] }, uL1:{ value: CASC_L[1] }, uL2:{ value: CASC_L[2] },
  /* IBL (app/ibl.js): normal-dependent sky irradiance + env reflection */
  uIrrad:{ value: irradRT.texture }, uIrradSpec:{ value: specRT.texture },
  uIrradK:{ value: IBL_GAIN }
});

export const boatMat = new THREE.RawShaderMaterial({   // exported for tests / GLSL lint
  glslVersion: THREE.GLSL3, uniforms: boatU,
  vertexShader: `${GL_HEAD}
in vec3 position; in vec3 normal;
uniform mat4 viewMatrix, projectionMatrix;
uniform sampler2D uD0,uD1,uD2,uV0,uV1,uV2;
uniform vec2 uPos, uFwd;
uniform float uL0,uL1,uL2,uHeel;
out vec3 vW; out vec3 vN; out vec3 vL;
void main(){
  vec2 p = uPos;
  for (int i = 0; i < 3; i++){
    vec3 d = texture(uD0, p/uL0).xyz + texture(uD1, p/uL1).xyz + texture(uD2, p/uL2).xyz;
    p = uPos - d.xz;
  }
  vec3 disp = texture(uD0, p/uL0).xyz + texture(uD1, p/uL1).xyz + texture(uD2, p/uL2).xyz;
  vec4 dv = texture(uV0, p/uL0) + texture(uV1, p/uL1) + texture(uV2, p/uL2);
  /* a hull averages the slope over its length: soften the wave tilt */
  vec3 upW = normalize(vec3(-dv.x/(1.0 + dv.z), 1.0, -dv.y/(1.0 + dv.w)));
  vec3 up  = normalize(mix(vec3(0.0, 1.0, 0.0), upW, 0.55));
  vec3 fwd = normalize(vec3(uFwd.x, 0.0, uFwd.y));
  vec3 rt  = normalize(cross(up, fwd));
  /* heel on the turn: roll the up/right pair around the forward axis */
  float ch = cos(uHeel), sh = sin(uHeel);
  vec3 up2 = up*ch + rt*sh;
  rt = rt*ch - up*sh; up = up2;
  vec3 fw  = cross(rt, up);
  vec3 anchorPos = vec3(uPos.x, 0.0, uPos.y) + disp;
  vW = anchorPos + mat3(rt, up, fw)*position + vec3(0.0, 0.30, 0.0);
  vN = normalize(mat3(rt, up, fw)*normal);
  vL = position;
  gl_Position = projectionMatrix*viewMatrix*vec4(vW, 1.0);
}`,
  fragmentShader: `${GL_HEAD}${GL_SKY}
in vec3 vW; in vec3 vN; in vec3 vL;
uniform vec3 uCamPos, uSunColor, uIrradK;
uniform samplerCube uIrrad, uIrradSpec;
layout(location=0) out vec4 oC;
void main(){
  vec3 N = normalize(vN);
  vec3 V = normalize(uCamPos - vW);
  vec3 alb = vec3(0.90, 0.91, 0.93);                    // topsides
  if (vL.y < -0.08) alb = vec3(0.48, 0.10, 0.08);       // antifouling red
  else if (vL.y < 0.18) alb = vec3(0.08, 0.10, 0.14);   // boot stripe
  if (vL.y > 0.9) alb = vec3(0.72, 0.74, 0.78);         // cabin + mast
  float ndl = sat(dot(N, uSunDir));
  vec3 sunL = uSunColor*cloudShadow(vW.xz, uCamPos.xz);
  /* ambient = true hemisphere integral of the live sky (IBL cube) */
  vec3 amb = texture(uIrrad, N).rgb * uIrradK;
  vec3 col = alb*(sunL*ndl*0.9 + amb*0.75);
  vec3 H = normalize(uSunDir + V);
  col += sunL*pow(sat(dot(N,H)), 90.0)*0.4;
  /* environment reflection: painted fibreglass sheen */
  vec3 R = reflect(-V, N);
  float fr = 0.02 + 0.98*pow(1.0 - sat(dot(V, N)), 5.0);
  col += texture(uIrradSpec, R).rgb * fr * 0.18;
  oC = vec4(min(col, vec3(900.0)), 1.0);
}`
});

export const boatMeshes = [hullGeo, cabGeo, mastGeo].map(g => {
  const m = new THREE.Mesh(g, boatMat);
  m.frustumCulled = false;
  return m;
});
