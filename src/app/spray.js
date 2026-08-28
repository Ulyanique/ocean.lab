/* ── wind-torn spray: stateless GPU particles off breaking crests ──────
   A fixed pool of point sprites, fully procedural on the GPU — no
   simulation passes, no readbacks. Each particle lives on a hashed
   repeating cycle: it spawns on a ring around the camera, looks up the
   local foam (Jacobian breaking) field, and only becomes visible where
   a crest is actually breaking; then it flies ballistically, blown
   downwind, and fades. Cost: one draw call, vertex work only for the
   pool; F.spray=false skips the draw entirely. */
import * as THREE from 'three';
import { CASC_L, P } from '../config.js';
import { GL_HEAD } from '../shaders/head.js';

export const SPRAY_N = 4096;

const geo = new THREE.BufferGeometry();
{
  const idx = new Float32Array(SPRAY_N * 3);
  for (let i = 0; i < SPRAY_N; i++) idx[i * 3] = i;
  geo.setAttribute('position', new THREE.BufferAttribute(idx, 3));
}

export const sprayU = {
  uD0:{ value: null }, uF0:{ value: null }, uF1:{ value: null },
  uL0:{ value: CASC_L[0] }, uL1:{ value: CASC_L[1] },
  uCamPos:{ value: new THREE.Vector3() },
  uTime:{ value: 0 },
  uWind:{ value: new THREE.Vector2(1, 0) },   // wind dir × speed
  uAmount:{ value: 1 },                       // spawn gate scale
  uSunColor:{ value: new THREE.Vector3(1, 1, 1) },
  uAmbient:{ value: new THREE.Vector3(0.3, 0.4, 0.5) },
  uPixRatio:{ value: 1 }
};

export const sprayMat = new THREE.RawShaderMaterial({
  glslVersion: THREE.GLSL3,
  uniforms: sprayU,
  transparent: true,
  depthWrite: false,
  blending: THREE.NormalBlending,
  vertexShader: `${GL_HEAD}
in vec3 position;
uniform mat4 viewMatrix, projectionMatrix;
uniform sampler2D uD0, uF0, uF1;
uniform float uL0, uL1, uTime, uAmount, uPixRatio;
uniform vec3 uCamPos;
uniform vec2 uWind;
out float vA;
float h21(vec2 p){ p = fract(p*vec2(123.34, 345.45)); p += dot(p, p + 34.345); return fract(p.x*p.y); }
void main(){
  float id = position.x;
  /* particle cycle: hashed period & phase → continuous respawn */
  float T   = 0.9 + 0.7*h21(vec2(id, 1.7));
  float ph  = fract(uTime/T + h21(vec2(id, 9.1)));
  float age = ph*T;
  /* spawn ring around the camera, denser nearby */
  float ang = h21(vec2(id, 3.3))*6.2831853;
  float rad = 6.0 + pow(h21(vec2(id, 5.9)), 1.6)*110.0;
  float cyc = floor(uTime/T + h21(vec2(id, 9.1)));    // re-roll each cycle
  ang += h21(vec2(id, cyc))*6.2831853;
  vec2 sp = uCamPos.xz + vec2(cos(ang), sin(ang))*rad;
  /* breaking gate: only crests that are actually foaming shed spray */
  float foam = texture(uF0, sp/uL0).r + texture(uF1, sp/uL1).r;
  float wind = length(uWind);
  float gate = sat((foam*1.4 - 0.35)*uAmount)*smoothstep(4.0, 9.0, wind);
  /* surface height at spawn */
  vec3 disp = texture(uD0, sp/uL0).xyz;
  vec3 p0 = vec3(sp.x + disp.x, disp.y + 0.15, sp.y + disp.z);
  /* ballistic flight, blown downwind (spray drifts at ~60% of U10) */
  vec2 wdir = wind > 1e-3 ? uWind/wind : vec2(1.0, 0.0);
  float v0 = 1.2 + 2.2*h21(vec2(id, 7.7));
  vec3 vel = vec3(wdir.x*wind*0.6, v0, wdir.y*wind*0.6);
  vec3 p = p0 + vel*age + vec3(0.0, -4.905, 0.0)*age*age;
  /* fade in fast, out slow; die below the surface */
  vA = gate*smoothstep(0.0, 0.08, ph)*(1.0 - smoothstep(0.55, 1.0, ph));
  if (p.y < disp.y - 0.5) vA = 0.0;
  vec4 mv = viewMatrix*vec4(p, 1.0);
  gl_Position = projectionMatrix*mv;
  float d = max(-mv.z, 0.5);
  gl_PointSize = clamp(uPixRatio*(26.0 + 30.0*h21(vec2(id, 2.2)))/d, 1.0, 22.0);
  if (vA < 0.004) gl_Position = vec4(2.0, 2.0, 2.0, 1.0);   // clip away
}`,
  fragmentShader: `${GL_HEAD}
in float vA;
uniform vec3 uSunColor, uAmbient;
layout(location=0) out vec4 oC;
void main(){
  vec2 q = gl_PointCoord - 0.5;
  float r2 = dot(q, q);
  if (r2 > 0.25) discard;
  float soft = exp(-r2*14.0);
  vec3 col = (uAmbient*1.15 + uSunColor*0.22)*1.05;
  oC = vec4(col, vA*soft*0.55);
}`
});

export const sprayMesh = new THREE.Points(geo, sprayMat);
sprayMesh.frustumCulled = false;
