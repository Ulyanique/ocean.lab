/* ══════════════════════════════════════════════════════════════════════
   FISH — procedural school of tropical fish swimming near coral reefs
   100% GPU procedural vertex shader: tail-wag swimming physics, school
   undulation and depth attenuation under Snell's window.
   ══════════════════════════════════════════════════════════════════════ */
import * as THREE from 'three';
import { GL_HEAD } from '../shaders/head.js';

export const FISH_N = 120;                  // fish count (4 verts each = 2 body tris)

const geo = new THREE.BufferGeometry();
{
  const v = [];
  const idx = [];
  for (let i = 0; i < FISH_N; i++){
    const b = i * 4;
    /* 0 = snout, 1 = mid-top, 2 = mid-bottom, 3 = tail tip */
    v.push(i, 0, 0,  i, 1, 0,  i, 2, 0,  i, 3, 0);
    idx.push(b, b + 1, b + 2,  b + 1, b + 3, b + 2);
  }
  geo.setAttribute('position', new THREE.BufferAttribute(new Float32Array(v), 3));
  geo.setIndex(idx);
}

export const fishU = {
  uTime:{ value: 0 },
  uCenter:{ value: new THREE.Vector2(12, -18) }, // school anchor near coral reef
  uAmbient:{ value: new THREE.Vector3(0.2, 0.35, 0.45) },
  uSunColor:{ value: new THREE.Vector3(1, 1, 1) },
  uSunDir:{ value: new THREE.Vector3(0, 1, 0) }
};

export const fishMat = new THREE.RawShaderMaterial({
  glslVersion: THREE.GLSL3,
  uniforms: fishU,
  side: THREE.DoubleSide,
  vertexShader: `${GL_HEAD}
in vec3 position;
uniform mat4 viewMatrix, projectionMatrix;
uniform float uTime;
uniform vec2 uCenter;
uniform vec3 uSunColor, uSunDir;
out vec3 vColor;
float h21(vec2 p){ p = fract(p*vec2(123.34, 345.45)); p += dot(p, p + 34.345); return fract(p.x*p.y); }
void main(){
  float id = position.x;
  float corner = position.y;
  /* hashed swimming orbit near coral reef */
  float r  = 12.0 + h21(vec2(id, 1.3))*22.0;
  float w  = (0.12 + 0.08*h21(vec2(id, 2.7)))*(h21(vec2(id, 5.2)) < 0.5 ? 1.0 : -1.0);
  float h  = -2.5 - h21(vec2(id, 3.8))*3.5;                  // depth -2.5m .. -6.0m
  float ph = h21(vec2(id, 4.1))*6.2831853;
  float a  = uTime*w + ph;
  vec2 c = uCenter + vec2(sin(id*2.3), cos(id*1.9))*8.0;
  vec3 p = vec3(c.x + cos(a)*r, h + sin(uTime*1.2 + ph*2.0)*0.6, c.y + sin(a)*r*0.80);

  /* heading = orbit tangent */
  vec2 fwd = normalize(vec2(-sin(a), cos(a)*0.80)*sign(w));
  vec2 side = vec2(-fwd.y, fwd.x);

  /* tail wag swimming motion */
  float wagRate = 12.0 + 4.0*h21(vec2(id, 6.1));
  float wag = sin(uTime*wagRate + ph*5.0)*0.25;

  float len = 0.35 + 0.2*h21(vec2(id, 7.3));                  // 35..55cm fish
  vec3 off = vec3(0.0);
  if (corner < 0.5)      off = vec3(fwd.x, 0.0, fwd.y)*len*0.5;              // snout
  else if (corner < 1.5) off = vec3(-fwd.x*0.1, 0.12, -fwd.y*0.1);          // dorsal fin
  else if (corner < 2.5) off = vec3(-fwd.x*0.1, -0.10, -fwd.y*0.1);         // belly
  else {                                                                   // tail tip
    off = vec3(-fwd.x, 0.0, -fwd.y)*len*0.6;
    off.xz += side*wag;
  }

  /* tropical fish color: vibrant turquoise body with yellow tail accent */
  vec3 bodyCol = mix(vec3(0.10, 0.55, 0.92), vec3(0.95, 0.80, 0.12), step(2.5, corner));
  float depthAbsorb = exp(-abs(h)*0.08);
  vColor = bodyCol * uSunColor * depthAbsorb * 0.8;

  vec4 mv = viewMatrix*vec4(p + off, 1.0);
  gl_Position = projectionMatrix*mv;
}`,
  fragmentShader: `${GL_HEAD}
in vec3 vColor;
uniform vec3 uAmbient;
layout(location=0) out vec4 oC;
void main(){
  oC = vec4(vColor + uAmbient*0.2, 1.0);
}`
});

export const fishMesh = new THREE.Mesh(geo, fishMat);
fishMesh.frustumCulled = false;
