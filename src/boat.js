/* ══════════════════════════════════════════════════════════════════════
   BOAT — a small cruiser circling the island, riding the FFT wave field
   exactly like the buoys (GPU buoyancy in the vertex shader).  Its wake
   is NOT rendered here: the ocean surface shader carries the analytic
   Kelvin-wedge solution, fed by this boat's arc state (see surface.js).
   ══════════════════════════════════════════════════════════════════════ */
import * as THREE from 'three';
import { mergeGeometries } from 'three/addons/utils/BufferGeometryUtils.js';
import { CASC_L, F } from './config.js';
import { SKY_U, SUN, mix2 } from './sky.js';
import { GL_HEAD, GL_SKY } from './shaders/chunks.js';
import { GL_HYDRO } from './shaders/hydro.js';
import { irradRT, specRT, IBL_GAIN } from './app/ibl.js';
import { terrainSafeBoatRadius } from './terrain.js';

/* Metres: a real 50-foot coastal motor yacht, not a scaled toy. */
export const BOAT_DIMENSIONS = Object.freeze({
  length: 15.5, beam: 4.6, draft: 1.2, airDraft: 7.1
});
export const BOAT_R = 650;                  // minimum open-water route radius
const TWO_PI = Math.PI * 2;

/* start on the camera side of the island so the boat is in view at spawn */
export const boatState = {
  angle: 1.90, radius: BOAT_R, x: 0, z: 0, fx: 0, fz: 1
};

export function updateBoat(dt, speed){
  const targetR = F.island ? terrainSafeBoatRadius() : BOAT_R;
  if (dt <= 0) boatState.radius = targetR;
  else boatState.radius += (targetR - boatState.radius)*(1 - Math.exp(-dt*0.35));
  boatState.angle += (speed / Math.max(boatState.radius, 1)) * dt;
  /* Modulo, not a single subtract: one subtraction only unwinds ONE lap, so
     a large dt (tab refocus, high timeScale) left the angle above 2π and the
     shader's mod() lost precision. At angle 15 the old code returned 8.717.
     Adopted from arena/01a056eb. */
  boatState.angle = (boatState.angle % TWO_PI + TWO_PI) % TWO_PI;
  const a = boatState.angle, r = boatState.radius;
  boatState.x  =  Math.cos(a) * r;
  boatState.z  =  Math.sin(a) * r;
  boatState.fx = -Math.sin(a);             // tangent = travel direction
  boatState.fz =  Math.cos(a);
}
updateBoat(0, 0);

/* One detailed, merged draw: hull, deck-house, dark glazing, roof and mast.
   Keeping metre dimensions explicit makes scale auditable. */
function painted(geo, hex){
  const c = new THREE.Color(hex);
  const a = new Float32Array(geo.getAttribute('position').count*3);
  for (let i = 0; i < a.length; i += 3){ a[i] = c.r; a[i + 1] = c.g; a[i + 2] = c.b; }
  geo.setAttribute('color', new THREE.BufferAttribute(a, 3));
  return geo;
}
const L = BOAT_DIMENSIONS.length, W = BOAT_DIMENSIONS.beam;
const parts = [];
const hullGeo = painted(new THREE.SphereGeometry(1, 40, 24), 0xe8edf0);
hullGeo.scale(W*0.5, 1.20, L*0.5); hullGeo.translate(0, 0.22, 0);
parts.push(hullGeo);
const deckGeo = painted(new THREE.BoxGeometry(W*0.91, 0.18, L*0.65), 0xdde2e3);
deckGeo.translate(0, 1.17, -0.50); parts.push(deckGeo);
const cabGeo = painted(new THREE.BoxGeometry(3.45, 1.75, 4.55, 2, 2, 2), 0xcfd5d7);
cabGeo.translate(0, 2.05, -1.45); parts.push(cabGeo);
const roofGeo = painted(new THREE.BoxGeometry(3.75, 0.18, 4.85), 0xf0f2f1);
roofGeo.translate(0, 2.98, -1.52); parts.push(roofGeo);
/* front and side glazing give recognizable architectural scale */
const glass = 0x07151d;
const windscreen = painted(new THREE.BoxGeometry(3.02, 0.76, 0.10), glass);
windscreen.translate(0, 2.25, 0.86); parts.push(windscreen);
for (const x of [-1.755, 1.755]){
  const side = painted(new THREE.BoxGeometry(0.08, 0.72, 2.75), glass);
  side.translate(x, 2.27, -1.35); parts.push(side);
}
const mastGeo = painted(new THREE.CylinderGeometry(0.055, 0.085, 4.0, 10), 0xadb7ba);
mastGeo.translate(0, 5.02, -2.05); parts.push(mastGeo);
const boatGeo = mergeGeometries(parts, false);

