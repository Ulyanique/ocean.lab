/* ── falling rain: stateless GPU streak pool ────────────────────────────
   Same philosophy as spray.js: a fixed pool of particles, fully
   procedural in the vertex shader, zero simulation state. Each drop
   cycles on a hashed period, spawns above the camera in a cylinder,
   falls at terminal velocity with wind shear, and is drawn as a short
   motion-blurred streak (line segment via gl.LINES pairs). Density
   follows P.rain — the same knob that already drives the splash rings,
   so the sky and the water finally agree. */
import * as THREE from 'three';
import { GL_HEAD } from '../shaders/head.js';

export const RAIN_N = 3000;              // drops (2 vertices each)

const geo = new THREE.BufferGeometry();
{
  const a = new Float32Array(RAIN_N * 2 * 3);
  for (let i = 0; i < RAIN_N; i++){
    a[(i * 2) * 3]     = i;  a[(i * 2) * 3 + 1]     = 0;   // head
    a[(i * 2 + 1) * 3] = i;  a[(i * 2 + 1) * 3 + 1] = 1;   // tail
  }
  geo.setAttribute('position', new THREE.BufferAttribute(a, 3));
}

export const rainU = {
  uCamPos:{ value: new THREE.Vector3() },
  uTime:{ value: 0 },
  uWind:{ value: new THREE.Vector2(0, 0) },   // wind dir × speed
  uDensity:{ value: 0 },                      // 0..1 from P.rain
  uAmbient:{ value: new THREE.Vector3(0.4, 0.45, 0.5) }
};

export const rainMat = new THREE.RawShaderMaterial({
  glslVersion: THREE.GLSL3,
  uniforms: rainU,
  transparent: true,
  depthWrite: false,
  vertexShader: `${GL_HEAD}
in vec3 position;
uniform mat4 viewMatrix, projectionMatrix;
uniform vec3 uCamPos;
uniform vec2 uWind;
uniform float uTime, uDensity;
out float vA;
float h21(vec2 p){ p = fract(p*vec2(123.34, 345.45)); p += dot(p, p + 34.345); return fract(p.x*p.y); }
void main(){
  float id  = position.x;
  float tip = position.y;                       // 0 = head, 1 = tail
  /* population gate: only the first uDensity fraction of the pool */
  if (h21(vec2(id, 4.4)) > uDensity){ gl_Position = vec4(2.0,2.0,2.0,1.0); vA = 0.0; return; }
  const float VFALL = 9.0;                      // terminal velocity, m/s
  const float H = 30.0;                         // spawn height above camera
  float T  = H/VFALL;
  float ph = fract(uTime/T + h21(vec2(id, 9.1)));
  float cyc = floor(uTime/T + h21(vec2(id, 9.1)));
  /* spawn column around the camera, re-rolled each cycle */
  float ang = h21(vec2(id, cyc))*6.2831853;
  float rad = sqrt(h21(vec2(id + 31.0, cyc)))*42.0;
  vec3 p = vec3(uCamPos.x + cos(ang)*rad, uCamPos.y + H*(0.5 - ph) + 12.0,
                uCamPos.z + sin(ang)*rad);
  /* wind shear: drops inherit ~70% of wind horizontally */
  p.xz += uWind*0.7*(ph*T);
  /* streak: tail is where the drop was 1/70 s ago */
  vec3 vel = vec3(uWind.x*0.7, -VFALL, uWind.y*0.7);
  p -= vel*tip*0.014;
  vec4 mv = viewMatrix*vec4(p, 1.0);
  float d = max(-mv.z, 0.5);
  vA = (1.0 - tip*0.8)*smoothstep(60.0, 12.0, d)*0.5;
  gl_Position = projectionMatrix*mv;
}`,
  fragmentShader: `${GL_HEAD}
in float vA;
uniform vec3 uAmbient;
layout(location=0) out vec4 oC;
void main(){
  if (vA < 0.004) discard;
  oC = vec4(uAmbient*1.3 + vec3(0.15), vA);
}`
});

export const rainMesh = new THREE.LineSegments(geo, rainMat);
rainMesh.frustumCulled = false;
