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
  uFocalPx:{ value: 800 },                    // perspective scale, set per frame
  uSunColor:{ value: new THREE.Vector3(1, 1, 1) },
  uAmbient:{ value: new THREE.Vector3(0.3, 0.4, 0.5) },
  uPixRatio:{ value: 1 },
  /* bow spray of the circling boat: (x, z, fwdx, fwdz) + speed (0 = off) */
  uBoat:{ value: new THREE.Vector4(0, 0, 0, 1) },
  uBoatSpeed:{ value: 0 }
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
uniform float uL0, uL1, uTime, uAmount, uPixRatio, uBoatSpeed;
uniform float uFocalPx;   // viewport_height / (2*tan(fovY/2)) — px per unit at 1 m
uniform vec3 uCamPos;
uniform vec2 uWind;
uniform vec4 uBoat;
out float vA;
float h21(vec2 p){ p = fract(p*vec2(123.34, 345.45)); p += dot(p, p + 34.345); return fract(p.x*p.y); }
void main(){
  float id = position.x;
  /* last eighth of the pool is the boat's bow spray */
  bool bow = id >= float(${SPRAY_N - SPRAY_N / 8});
  /* particle cycle: hashed period & phase → continuous respawn */
  float T   = (bow ? 0.5 : 0.9) + 0.7*h21(vec2(id, 1.7));
  float ph  = fract(uTime/T + h21(vec2(id, 9.1)));
  float age = ph*T;
  float cyc = floor(uTime/T + h21(vec2(id, 9.1)));    // re-roll each cycle
  vec2 sp; float gate;
  float wind = length(uWind);
  vec3 vel;
  if (bow){
    /* spawn along the forward half of the hull, both sides of the stem */
    vec2 fwd = uBoat.zw;
    vec2 side = vec2(-fwd.y, fwd.x);
    float sgn = h21(vec2(id, cyc)) < 0.5 ? -1.0 : 1.0;
    float along = 2.0 + h21(vec2(id, cyc + 0.3))*3.0;   // 2..5 m ahead of centre
    sp = uBoat.xy + fwd*along + side*sgn*1.9;
    gate = sat(uAmount)*smoothstep(3.0, 6.0, uBoatSpeed);
    /* sheet thrown out-and-up, scaling with hull speed */
    float v0 = 0.20*uBoatSpeed;
    vel = vec3(side.x*sgn*v0*(0.7 + 0.6*h21(vec2(id, 4.1))) + fwd.x*uBoatSpeed*0.35,
               1.0 + v0*(0.5 + 0.5*h21(vec2(id, 7.7))),
               side.y*sgn*v0*(0.7 + 0.6*h21(vec2(id, 4.1))) + fwd.y*uBoatSpeed*0.35);
  } else {
    /* spawn ring around the camera, denser nearby */
    float ang = h21(vec2(id, 3.3))*6.2831853;
    float rad = 6.0 + pow(h21(vec2(id, 5.9)), 1.6)*110.0;
    ang += h21(vec2(id, cyc))*6.2831853;
    sp = uCamPos.xz + vec2(cos(ang), sin(ang))*rad;
    /* breaking gate: only crests that are actually foaming shed spray */
    float foam = texture(uF0, sp/uL0).r + texture(uF1, sp/uL1).r;
    gate = sat((foam*1.4 - 0.35)*uAmount)*smoothstep(4.0, 9.0, wind);
    /* ballistic flight, blown downwind (spray drifts at ~60% of U10) */
    vec2 wdir = wind > 1e-3 ? uWind/wind : vec2(1.0, 0.0);
    float v0 = 1.2 + 2.2*h21(vec2(id, 7.7));
    vel = vec3(wdir.x*wind*0.6, v0, wdir.y*wind*0.6);
  }
  /* surface height at spawn */
  vec3 disp = texture(uD0, sp/uL0).xyz;
  vec3 p0 = vec3(sp.x + disp.x, disp.y + 0.15, sp.y + disp.z);
  vec3 p = p0 + vel*age + vec3(0.0, -4.905, 0.0)*age*age;
  /* fade in fast, out slow; die below the surface */
  vA = gate*smoothstep(0.0, 0.08, ph)*(1.0 - smoothstep(0.55, 1.0, ph));
  if (p.y < disp.y - 0.5) vA = 0.0;
  vec4 mv = viewMatrix*vec4(p, 1.0);
  gl_Position = projectionMatrix*mv;
  float d = max(-mv.z, 0.5);
  /* Physical droplet size, not an arbitrary pixel budget.

     This used (26 + 30*rand)/d px, which at the default window put a
     particle at 4-8 px by 5 m and CLAMPED to 22 px inside 2 m. Wind-blown
     spray drifts at ~0.6*U10, so a droplet spawned on the 6 m ring reaches
     1-2 m from the eye within its lifetime and became a 22 px soft gaussian
     — the white blobs floating over the water in the user's capture.

     Torn crest spray is millimetric: a 3-8 mm droplet. Project that real
     diameter through the same perspective the rest of the scene uses,
     sizePx = f * D / d with f = viewport_height / (2*tan(fovY/2)), so a
     droplet shrinks exactly like any other object and can never occupy a
     large screen area. Floor at 1 px, ceiling at 5 so a near miss is a
     bright speck rather than a cloud. */
  float dropD = 0.003 + 0.005*h21(vec2(id, 2.2));   // 3-8 mm
  gl_PointSize = clamp(uFocalPx*dropD/d, 1.0, 5.0);
  /* Fade out the last couple of metres: a droplet that close is out of
     focus for a real lens and, at this size, is mostly aliasing. */
  vA *= smoothstep(0.6, 2.2, d);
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
