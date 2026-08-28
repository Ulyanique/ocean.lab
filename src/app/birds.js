/* ── seabirds: stateless GPU flock gliding over the water ──────────────
   Same philosophy as spray/rain: a fixed pool, fully procedural in the
   vertex shader, zero CPU state. Each bird follows a hashed orbit
   (broad ellipse + vertical bob) around a slowly drifting flock centre
   near the island; wings are two triangles flapping in the vertex
   shader with per-bird phase. Silhouettes only — dark against the sky,
   like real birds at distance. Hidden at night (birds roost). */
import * as THREE from 'three';
import { GL_HEAD } from '../shaders/head.js';

export const BIRD_N = 42;                  // birds (4 verts each = 2 wing tris)

const geo = new THREE.BufferGeometry();
{
  /* per-vertex: x = bird id, y = corner id (0 body-front, 1 body-back,
     2 left wingtip, 3 right wingtip) — two triangles share the body edge */
  const v = [];
  const idx = [];
  for (let i = 0; i < BIRD_N; i++){
    const b = i * 4;
    v.push(i, 0, 0,  i, 1, 0,  i, 2, 0,  i, 3, 0);
    idx.push(b, b + 1, b + 2,  b, b + 3, b + 1);
  }
  geo.setAttribute('position', new THREE.BufferAttribute(new Float32Array(v), 3));
  geo.setIndex(idx);
}

export const birdsU = {
  uTime:{ value: 0 },
  uCenter:{ value: new THREE.Vector2(0, 0) },   // flock anchor (island shore)
  uAmbient:{ value: new THREE.Vector3(0.4, 0.45, 0.5) },
  uDay:{ value: 1 }                             // 1 day … 0 night (roosting)
};

export const birdsMat = new THREE.RawShaderMaterial({
  glslVersion: THREE.GLSL3,
  uniforms: birdsU,
  side: THREE.DoubleSide,
  vertexShader: `${GL_HEAD}
in vec3 position;
uniform mat4 viewMatrix, projectionMatrix;
uniform float uTime, uDay;
uniform vec2 uCenter;
out float vShade;
float h21(vec2 p){ p = fract(p*vec2(123.34, 345.45)); p += dot(p, p + 34.345); return fract(p.x*p.y); }
void main(){
  float id = position.x;
  float corner = position.y;
  /* hashed orbit: ellipse radius/period/height per bird */
  float r  = 60.0 + h21(vec2(id, 1.1))*180.0;
  float w  = (0.05 + 0.05*h21(vec2(id, 2.2)))*(h21(vec2(id, 8.8)) < 0.5 ? 1.0 : -1.0);
  float h  = 12.0 + h21(vec2(id, 3.3))*35.0;
  float ph = h21(vec2(id, 4.4))*6.2831853;
  float a  = uTime*w + ph;
  vec2 c = uCenter + vec2(sin(id*3.7), cos(id*2.9))*40.0;
  vec3 p = vec3(c.x + cos(a)*r, h + sin(uTime*0.5 + ph*3.0)*2.5, c.y + sin(a)*r*0.72);
  /* heading = orbit tangent */
  vec2 fwd = normalize(vec2(-sin(a), cos(a)*0.72)*sign(w));
  vec2 side = vec2(-fwd.y, fwd.x);
  /* wing flap: glide phases interleaved with flapping bursts */
  float flapAmt = 0.5 + 0.5*sin(uTime*(0.23 + 0.1*h21(vec2(id, 6.6))) + ph);
  float flap = sin(uTime*(9.0 + 3.0*h21(vec2(id, 5.5))) + ph*7.0)*mix(0.15, 1.0, smoothstep(0.3, 0.7, flapAmt));
  float span = 0.85 + 0.5*h21(vec2(id, 7.7));
  vec3 off = vec3(0.0);
  if (corner < 0.5)      off = vec3(fwd.x, 0.0, fwd.y)*0.45;              // beak
  else if (corner < 1.5) off = vec3(-fwd.x, 0.02, -fwd.y)*0.55;           // tail
  else {
    float sgn = corner < 2.5 ? 1.0 : -1.0;
    off = vec3(side.x*sgn*span, abs(flap)*0.55*span - 0.1, side.y*sgn*span);
    off += vec3(-fwd.x, 0.0, -fwd.y)*0.18;                                 // swept back
  }
  vShade = uDay;
  vec4 mv = viewMatrix*vec4(p + off, 1.0);
  /* cull far/behind birds by degenerate position */
  if (-mv.z > 1500.0 || uDay < 0.02){ gl_Position = vec4(2.0, 2.0, 2.0, 1.0); return; }
  gl_Position = projectionMatrix*mv;
}`,
  fragmentShader: `${GL_HEAD}
in float vShade;
uniform vec3 uAmbient;
layout(location=0) out vec4 oC;
void main(){
  /* dark silhouette with a hint of ambient fill */
  oC = vec4(uAmbient*0.16 + vec3(0.015), 1.0);
}`
});

export const birdsMesh = new THREE.Mesh(geo, birdsMat);
birdsMesh.frustumCulled = false;