export const boatU = mix2(SKY_U, {
  uCamPos:{ value: new THREE.Vector3() }, uSunColor:{ value: SUN.color },
  uPos:{ value: new THREE.Vector2(BOAT_R, 0) },
  uFwd:{ value: new THREE.Vector2(0, 1) },
  uHeel:{ value: 0 },                      // roll on the turn, radians
  /* Hydrostatics (shaders/hydro.js) — every value is real geometry, not a
     tuning knob: the waterplane half-extents and draft come straight from
     BOAT_DIMENSIONS. Ca = 0.5 is the standard added-mass coefficient of a
     heaving hull; zeta = 0.20 is a typical displacement-hull heave damping
     ratio (radiation + viscous). */
  uHalfL:{ value: BOAT_DIMENSIONS.length*0.5 },
  uHalfB:{ value: BOAT_DIMENSIONS.beam*0.5 },
  uDraft:{ value: BOAT_DIMENSIONS.draft },
  uSpeed:{ value: 0 },
  uCa:{ value: 0.5 },
  uZeta:{ value: 0.20 },
  uD0:{ value: null }, uD1:{ value: null }, uD2:{ value: null },
  uV0:{ value: null }, uV1:{ value: null }, uV2:{ value: null },
  uL0:{ value: CASC_L[0] }, uL1:{ value: CASC_L[1] }, uL2:{ value: CASC_L[2] },
  /* IBL (app/ibl.js): normal-dependent sky irradiance + env reflection */
  uIrrad:{ value: irradRT.texture }, uIrradSpec:{ value: specRT.texture },
  uIrradK:{ value: IBL_GAIN }
});

export const boatMat = new THREE.RawShaderMaterial({   // exported for tests / GLSL lint
  glslVersion: THREE.GLSL3, uniforms: boatU,
  vertexShader: `${GL_HEAD}${GL_HYDRO}
in vec3 position; in vec3 normal; in vec3 color;
uniform mat4 viewMatrix, projectionMatrix;
uniform sampler2D uD0,uD1,uD2,uV0,uV1,uV2;
uniform vec2 uPos, uFwd;
uniform float uL0,uL1,uL2,uHeel;
uniform float uHalfL,uHalfB,uDraft,uSpeed,uCa,uZeta;
out vec3 vW; out vec3 vN; out vec3 vL; out vec3 vAlb;
void main(){
  /* Waterplane flotation (shaders/hydro.js): heave is the wave elevation
     averaged over the 15.5 × 4.6 m footprint and trim/heel come from the
     least-squares plane through it, both rolled off by the heave RAO at
     the encounter frequency. Replaces the old single-point sample + a
     hand-tuned mix(up, 0.55) that made the yacht read like a toy in chop:
     a hull this long physically cannot follow waves shorter than itself. */
  float heave; vec3 up;
  hydroFloat(uPos, uFwd, uHalfL, uHalfB, uDraft, uSpeed, uCa, uZeta,
             uD0, uD1, uD2, uL0, uL1, uL2, heave, up);
  vec3 disp = vec3(0.0, heave, 0.0);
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
  vAlb = color;
  gl_Position = projectionMatrix*viewMatrix*vec4(vW, 1.0);
}`,
  fragmentShader: `${GL_HEAD}${GL_SKY}
in vec3 vW; in vec3 vN; in vec3 vL; in vec3 vAlb;
uniform vec3 uCamPos, uSunColor, uIrradK;
uniform samplerCube uIrrad, uIrradSpec;
layout(location=0) out vec4 oC;
void main(){
  vec3 N = normalize(vN);
  vec3 V = normalize(uCamPos - vW);
  vec3 alb = vAlb;
  if (vL.y < -0.10) alb = vec3(0.38, 0.055, 0.045);     // antifouling red
  else if (vL.y < 0.16) alb = vec3(0.035, 0.055, 0.075);// boot stripe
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

export const boatMeshes = [new THREE.Mesh(boatGeo, boatMat)];
boatMeshes[0].frustumCulled = false;
